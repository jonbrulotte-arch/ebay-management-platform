import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { audit } from '@emp/auth';
import {
  appSetting,
  contentBaseline,
  contentChange,
  contentUpdateLog,
  ebayListing,
  listingDetail,
  salsifyProduct,
  type Db,
} from '@emp/db';
import {
  TradingApiError,
  type ContentRevision,
  type ItemDetail,
  type ListingContent,
  type TradingClient,
} from '@emp/ebay';
import {
  getOnboardingSettings,
  list,
  loadRaw,
  OF,
  relatedListings,
  text,
  withInheritance,
  type Raw,
} from '@emp/onboarding';
import { syncAlerts, type AlertInput } from '@emp/ops';
import { F } from '@emp/salsify';
import {
  compareSingle,
  compareVariationPrices,
  FIELD_LABELS,
  hashOf,
  imagesHash,
  MAPPING_PROPERTIES,
  mapContent,
  normalizeUpdateSettings,
  UNIT_LABELS,
  UPDATE_FIELDS,
  type CountryValue,
  type DescriptionValue,
  type Diff,
  type ImagesValue,
  type PriceValue,
  type UpdateField,
  type UpdateSettings,
} from './compare';

const SETTINGS_KEY = 'listing-updates';
/**
 * eBay's bulk read (GetSellerList) may leave out item specifics. A country difference found without
 * them is confirmed with GetItem first; at most this many a run, to stay well inside eBay's daily
 * call limit (the rest are confirmed on later runs).
 */
export const COUNTRY_CONFIRMS_PER_RUN = 1500;
export const UPDATES_PATH = '/listings/updates';

export interface UpdatesDeps {
  db: Db;
  trading: Pick<
    TradingClient,
    'getListingContent' | 'reviseContent' | 'revisePrices' | 'getItemDetail'
  >;
  now?: () => Date;
}

export type ChangeRow = typeof contentChange.$inferSelect;
export const CHANGE_STATUSES = ['pending', 'queued', 'failed', 'skipped'] as const;
export type ChangeStatus = (typeof CHANGE_STATUSES)[number];

// ---------------------------------------------------------------------------------------------
// Settings

export async function getUpdateSettings(db: Db): Promise<UpdateSettings> {
  const [row] = await db.select().from(appSetting).where(eq(appSetting.key, SETTINGS_KEY));
  return normalizeUpdateSettings(row?.value ?? null);
}

export async function saveUpdateSettings(db: Db, s: UpdateSettings): Promise<UpdateSettings> {
  const value = normalizeUpdateSettings(s);
  await db
    .insert(appSetting)
    .values({ key: SETTINGS_KEY, value })
    .onConflictDoUpdate({ target: appSetting.key, set: { value, updatedAt: new Date() } });
  return value;
}

// ---------------------------------------------------------------------------------------------
// The nightly check

/**
 * Salsify products for the given listings, merged with their parents, found by Part Number (the
 * listing's or variation's SKU) and by eBay ID.
 */
async function productsFor(db: Db, listings: ListingContent[]) {
  const skus = [
    ...new Set(
      listings
        .flatMap((l) => [l.sku, ...l.variations.map((v) => v.sku)])
        .filter((s): s is string => !!s)
        .map((s) => s.trim().toUpperCase()),
    ),
  ];
  const itemIds = listings.map((l) => l.itemId);
  const ids = new Set<string>();
  const chunk = 1000;
  for (let i = 0; i < Math.max(skus.length, itemIds.length); i += chunk) {
    const s = skus.slice(i, i + chunk);
    const it = itemIds.slice(i, i + chunk);
    const rows = await db
      .select({ id: salsifyProduct.salsifyId })
      .from(salsifyProduct)
      .where(
        sql`(${s.length ? sql`upper(trim(${salsifyProduct.raw}->>${F.partNumber})) in ${s}` : sql`false`})
          or (${it.length ? sql`trim(${salsifyProduct.raw}->>${F.ebayId}) in ${it}` : sql`false`})`,
      );
    for (const r of rows) ids.add(r.id);
  }
  const raws = await loadRaw(db, [...ids]);
  const bySku = new Map<string, Raw>();
  const byEbayId = new Map<string, Raw>();
  for (const id of ids) {
    const own = raws.get(id);
    if (!own) continue;
    const merged = withInheritance(own, (pid) => raws.get(pid));
    const pn = text(own, F.partNumber);
    if (pn) bySku.set(pn.trim().toUpperCase(), merged);
    const eid = text(own, F.ebayId);
    if (eid && !byEbayId.has(eid.trim())) byEbayId.set(eid.trim(), merged);
  }
  return { bySku, byEbayId };
}

export interface RefreshResult {
  listings: number;
  matched: number;
  waiting: number;
  byField: Partial<Record<UpdateField, number>>;
  /** Country differences checked with GetItem this run. */
  countryConfirmed: number;
  /** Country differences left for a later run (over the per-run limit, or GetItem failed). */
  countryDeferred: number;
}

/**
 * Compare every live listing with Salsify and record what differs, for review. Changes waiting to
 * be sent are left alone; a change someone skipped stays skipped until Salsify changes again;
 * anything now in step goes away.
 */
export async function refreshContentChanges(deps: UpdatesDeps): Promise<RefreshResult> {
  const { db } = deps;
  const now = deps.now?.() ?? new Date();
  const settings = await getUpdateSettings(db);
  const live = (await deps.trading.getListingContent(now)).filter((l) => l.itemId);
  const { bySku, byEbayId } = await productsFor(db, live);
  const onboarding = await getOnboardingSettings(db);
  const related = await relatedListings(
    db,
    [...bySku.values()].flatMap((r) => list(r, OF.relatedItems)),
  );
  const baselines = new Map(
    (
      await db
        .select({ itemId: contentBaseline.itemId, hash: contentBaseline.hash })
        .from(contentBaseline)
        .where(eq(contentBaseline.field, 'images'))
    ).map((b) => [b.itemId, b.hash]),
  );

  const stored = await storedSpecifics(
    db,
    live.filter((l) => !Object.keys(l.specifics).length).map((l) => l.itemId),
  );
  let confirms = COUNTRY_CONFIRMS_PER_RUN;

  const found: { live: ListingContent; diff: Diff }[] = [];
  const inStep: { itemId: string; hash: string }[] = [];
  let matched = 0;
  let countryConfirmed = 0;
  let countryDeferred = 0;
  for (const l of live) {
    if (l.variations.length) {
      const diffs = compareVariationPrices(l, (s) => bySku.get(s.trim().toUpperCase()), settings);
      if (l.variations.some((v) => bySku.has(v.sku.trim().toUpperCase()))) matched++;
      for (const diff of diffs) found.push({ live: l, diff });
      continue;
    }
    const raw = (l.sku && bySku.get(l.sku.trim().toUpperCase())) || byEbayId.get(l.itemId);
    if (!raw) continue;
    matched++;
    const cctx = {
      settings,
      map: { settings: onboarding, related },
      imageBaseline: baselines.get(l.itemId) ?? null,
    };
    // Without specifics from the bulk read, start from the ones last read with GetItem.
    const fromBulk = Object.keys(l.specifics).length > 0;
    let r = compareSingle(
      fromBulk ? l : { ...l, specifics: stored.get(l.itemId) ?? {} },
      raw,
      cctx,
    );
    if (!fromBulk && r.diffs.some((d) => d.field === 'country')) {
      // Confirm with eBay before calling it a difference.
      let fresh: ItemDetail | null = null;
      if (confirms > 0) {
        confirms--;
        try {
          fresh = await deps.trading.getItemDetail(l.itemId);
          await saveDetail(db, fresh, now);
          countryConfirmed++;
        } catch (e) {
          if (!(e instanceof TradingApiError)) throw e;
        }
      }
      if (fresh) r = compareSingle({ ...l, specifics: fresh.specifics }, raw, cctx);
      else {
        countryDeferred++;
        r = { ...r, diffs: r.diffs.filter((d) => d.field !== 'country') };
      }
    }
    for (const diff of r.diffs) found.push({ live: l, diff });
    if (r.imagesInStep && baselines.get(l.itemId) !== r.imagesInStep)
      inStep.push({ itemId: l.itemId, hash: r.imagesInStep });
  }

  const existing = await db.select().from(contentChange);
  const key = (itemId: string, field: string) => `${itemId}\u0000${field}`;
  const old = new Map(existing.map((e) => [key(e.itemId, e.field), e]));
  const keep = new Set<string>();
  for (const { live: l, diff } of found) {
    const k = key(l.itemId, diff.field);
    keep.add(k);
    const hash = hashOf(diff.proposed);
    const prev = old.get(k);
    if (prev?.status === 'queued') continue;
    if (
      prev &&
      prev.proposedHash === hash &&
      (prev.status === 'skipped' || prev.status === 'failed')
    )
      continue;
    const values = {
      sku: l.sku ?? (l.variations.length ? l.variations.map((v) => v.sku).join(', ') : null),
      listingTitle: l.title,
      current: diff.current ?? null,
      proposed: diff.proposed,
      proposedHash: hash,
      status: 'pending',
      error: null,
      updatedAt: now,
    };
    await db
      .insert(contentChange)
      .values({ itemId: l.itemId, field: diff.field, detectedAt: now, ...values })
      .onConflictDoUpdate({
        target: [contentChange.itemId, contentChange.field],
        set: prev && prev.proposedHash === hash ? { ...values, status: prev.status } : values,
      });
  }
  const gone = existing.filter((e) => !keep.has(key(e.itemId, e.field)) && e.status !== 'queued');
  for (let i = 0; i < gone.length; i += 500)
    await db.delete(contentChange).where(
      inArray(
        contentChange.id,
        gone.slice(i, i + 500).map((g) => g.id),
      ),
    );
  for (const b of inStep) await setBaseline(db, b.itemId, 'images', b.hash, now);

  await syncUpdateAlerts(db);
  const byField: Partial<Record<UpdateField, number>> = {};
  for (const f of found) byField[f.diff.field] = (byField[f.diff.field] ?? 0) + 1;
  return {
    listings: live.length,
    matched,
    waiting: found.length,
    byField,
    countryConfirmed,
    countryDeferred,
  };
}

/** Item specifics last read with GetItem (by the listing checks or here), per listing. */
async function storedSpecifics(db: Db, itemIds: string[]) {
  const out = new Map<string, Record<string, string[]>>();
  for (let i = 0; i < itemIds.length; i += 1000) {
    const rows = await db
      .select({ itemId: listingDetail.itemId, specifics: listingDetail.specifics })
      .from(listingDetail)
      .where(inArray(listingDetail.itemId, itemIds.slice(i, i + 1000)));
    for (const r of rows) out.set(r.itemId, (r.specifics ?? {}) as Record<string, string[]>);
  }
  return out;
}

/** Keep what GetItem read, as the listing checks do. */
async function saveDetail(db: Db, d: ItemDetail, at: Date) {
  const row = {
    sku: d.sku,
    title: d.title,
    categoryId: d.categoryId,
    conditionId: d.conditionId,
    listingStatus: d.listingStatus,
    specifics: d.specifics,
    pictureCount: d.pictureCount,
    watchCount: d.watchCount,
    upc: d.upc,
    ean: d.ean,
    mpn: d.mpn,
    brand: d.brand,
    error: null,
    fetchedAt: at,
  };
  await db
    .insert(listingDetail)
    .values({ itemId: d.itemId, ...row })
    .onConflictDoUpdate({ target: listingDetail.itemId, set: row });
}

async function setBaseline(db: Db, itemId: string, field: string, hash: string, at: Date) {
  await db
    .insert(contentBaseline)
    .values({ itemId, field, hash, updatedAt: at })
    .onConflictDoUpdate({
      target: [contentBaseline.itemId, contentBaseline.field],
      set: { hash, updatedAt: at },
    });
}

/** One notice while changes wait for review, one warning while any failed to send. */
export async function syncUpdateAlerts(db: Db) {
  const counts = await changeCounts(db);
  const alerts: AlertInput[] = [];
  if (counts.pending)
    alerts.push({
      key: 'updates:waiting',
      category: 'updates',
      severity: 'info',
      title: `Listing updates: ${counts.pending.toLocaleString('en-US')} waiting for review`,
      detail: 'Salsify has a different title, description, price, package, country or photos.',
      link: UPDATES_PATH,
    });
  if (counts.failed)
    alerts.push({
      key: 'updates:failed',
      category: 'updates',
      severity: 'warning',
      title: `Listing updates: ${counts.failed.toLocaleString('en-US')} eBay refused`,
      detail: 'See the reason on each, fix it in Salsify, and send it again.',
      link: `${UPDATES_PATH}?status=failed`,
    });
  await syncAlerts(db, 'updates:', alerts);
}

// ---------------------------------------------------------------------------------------------
// Review

export async function changeCounts(db: Db): Promise<Record<ChangeStatus, number>> {
  const rows = await db
    .select({ status: contentChange.status, n: sql<number>`count(*)::int` })
    .from(contentChange)
    .groupBy(contentChange.status);
  const out = { pending: 0, queued: 0, failed: 0, skipped: 0 };
  for (const r of rows) if (r.status in out) out[r.status as ChangeStatus] = r.n;
  return out;
}

export async function fieldCounts(
  db: Db,
  statuses: ChangeStatus[],
): Promise<Record<UpdateField, number>> {
  const rows = await db
    .select({ field: contentChange.field, n: sql<number>`count(*)::int` })
    .from(contentChange)
    .where(inArray(contentChange.status, statuses))
    .groupBy(contentChange.field);
  const out = Object.fromEntries(UPDATE_FIELDS.map((f) => [f, 0])) as Record<UpdateField, number>;
  for (const r of rows) if (r.field in out) out[r.field as UpdateField] = r.n;
  return out;
}

export async function listChanges(
  db: Db,
  opts: { statuses: ChangeStatus[]; field?: UpdateField | null; limit?: number; offset?: number },
) {
  const where = and(
    inArray(contentChange.status, opts.statuses),
    opts.field ? eq(contentChange.field, opts.field) : undefined,
  );
  const [rows, [total]] = await Promise.all([
    db
      .select()
      .from(contentChange)
      .where(where)
      .orderBy(contentChange.listingTitle, contentChange.itemId, contentChange.field)
      .limit(opts.limit ?? 200)
      .offset(opts.offset ?? 0),
    db
      .select({ n: sql<number>`count(*)::int` })
      .from(contentChange)
      .where(where),
  ]);
  return { rows, total: total?.n ?? 0 };
}

export async function recentUpdates(db: Db, limit = 200) {
  return db
    .select()
    .from(contentUpdateLog)
    .orderBy(desc(contentUpdateLog.sentAt), desc(contentUpdateLog.id))
    .limit(limit);
}

/** Mark changes to send; the send job picks them up. Returns how many were queued. */
export async function queueChanges(db: Db, ids: number[], userId: number): Promise<number> {
  if (!ids.length) return 0;
  const rows = await db
    .update(contentChange)
    .set({ status: 'queued', queuedBy: userId, queuedAt: new Date(), error: null })
    .where(
      and(inArray(contentChange.id, ids), inArray(contentChange.status, ['pending', 'failed'])),
    )
    .returning({ itemId: contentChange.itemId, field: contentChange.field });
  if (rows.length)
    await audit(db, {
      userId,
      action: 'listings.update-send',
      details: {
        count: rows.length,
        changes: rows.slice(0, 200).map((r) => `${r.itemId}:${r.field}`),
      },
    });
  return rows.length;
}

/** Skip changes (they come back if Salsify changes again), or put skipped ones back. */
export async function setSkipped(
  db: Db,
  ids: number[],
  skipped: boolean,
  userId: number,
): Promise<number> {
  if (!ids.length) return 0;
  const rows = await db
    .update(contentChange)
    .set({ status: skipped ? 'skipped' : 'pending', updatedAt: new Date() })
    .where(
      and(
        inArray(contentChange.id, ids),
        inArray(contentChange.status, skipped ? ['pending', 'failed'] : ['skipped']),
      ),
    )
    .returning({ itemId: contentChange.itemId, field: contentChange.field });
  if (rows.length)
    await audit(db, {
      userId,
      action: skipped ? 'listings.update-skip' : 'listings.update-unskip',
      details: {
        count: rows.length,
        changes: rows.slice(0, 200).map((r) => `${r.itemId}:${r.field}`),
      },
    });
  await syncUpdateAlerts(db);
  return rows.length;
}

// ---------------------------------------------------------------------------------------------
// Sending

export interface SendResult {
  listings: number;
  sent: number;
  failed: number;
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 1000);

/**
 * Send every queued change to eBay, one listing at a time: one ReviseFixedPriceItem for its
 * content, and ReviseInventoryStatus for variation prices. A listing eBay refuses keeps its
 * changes, marked failed with eBay's reason.
 */
export async function sendQueuedChanges(deps: UpdatesDeps): Promise<SendResult> {
  const { db } = deps;
  const queued = await db
    .select()
    .from(contentChange)
    .where(eq(contentChange.status, 'queued'))
    .orderBy(contentChange.itemId, contentChange.id);
  const byItem = new Map<string, ChangeRow[]>();
  for (const c of queued) byItem.set(c.itemId, [...(byItem.get(c.itemId) ?? []), c]);

  const result: SendResult = { listings: byItem.size, sent: 0, failed: 0 };
  for (const [itemId, changes] of byItem) {
    const now = deps.now?.() ?? new Date();
    const rev: ContentRevision = { itemId };
    let variationPrices: { itemId: string; sku: string; price: number }[] = [];
    try {
      for (const c of changes) {
        const p = c.proposed as unknown;
        switch (c.field as UpdateField) {
          case 'title':
            rev.title = String(p);
            break;
          case 'description':
            rev.descriptionHtml = (p as DescriptionValue).html;
            break;
          case 'price': {
            const v = p as PriceValue;
            if (v.variation)
              variationPrices = Object.entries(v.prices).map(([sku, price]) => ({
                itemId,
                sku,
                price,
              }));
            else rev.price = Object.values(v.prices)[0];
            break;
          }
          case 'package':
            rev.package = p as ContentRevision['package'];
            break;
          case 'images':
            rev.pictureUrls = (p as ImagesValue).urls;
            break;
          case 'country': {
            // eBay replaces all item specifics, so start from the listing's current ones.
            const v = p as CountryValue;
            const detail = await deps.trading.getItemDetail(itemId);
            rev.itemSpecifics = { ...detail.specifics, [v.name]: [v.value] };
            break;
          }
        }
      }
      if (Object.keys(rev).length > 1) await deps.trading.reviseContent(rev);
      if (variationPrices.length) await deps.trading.revisePrices(variationPrices);
    } catch (e) {
      const error = errorText(e);
      await db
        .update(contentChange)
        .set({ status: 'failed', error, updatedAt: now })
        .where(
          inArray(
            contentChange.id,
            changes.map((c) => c.id),
          ),
        );
      await db.insert(contentUpdateLog).values(
        changes.map((c) => ({
          itemId,
          sku: c.sku,
          listingTitle: c.listingTitle,
          field: c.field,
          before: c.current,
          after: logValue(c),
          ok: false,
          error,
          userId: c.queuedBy,
          sentAt: now,
        })),
      );
      result.failed += changes.length;
      continue;
    }
    await db.delete(contentChange).where(
      inArray(
        contentChange.id,
        changes.map((c) => c.id),
      ),
    );
    await db.insert(contentUpdateLog).values(
      changes.map((c) => ({
        itemId,
        sku: c.sku,
        listingTitle: rev.title ?? c.listingTitle,
        field: c.field,
        before: c.current,
        after: logValue(c),
        ok: true,
        userId: c.queuedBy,
        sentAt: now,
      })),
    );
    // The specifics just sent are what eBay has now.
    if (rev.itemSpecifics)
      await db
        .update(listingDetail)
        .set({ specifics: rev.itemSpecifics, fetchedAt: now })
        .where(eq(listingDetail.itemId, itemId));
    for (const c of changes)
      if (c.field === 'images')
        await setBaseline(db, itemId, 'images', imagesHash((c.proposed as ImagesValue).urls), now);
    if (rev.title || rev.price !== undefined)
      await db
        .update(ebayListing)
        .set({
          ...(rev.title ? { title: rev.title } : {}),
          ...(rev.price !== undefined ? { price: rev.price.toFixed(2) } : {}),
        })
        .where(eq(ebayListing.itemId, itemId));
    result.sent += changes.length;
  }
  await syncUpdateAlerts(db);
  return result;
}

/** The sent value for the log: a description's words rather than its markup. */
function logValue(c: ChangeRow): unknown {
  return c.field === 'description' ? { text: (c.proposed as DescriptionValue).text } : c.proposed;
}

export const fieldLabel = (f: string) => FIELD_LABELS[f as UpdateField] ?? f;

// ---------------------------------------------------------------------------------------------
// Mapping: checking it

/** Every property name on the cached Salsify products, for the mapping form. */
export async function knownProperties(db: Db): Promise<string[]> {
  const rows = await db.execute<{ k: string }>(
    sql`select distinct jsonb_object_keys(${salsifyProduct.raw}) as k from ${salsifyProduct} order by 1`,
  );
  return [...rows].map((r) => r.k).filter((k) => !k.startsWith('salsify:'));
}

export interface PropertyCoverage {
  /** Products with an eBay ID (live or once listed). */
  listed: number;
  /** Property → how many of them have a value (their own, or their parent's). */
  filled: Record<string, number>;
}

/** How many listed products have a value for each mapped property. */
export async function mappingCoverage(db: Db, s: UpdateSettings): Promise<PropertyCoverage> {
  const props = [
    ...new Set(MAPPING_PROPERTIES.map((k) => s.mapping[k]).filter((p): p is string => !!p)),
  ];
  const filled = (p: string) =>
    sql`count(*) filter (where coalesce(nullif(nullif(c.raw->>${p}, ''), '[]'), nullif(nullif(par.raw->>${p}, ''), '[]')) is not null)::int`;
  const [row] = await db.execute<Record<string, number>>(sql`
    select count(*)::int as listed
      ${sql.join(
        props.map((p, i) => sql`, ${filled(p)} as ${sql.identifier(`p${i}`)}`),
        sql``,
      )}
    from ${salsifyProduct} c
    left join ${salsifyProduct} par on par.salsify_id = c.raw->>${OF.parentId}
    where coalesce(trim(c.raw->>${F.ebayId}), '') <> ''`);
  return {
    listed: Number(row?.listed ?? 0),
    filled: Object.fromEntries(props.map((p, i) => [p, Number(row?.[`p${i}`] ?? 0)])),
  };
}

/** Mapped properties that no Salsify product has (probably misspelt). */
export function unknownProperties(s: UpdateSettings, known: string[]): string[] {
  if (!known.length) return [];
  const have = new Set(known);
  return [
    ...new Set(
      MAPPING_PROPERTIES.map((k) => s.mapping[k]).filter((p): p is string => !!p && !have.has(p)),
    ),
  ];
}

export interface PreviewRow {
  field: UpdateField;
  /** The Salsify properties read, with their values on this product. */
  sources: { property: string; value: unknown }[];
  /** What would be sent to eBay, or null if nothing would. */
  value: unknown;
  note: string | null;
}

export interface MappingPreview {
  salsifyId: string;
  partNumber: string | null;
  ebayId: string | null;
  rows: PreviewRow[];
}

/** What the mapping makes of one product, found by Part Number, eBay ID or Salsify ID. */
export async function previewMapping(
  db: Db,
  query: string,
  settings: UpdateSettings,
): Promise<MappingPreview | null> {
  const q = query.trim();
  if (!q) return null;
  const [hit] = await db
    .select({ id: salsifyProduct.salsifyId })
    .from(salsifyProduct)
    .where(
      sql`${salsifyProduct.salsifyId} = ${q}
        or upper(trim(${salsifyProduct.raw}->>${F.partNumber})) = ${q.toUpperCase()}
        or trim(${salsifyProduct.raw}->>${F.ebayId}) = ${q}`,
    )
    .limit(1);
  if (!hit) return null;
  const raws = await loadRaw(db, [hit.id]);
  const own = raws.get(hit.id)!;
  const raw = withInheritance(own, (pid) => raws.get(pid));
  const onboarding = await getOnboardingSettings(db);
  const related = await relatedListings(db, list(raw, OF.relatedItems));
  const c = mapContent(raw, settings, { settings: onboarding, related });
  const m = settings.mapping;
  const src = (...props: string[]) =>
    props.filter(Boolean).map((p) => ({ property: p, value: raw[p] ?? null }));
  const problem = (f: string) => c.problems.find((p) => p.field === f)?.message ?? null;
  const rows: PreviewRow[] = [
    {
      field: 'title',
      sources: src(m.title),
      value: c.title,
      note:
        problem('title') ??
        (c.title && !text(raw, m.title)
          ? `${m.title} is empty: built from Brand, Item Name and Part Number`
          : null),
    },
    {
      field: 'description',
      sources: [],
      value: c.description ? { text: c.description.text } : null,
      note: problem('description') ?? 'Built with the Onboarding description template',
    },
    {
      field: 'price',
      sources: src(m.price, m.priceReady),
      value: c.price === null ? null : { prices: { '': c.price }, variation: false },
      note:
        c.price === null
          ? m.priceReady && text(raw, m.price)
            ? `Not sent: ${m.priceReady} is not Yes`
            : `No ${m.price}`
          : null,
    },
    {
      field: 'package',
      sources: src(m.weight, m.length, m.width, m.height),
      value: c.package,
      note: c.package
        ? `Read as ${UNIT_LABELS[m.weightUnit]} and ${UNIT_LABELS[m.sizeUnit]}`
        : 'Not sent: a value is missing',
    },
    {
      field: 'country',
      sources: src(m.country),
      value: c.country ? { name: m.countrySpecific, value: c.country } : null,
      note: c.country
        ? `Item specific: ${m.countrySpecific} (or the one the listing already uses)`
        : null,
    },
    {
      field: 'images',
      sources: src(m.images),
      value: c.images.length ? { urls: c.images } : null,
      note:
        c.images.length && !list(raw, m.images).length
          ? `${m.images} is empty: using the website images`
          : null,
    },
  ];
  return {
    salsifyId: hit.id,
    partNumber: text(own, F.partNumber),
    ebayId: text(raw, F.ebayId),
    rows,
  };
}
