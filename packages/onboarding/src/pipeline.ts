import { randomBytes } from 'node:crypto';
import { and, asc, eq, inArray, isNull, notInArray, or, sql } from 'drizzle-orm';
import { audit } from '@emp/auth';
import {
  appSetting,
  ebayCategoryAspects,
  ebayListing,
  onboardingListing,
  onboardingProduct,
  salsifyProduct,
  type Db,
} from '@emp/db';
import {
  EbayApiError,
  TradingApiError,
  type CategoryAspect,
  type ListingDraft,
  type PublishResult,
} from '@emp/ebay';
import { F, type RawProduct } from '@emp/salsify';
import { categoryTreeOf, invalidCategories, US_TREE_ID } from './categories';
import { OF } from './fields';
import { pickShipFrom, type InventoryReader, type ShipFromChoice } from './inventory';
import {
  hasErrors,
  list,
  mapSingle,
  mapVariation,
  skipReason,
  text,
  withInheritance,
  type ListingOverrides,
  type MappedListing,
  type Problem,
  type Raw,
} from './map';
import { normalizeOnboardingSettings, type OnboardingSettings } from './settings';

/** Everything the pipeline talks to. Narrow interfaces so tests can pass fakes. */
export interface OnboardingDeps {
  db: Db;
  salsify: {
    iterateProducts(opts: { filter?: string; perPage?: number }): AsyncIterable<RawProduct[]>;
    getProduct(id: string): Promise<RawProduct>;
    updateProduct(id: string, properties: Record<string, unknown>): Promise<unknown>;
  };
  trading: {
    verifyAddFixedPriceItem(d: ListingDraft): Promise<PublishResult>;
    addFixedPriceItem(d: ListingDraft): Promise<PublishResult & { itemId: string }>;
  };
  /** eBay Taxonomy lookup for a category's item specifics. */
  /** treeId: the category tree the category is in ('0' for eBay US, or eBay Motors'). */
  fetchAspects: (categoryId: string, treeId?: string) => Promise<CategoryAspect[]>;
  /** Salsify onboarding smart list ID (SALSIFY_ONBOARDING_LIST_ID). */
  listId: string | undefined;
  /** Warehouse stock (MANGO_DB_*), to ship from the site with the most; null if not set up. */
  inventory?: InventoryReader | null;
  now?: () => Date;
}

export type ListingState =
  'error' | 'ready' | 'held' | 'publishing' | 'failed' | 'published' | 'live';

/** States in which nothing has been sent to eBay yet, so the listing may still change. */
export const EDITABLE_STATES: ListingState[] = ['error', 'ready', 'held', 'failed'];
const ON_EBAY_STATES: ListingState[] = ['publishing', 'published', 'live'];

const SETTINGS_KEY = 'onboarding';
const ASPECT_CACHE_DAYS = 7;

// ---------------------------------------------------------------------------------------------
// Settings

export async function getOnboardingSettings(db: Db): Promise<OnboardingSettings> {
  const [row] = await db.select().from(appSetting).where(eq(appSetting.key, SETTINGS_KEY));
  return normalizeOnboardingSettings(row?.value);
}

export async function saveOnboardingSettings(
  db: Db,
  changes: Partial<OnboardingSettings>,
): Promise<OnboardingSettings> {
  const settings = normalizeOnboardingSettings({
    ...(await getOnboardingSettings(db)),
    ...changes,
  });
  await db
    .insert(appSetting)
    .values({ key: SETTINGS_KEY, value: settings })
    .onConflictDoUpdate({
      target: appSetting.key,
      set: { value: settings, updatedAt: new Date() },
    });
  return settings;
}

// ---------------------------------------------------------------------------------------------
// Salsify data

async function storeRaw(db: Db, raws: RawProduct[], now: Date) {
  if (!raws.length) return;
  await db
    .insert(salsifyProduct)
    .values(
      raws.map((raw) => ({
        salsifyId: String(raw[F.id]),
        version: typeof raw[F.version] === 'number' ? (raw[F.version] as number) : null,
        salsifyUpdatedAt: raw[F.updatedAt] ? new Date(String(raw[F.updatedAt])) : null,
        raw,
        fetchedAt: now,
      })),
    )
    .onConflictDoUpdate({
      target: salsifyProduct.salsifyId,
      set: {
        version: sql`excluded.version`,
        salsifyUpdatedAt: sql`excluded.salsify_updated_at`,
        raw: sql`excluded.raw`,
        fetchedAt: sql`excluded.fetched_at`,
      },
    });
}

/** Cached Salsify products by ID, with their parents (for inheritance). */
export async function loadRaw(db: Db, ids: string[]): Promise<Map<string, Raw>> {
  const out = new Map<string, Raw>();
  let want = [...new Set(ids)];
  for (let depth = 0; want.length && depth < 6; depth++) {
    const rows = await db
      .select({ id: salsifyProduct.salsifyId, raw: salsifyProduct.raw })
      .from(salsifyProduct)
      .where(inArray(salsifyProduct.salsifyId, want));
    for (const r of rows) out.set(r.id, r.raw as Raw);
    want = rows
      .map((r) => (r.raw as Raw)[OF.parentId])
      .filter((p): p is string => typeof p === 'string' && !out.has(p));
  }
  return out;
}

/**
 * Live eBay listings of the given Salsify products (by their eBay ID), for the description's
 * Related Products. Products not live on eBay are left out.
 */
export async function relatedListings(
  db: Db,
  salsifyIds: string[],
): Promise<Map<string, { title: string; url: string }>> {
  const out = new Map<string, { title: string; url: string }>();
  const ids = [...new Set(salsifyIds)];
  if (!ids.length) return out;
  const rows = await db
    .select({
      id: salsifyProduct.salsifyId,
      title: ebayListing.title,
      itemId: ebayListing.itemId,
    })
    .from(salsifyProduct)
    .innerJoin(ebayListing, sql`${ebayListing.itemId} = trim(${salsifyProduct.raw}->>${F.ebayId})`)
    .where(and(inArray(salsifyProduct.salsifyId, ids), eq(ebayListing.active, true)));
  for (const r of rows)
    if (r.title) out.set(r.id, { title: r.title, url: `https://www.ebay.com/itm/${r.itemId}` });
  return out;
}

/**
 * Stock from the inventory database: each product's free stock (the starting quantity) and the
 * warehouse to ship from. Without an inventory database, quantities is null and the listing uses
 * Salsify's Available Inventory and the Settings location.
 */
async function inventoryFor(
  deps: OnboardingDeps,
  settings: OnboardingSettings,
  partNumbers: string[],
): Promise<{
  shipFrom: ShipFromChoice | null;
  quantities: Map<string, number> | null;
  problem: Problem | null;
}> {
  if (!deps.inventory || !partNumbers.length)
    return { shipFrom: null, quantities: null, problem: null };
  try {
    const stock = await deps.inventory.stock(partNumbers, Object.keys(settings.shipFromSites));
    const shipFrom = pickShipFrom(
      partNumbers.map((p) => stock.get(p.trim().toUpperCase())?.sites ?? []),
      settings.shipFromSites,
    );
    return {
      shipFrom,
      quantities: new Map([...stock].map(([k, v]) => [k, v.free])),
      problem:
        shipFrom || !Object.keys(settings.shipFromSites).length
          ? null
          : {
              field: 'location',
              message: 'No warehouse site has stock; using the item location in Settings',
              severity: 'warning',
            },
    };
  } catch (e) {
    return {
      shipFrom: null,
      quantities: null,
      problem: {
        field: 'quantity',
        message: `Could not read the inventory database (${e instanceof Error ? e.message : String(e)}); checked again on the next run`,
        severity: 'error',
      },
    };
  }
}

const parentOf = (raw: Raw) =>
  typeof raw[OF.parentId] === 'string' && raw[OF.parentId] ? (raw[OF.parentId] as string) : null;

// ---------------------------------------------------------------------------------------------
// Pickup

export interface PickupResult {
  onList: number;
  newListings: number;
  skipped: number;
  removed: number;
}

/**
 * Read the onboarding smart list, record its products, and give every new listable product its own
 * single listing (the default). Products that become unlistable, or leave the list, are taken out
 * of listings that have not been published.
 */
export async function pickupFromList(deps: OnboardingDeps): Promise<PickupResult> {
  const { db } = deps;
  const now = deps.now?.() ?? new Date();
  if (!deps.listId) throw new Error('SALSIFY_ONBOARDING_LIST_ID is not set');

  const listed: RawProduct[] = [];
  for await (const page of deps.salsify.iterateProducts({
    filter: `=list:'${deps.listId.replace(/'/g, '')}'`,
    perPage: 100,
  })) {
    listed.push(...page);
    await storeRaw(db, page, now);
  }

  // Parents hold inherited values (brand, description…); fetch any we do not have cached.
  const known = await loadRaw(
    db,
    listed.map((r) => String(r[F.id])),
  );
  const missingParents = [
    ...new Set(listed.map((r) => parentOf(r)).filter((p): p is string => !!p && !known.has(p))),
  ];
  for (const id of missingParents) {
    try {
      await storeRaw(db, [await deps.salsify.getProduct(id)], now);
    } catch {
      // A missing parent only means fewer inherited values; mapping reports what is then absent.
    }
  }
  const raws = await loadRaw(
    db,
    listed.map((r) => String(r[F.id])),
  );

  let skipped = 0;
  const ids: string[] = [];
  for (const own of listed) {
    const id = String(own[F.id]);
    ids.push(id);
    const merged = withInheritance(own, (pid) => raws.get(pid));
    const reason = skipReason(merged);
    if (reason) skipped++;
    const parentId = parentOf(own);
    const values = {
      partNumber: text(merged, F.partNumber),
      parentId,
      familyKey: parentId ?? id,
      onList: true,
      skipReason: reason,
      lastSeenAt: now,
    };
    await db
      .insert(onboardingProduct)
      .values({ salsifyId: id, firstSeenAt: now, ...values })
      .onConflictDoUpdate({ target: onboardingProduct.salsifyId, set: values });
  }
  await db
    .update(onboardingProduct)
    .set({ onList: false })
    .where(
      ids.length
        ? and(eq(onboardingProduct.onList, true), notInArray(onboardingProduct.salsifyId, ids))
        : eq(onboardingProduct.onList, true),
    );

  // Take unlistable / delisted products out of listings that are still editable.
  const editable = db
    .select({ id: onboardingListing.id })
    .from(onboardingListing)
    .where(inArray(onboardingListing.state, EDITABLE_STATES));
  await db
    .update(onboardingProduct)
    .set({ listingId: null })
    .where(
      and(
        inArray(onboardingProduct.listingId, editable),
        or(eq(onboardingProduct.onList, false), sql`${onboardingProduct.skipReason} is not null`),
      ),
    );
  const removed = await deleteEmptyListings(db);

  // New listable products each get a single listing.
  const orphans = await db
    .select({ id: onboardingProduct.salsifyId, partNumber: onboardingProduct.partNumber })
    .from(onboardingProduct)
    .where(
      and(
        isNull(onboardingProduct.listingId),
        eq(onboardingProduct.onList, true),
        isNull(onboardingProduct.skipReason),
      ),
    );
  for (const p of orphans) {
    const [l] = await db
      .insert(onboardingListing)
      .values({ kind: 'single', uuid: newUuid(), title: p.partNumber ?? p.id })
      .returning({ id: onboardingListing.id });
    await db
      .update(onboardingProduct)
      .set({ listingId: l!.id })
      .where(eq(onboardingProduct.salsifyId, p.id));
  }
  return { onList: listed.length, newListings: orphans.length, skipped, removed };
}

function newUuid() {
  return randomBytes(16).toString('hex');
}

async function deleteEmptyListings(db: Db): Promise<number> {
  const gone = await db
    .delete(onboardingListing)
    .where(
      and(
        inArray(onboardingListing.state, EDITABLE_STATES),
        sql`not exists (select 1 from ${onboardingProduct} where ${onboardingProduct.listingId} = ${onboardingListing.id})`,
      ),
    )
    .returning({ id: onboardingListing.id });
  return gone.length;
}

// ---------------------------------------------------------------------------------------------
// Mapping

async function aspectsFor(
  deps: OnboardingDeps,
  categoryId: string,
  treeId?: string,
): Promise<{ aspects: CategoryAspect[] | null; problem: Problem | null }> {
  const now = deps.now?.() ?? new Date();
  const [cached] = await deps.db
    .select()
    .from(ebayCategoryAspects)
    .where(eq(ebayCategoryAspects.categoryId, categoryId));
  if (cached && now.getTime() - cached.fetchedAt.getTime() < ASPECT_CACHE_DAYS * 86_400_000)
    return { aspects: cached.aspects as CategoryAspect[], problem: null };
  try {
    const aspects = await deps.fetchAspects(categoryId, treeId);
    await deps.db
      .insert(ebayCategoryAspects)
      .values({ categoryId, aspects, fetchedAt: now })
      .onConflictDoUpdate({
        target: ebayCategoryAspects.categoryId,
        set: { aspects, fetchedAt: now },
      });
    return { aspects, problem: null };
  } catch (e) {
    if (e instanceof EbayApiError && e.status >= 400 && e.status < 500)
      return {
        aspects: null,
        problem: {
          field: 'categoryId',
          message: `eBay does not accept category ${categoryId} (it may not exist or not be a leaf category)`,
          severity: 'error',
        },
      };
    // eBay unreachable: use a stale copy if there is one, otherwise skip the aspect check.
    return {
      aspects: cached ? (cached.aspects as CategoryAspect[]) : null,
      problem: cached
        ? null
        : {
            field: 'itemSpecifics',
            message:
              'Could not load eBay item specifics for this category; checked again on the next run',
            severity: 'warning',
          },
    };
  }
}

/** SKUs that already have an active eBay listing (from the nightly listing sync). */
async function skusOnEbay(db: Db, skus: string[]): Promise<Map<string, string>> {
  if (!skus.length) return new Map();
  const rows = await db
    .select({
      itemId: ebayListing.itemId,
      sku: ebayListing.sku,
      variationSkus: ebayListing.variationSkus,
    })
    .from(ebayListing)
    .where(
      and(
        eq(ebayListing.active, true),
        or(
          inArray(ebayListing.sku, skus),
          sql`${ebayListing.variationSkus} && ARRAY[${sql.join(
            skus.map((x) => sql`${x}`),
            sql`, `,
          )}]::text[]`,
        ),
      ),
    );
  const out = new Map<string, string>();
  for (const r of rows)
    for (const s of [r.sku, ...r.variationSkus]) if (s && skus.includes(s)) out.set(s, r.itemId);
  return out;
}

export interface ListingMembers {
  salsifyId: string;
  partNumber: string | null;
  parentId: string | null;
}

async function members(db: Db, listingId: number): Promise<ListingMembers[]> {
  return db
    .select({
      salsifyId: onboardingProduct.salsifyId,
      partNumber: onboardingProduct.partNumber,
      parentId: onboardingProduct.parentId,
    })
    .from(onboardingProduct)
    .where(eq(onboardingProduct.listingId, listingId))
    .orderBy(asc(onboardingProduct.partNumber), asc(onboardingProduct.salsifyId));
}

/** Map a listing's products to an eBay draft and record the problems, without calling eBay to list. */
export async function mapListing(
  deps: OnboardingDeps,
  id: number,
  settings?: OnboardingSettings,
): Promise<MappedListing | null> {
  const { db } = deps;
  const [row] = await db.select().from(onboardingListing).where(eq(onboardingListing.id, id));
  if (!row || !EDITABLE_STATES.includes(row.state as ListingState)) return null;
  const m = await members(db, id);
  if (!m.length) {
    await db.delete(onboardingListing).where(eq(onboardingListing.id, id));
    return null;
  }
  const s = settings ?? (await getOnboardingSettings(db));
  const raws = await loadRaw(
    db,
    m.map((x) => x.salsifyId),
  );
  const merged = m
    .map((x) => raws.get(x.salsifyId))
    .filter((r): r is Raw => !!r)
    .map((r) => withInheritance(r, (pid) => raws.get(pid)));
  const overrides = (row.overrides ?? {}) as ListingOverrides;

  // Family name for a variation title: the shared Salsify parent, else the first product's parent.
  const firstParent = m.find((x) => x.parentId)?.parentId;
  const parent = firstParent ? raws.get(firstParent) : undefined;
  const familyName = parent ? text(parent, F.itemName) : null;
  const inventory = await inventoryFor(
    deps,
    s,
    m.map((x) => x.partNumber).filter((p): p is string => !!p),
  );
  const related = await relatedListings(
    db,
    merged.flatMap((r) => list(r, OF.relatedItems)),
  );
  const ctx = {
    settings: s,
    shipFrom: inventory.shipFrom,
    quantities: inventory.quantities,
    related,
  };
  const run = (aspects: CategoryAspect[] | null) =>
    row.kind === 'variation'
      ? mapVariation(merged, { ...ctx, aspects, familyName }, overrides)
      : mapSingle(merged[0]!, { ...ctx, aspects }, overrides);

  // Map once to learn the category, then again with that category's eBay item specifics.
  let mapped = run(null);
  let extra: Problem | null = null;
  if (mapped.draft.categoryId) {
    const tree = await categoryTreeOf(db, mapped.draft.categoryId);
    const a = await aspectsFor(deps, mapped.draft.categoryId, tree ?? undefined);
    extra = a.problem;
    if (a.aspects) mapped = run(a.aspects);
    // A category from eBay Motors' tree is listed through the eBay Motors site.
    if (tree && tree !== US_TREE_ID) mapped.draft.site = 'eBayMotors';
  }
  if (extra) mapped.problems.push(extra);
  if (inventory.problem) mapped.problems.push(inventory.problem);
  if (mapped.draft.categoryId && (await invalidCategories(db, [mapped.draft.categoryId])).length)
    mapped.problems.push({
      field: 'categoryId',
      message: `${mapped.draft.categoryId} is not an eBay category that can hold listings (it may have subcategories)`,
      severity: 'error',
    });
  if (merged.length < m.length)
    mapped.problems.push({
      field: 'salsify',
      message: 'Some products are not in the Salsify cache yet; they are picked up on the next run',
      severity: 'error',
    });

  const skus = m.map((x) => x.partNumber).filter((s): s is string => !!s);
  for (const [sku, itemId] of await skusOnEbay(db, skus))
    mapped.problems.push({
      field: 'sku',
      message: `${sku} is already on eBay (item ${itemId})`,
      severity: 'error',
    });

  const draftChanged = canonicalJson(row.draft) !== canonicalJson(mapped.draft);
  // A listing eBay rejected stays rejected until it changes (someone fixed it here or in
  // Salsify) or is reset with Check again; then it is checked like any other.
  const stillRejected = row.state === 'failed' && !draftChanged;
  const state: ListingState =
    row.state === 'held' || stillRejected
      ? (row.state as ListingState)
      : hasErrors(mapped.problems)
        ? 'error'
        : 'ready';
  await db
    .update(onboardingListing)
    .set({
      title: mapped.draft.title || m[0]!.partNumber || '',
      draft: mapped.draft,
      problems: mapped.problems,
      categorySource: mapped.categorySource,
      state,
      mappedAt: deps.now?.() ?? new Date(),
      updatedAt: deps.now?.() ?? new Date(),
      ...(draftChanged ? { verifiedAt: null, verifyResult: null } : {}),
      // eBay's rejection is in the audit log; it no longer describes the changed listing.
      ...(row.state === 'failed' && !stillRejected ? { lastError: null } : {}),
    })
    .where(eq(onboardingListing.id, id));
  return mapped;
}

/**
 * JSON with object keys sorted, to compare a draft with one read back from jsonb (which reorders
 * keys and drops undefined values, as JSON.stringify also does).
 */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(
          Object.entries(v as Record<string, unknown>).sort(([a], [b]) =>
            a < b ? -1 : a > b ? 1 : 0,
          ),
        )
      : v,
  );
}

/** Re-map every listing that has not been sent to eBay. */
export async function mapAll(deps: OnboardingDeps): Promise<number> {
  const settings = await getOnboardingSettings(deps.db);
  const rows = await deps.db
    .select({ id: onboardingListing.id })
    .from(onboardingListing)
    .where(inArray(onboardingListing.state, EDITABLE_STATES));
  for (const r of rows) await mapListing(deps, r.id, settings);
  return rows.length;
}

// ---------------------------------------------------------------------------------------------
// eBay

export interface VerifyResult {
  ok: boolean;
  fees: Record<string, number>;
  warnings: string[];
  errors: string[];
}

const ebayErrors = (e: unknown): string[] =>
  e instanceof TradingApiError && e.errors.length
    ? e.errors.filter((x) => x.severity !== 'Warning').map((x) => `[${x.code}] ${x.message}`)
    : [e instanceof Error ? e.message : String(e)];

/** Dry run: ask eBay to check the listing (VerifyAddFixedPriceItem) without creating it. */
export async function verifyListing(
  deps: OnboardingDeps,
  id: number,
  userId: number | null,
): Promise<VerifyResult> {
  const mapped = await mapListing(deps, id);
  if (!mapped) throw new Error('This listing can no longer be changed');
  if (hasErrors(mapped.problems))
    return { ok: false, fees: {}, warnings: [], errors: ['Fix the problems listed first'] };
  const [row] = await deps.db.select().from(onboardingListing).where(eq(onboardingListing.id, id));
  let result: VerifyResult;
  try {
    const r = await deps.trading.verifyAddFixedPriceItem({ ...mapped.draft, uuid: row!.uuid });
    result = { ok: true, fees: r.fees, warnings: r.warnings, errors: [] };
  } catch (e) {
    result = { ok: false, fees: {}, warnings: [], errors: ebayErrors(e) };
  }
  const now = deps.now?.() ?? new Date();
  await deps.db
    .update(onboardingListing)
    .set({ verifiedAt: now, verifyResult: result, updatedAt: now })
    .where(eq(onboardingListing.id, id));
  await audit(deps.db, {
    userId,
    action: 'onboarding.verify',
    target: `listing:${id}`,
    details: { ok: result.ok, errors: result.errors },
  });
  return result;
}

/** Item ID from error 488 ("Duplicate UUID"): the listing was already created by an earlier try. */
function duplicateUuidItemId(e: unknown): string | null {
  if (!(e instanceof TradingApiError)) return null;
  const dup = e.errors.find((x) => x.code === '488');
  return dup?.message.match(/\b(\d{9,15})\b/)?.[1] ?? null;
}

export interface PublishOutcome {
  ok: boolean;
  itemId?: string;
  error?: string;
  writtenBack?: boolean;
}

/**
 * Create the listing on eBay, then write the eBay ID back to Salsify. Quantity is sent only here,
 * at creation; nothing in the platform changes quantity on eBay afterwards.
 */
export async function publishListing(
  deps: OnboardingDeps,
  id: number,
  userId: number | null,
): Promise<PublishOutcome> {
  const { db } = deps;
  await mapListing(deps, id);
  const now = () => deps.now?.() ?? new Date();
  const [claimed] = await db
    .update(onboardingListing)
    .set({ state: 'publishing', updatedAt: now() })
    .where(and(eq(onboardingListing.id, id), eq(onboardingListing.state, 'ready')))
    .returning();
  if (!claimed) return { ok: false, error: 'The listing is not ready to publish' };
  const draft = { ...(claimed.draft as ListingDraft), uuid: claimed.uuid };

  let itemId: string;
  let fees: Record<string, number> = {};
  let warnings: string[] = [];
  try {
    const r = await deps.trading.addFixedPriceItem(draft);
    itemId = r.itemId;
    fees = r.fees;
    warnings = r.warnings;
  } catch (e) {
    const existing = duplicateUuidItemId(e);
    if (!existing) {
      const errors = ebayErrors(e);
      await db
        .update(onboardingListing)
        .set({ state: 'failed', lastError: errors.join('\n'), updatedAt: now() })
        .where(eq(onboardingListing.id, id));
      await audit(db, {
        userId,
        action: 'onboarding.publish_failed',
        target: `listing:${id}`,
        details: { errors },
      });
      return { ok: false, error: errors.join('; ') };
    }
    itemId = existing;
  }

  await db
    .update(onboardingListing)
    .set({
      state: 'published',
      ebayItemId: itemId,
      publishedAt: now(),
      publishedByUserId: userId,
      lastError: null,
      updatedAt: now(),
    })
    .where(eq(onboardingListing.id, id));
  await audit(db, {
    userId,
    action: 'onboarding.publish',
    target: `listing:${id}`,
    details: { itemId, title: draft.title, fees, warnings, auto: userId === null },
  });
  const writtenBack = await writeBack(deps, id);
  return { ok: true, itemId, writtenBack };
}

/** eBay properties written to Salsify for a published listing. */
export function writeBackProperties(itemId: string, title: string, launched: Date) {
  return {
    [F.ebayId]: itemId,
    [F.ebayItemTitle]: title,
    [F.ebayStatus]: 'Active',
    'eBay URL': `https://www.ebay.com/itm/${itemId}`,
    'eBay Launch Date': launched.toISOString().slice(0, 10),
  };
}

/** Write the eBay ID to Salsify and read it back. Returns true once every product checks out. */
export async function writeBack(deps: OnboardingDeps, id: number): Promise<boolean> {
  const { db } = deps;
  const [row] = await db.select().from(onboardingListing).where(eq(onboardingListing.id, id));
  if (!row?.ebayItemId || row.state !== 'published') return row?.state === 'live';
  const m = await members(db, id);
  const props = writeBackProperties(row.ebayItemId, row.title, row.publishedAt ?? new Date());
  const failures: string[] = [];
  const now = deps.now?.() ?? new Date();
  for (const p of m) {
    try {
      await deps.salsify.updateProduct(p.salsifyId, props);
      const fresh = await deps.salsify.getProduct(p.salsifyId);
      await storeRaw(db, [fresh], now);
      if (text(fresh, F.ebayId) !== row.ebayItemId)
        failures.push(`${p.partNumber ?? p.salsifyId}: eBay ID did not save`);
    } catch (e) {
      failures.push(
        `${p.partNumber ?? p.salsifyId}: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }
  const ok = failures.length === 0;
  await db
    .update(onboardingListing)
    .set(
      ok
        ? { state: 'live', writtenBackAt: now, lastError: null, updatedAt: now }
        : { lastError: `Salsify write-back: ${failures.join('; ')}`, updatedAt: now },
    )
    .where(eq(onboardingListing.id, id));
  await audit(db, {
    userId: null,
    action: ok ? 'onboarding.writeback' : 'onboarding.writeback_failed',
    target: `listing:${id}`,
    details: { itemId: row.ebayItemId, products: m.map((x) => x.salsifyId), failures },
  });
  return ok;
}

// ---------------------------------------------------------------------------------------------
// Board actions

async function editableListing(db: Db, id: number) {
  const [row] = await db.select().from(onboardingListing).where(eq(onboardingListing.id, id));
  if (!row) throw new Error('Listing not found');
  if (!EDITABLE_STATES.includes(row.state as ListingState))
    throw new Error('This listing has been sent to eBay and can no longer be changed here');
  return row;
}

export async function setOverrides(db: Db, id: number, overrides: ListingOverrides) {
  await editableListing(db, id);
  await db
    .update(onboardingListing)
    .set({ overrides, updatedAt: new Date() })
    .where(eq(onboardingListing.id, id));
}

/**
 * A change from the bulk editor. A field left out is unchanged; an empty title, category or
 * item specific removes that override, so the Salsify value (or category default) applies again.
 */
export interface OverrideEdit {
  title?: string | null;
  categoryId?: string | null;
  shippingPolicyId?: string | null;
  itemSpecifics?: Record<string, string[] | null>;
}

/** Apply an edit on top of a listing's overrides, keeping the rest. Returns the new overrides. */
export function applyOverrideEdit(current: ListingOverrides, edit: OverrideEdit): ListingOverrides {
  const o: ListingOverrides = structuredClone(current);
  for (const key of ['title', 'categoryId', 'shippingPolicyId'] as const) {
    if (!(key in edit)) continue;
    const v = edit[key]?.trim();
    if (v) o[key] = v;
    else delete o[key];
  }
  if (edit.itemSpecifics) {
    const specs = { ...(o.itemSpecifics ?? {}) };
    for (const [name, values] of Object.entries(edit.itemSpecifics)) {
      const clean = (values ?? []).map((v) => v.trim()).filter(Boolean);
      if (clean.length) specs[name] = clean;
      else delete specs[name];
    }
    if (Object.keys(specs).length) o.itemSpecifics = specs;
    else delete o.itemSpecifics;
  }
  return o;
}

/** Merge a bulk-editor edit into a listing's overrides (the listing must still be editable). */
export async function editOverrides(
  db: Db,
  id: number,
  edit: OverrideEdit,
): Promise<ListingOverrides> {
  const row = await editableListing(db, id);
  const overrides = applyOverrideEdit((row.overrides ?? {}) as ListingOverrides, edit);
  await db
    .update(onboardingListing)
    .set({ overrides, updatedAt: new Date() })
    .where(eq(onboardingListing.id, id));
  return overrides;
}

/** Held listings are never auto-published. Releasing one sends it back through validation. */
export async function setHeld(db: Db, id: number, held: boolean) {
  const row = await editableListing(db, id);
  if (held === (row.state === 'held')) return;
  await db
    .update(onboardingListing)
    .set({ state: held ? 'held' : 'error', updatedAt: new Date() })
    .where(eq(onboardingListing.id, id));
}

/** After eBay rejected a listing: clear the failure so the next mapping can mark it ready again. */
export async function resetFailed(db: Db, id: number) {
  await db
    .update(onboardingListing)
    .set({ state: 'error', lastError: null, updatedAt: new Date() })
    .where(and(eq(onboardingListing.id, id), eq(onboardingListing.state, 'failed')));
}

/**
 * Put products into one new variation listing. The products may come from different Salsify
 * parents. Their current listings must not have been sent to eBay.
 */
export async function groupProducts(db: Db, salsifyIds: string[]): Promise<number> {
  const ids = [...new Set(salsifyIds)];
  if (ids.length < 2) throw new Error('Choose at least two products to group');
  const products = await db
    .select()
    .from(onboardingProduct)
    .where(inArray(onboardingProduct.salsifyId, ids));
  if (products.length !== ids.length)
    throw new Error('Some of those products are not on the board');
  for (const p of products) {
    if (!p.onList || p.skipReason)
      throw new Error(
        `${p.partNumber ?? p.salsifyId} cannot be listed (${p.skipReason ?? 'not on the list'})`,
      );
  }
  const current = [
    ...new Set(products.map((p) => p.listingId).filter((x): x is number => x !== null)),
  ];
  if (current.length) {
    const locked = await db
      .select({ id: onboardingListing.id })
      .from(onboardingListing)
      .where(
        and(
          inArray(onboardingListing.id, current),
          inArray(onboardingListing.state, ON_EBAY_STATES),
        ),
      );
    if (locked.length) throw new Error('Some of those products are already on eBay');
  }
  const [l] = await db
    .insert(onboardingListing)
    .values({ kind: 'variation', uuid: newUuid() })
    .returning({ id: onboardingListing.id });
  await db
    .update(onboardingProduct)
    .set({ listingId: l!.id })
    .where(inArray(onboardingProduct.salsifyId, ids));
  await deleteEmptyListings(db);
  return l!.id;
}

/** Split a variation listing back into one single listing per product. */
export async function ungroupListing(db: Db, id: number): Promise<number[]> {
  const row = await editableListing(db, id);
  if (row.kind !== 'variation') throw new Error('Only variation listings can be split');
  const m = await members(db, id);
  const created: number[] = [];
  for (const p of m) {
    const [l] = await db
      .insert(onboardingListing)
      .values({ kind: 'single', uuid: newUuid(), title: p.partNumber ?? p.salsifyId })
      .returning({ id: onboardingListing.id });
    await db
      .update(onboardingProduct)
      .set({ listingId: l!.id })
      .where(eq(onboardingProduct.salsifyId, p.salsifyId));
    created.push(l!.id);
  }
  await db.delete(onboardingListing).where(eq(onboardingListing.id, id));
  return created;
}

// ---------------------------------------------------------------------------------------------
// Worker run

export interface OnboardingRunResult extends PickupResult {
  mapped: number;
  writtenBack: number;
  autoPublished: number;
  autoFailed: number;
}

/** The 15-minute job: pick up, map, retry write-backs, then auto-publish if it is turned on. */
export async function runOnboarding(deps: OnboardingDeps): Promise<OnboardingRunResult> {
  const pickup = await pickupFromList(deps);
  const mapped = await mapAll(deps);

  let writtenBack = 0;
  const pending = await deps.db
    .select({ id: onboardingListing.id })
    .from(onboardingListing)
    .where(eq(onboardingListing.state, 'published'));
  for (const p of pending) if (await writeBack(deps, p.id)) writtenBack++;

  let autoPublished = 0;
  let autoFailed = 0;
  const settings = await getOnboardingSettings(deps.db);
  if (settings.autoPublish) {
    const ready = await deps.db
      .select({ id: onboardingListing.id })
      .from(onboardingListing)
      .where(eq(onboardingListing.state, 'ready'))
      .orderBy(asc(onboardingListing.createdAt))
      .limit(settings.autoPublishPerRun);
    for (const r of ready) {
      const out = await publishListing(deps, r.id, null);
      if (out.ok) autoPublished++;
      else autoFailed++;
    }
  }
  return { ...pickup, mapped, writtenBack, autoPublished, autoFailed };
}

export interface SyncResult {
  products: number;
  failed: string[];
  /** The first error Salsify gave, when any product failed. */
  error?: string;
  listings: number;
}

/**
 * Fetch the products of these listings (and their parents) from Salsify again, then check the
 * editable ones, so new Salsify values show up without waiting for the next pickup.
 */
export async function syncListingsFromSalsify(
  deps: OnboardingDeps,
  listingIds: number[],
  concurrency = 4,
): Promise<SyncResult> {
  const { db } = deps;
  const now = deps.now?.() ?? new Date();
  if (!listingIds.length) return { products: 0, failed: [], listings: 0 };
  const members = await db
    .select({ salsifyId: onboardingProduct.salsifyId })
    .from(onboardingProduct)
    .where(inArray(onboardingProduct.listingId, listingIds));
  const failed: string[] = [];
  let error: string | undefined;
  let products = 0;
  const fetchAll = async (ids: string[]) => {
    const fetched: RawProduct[] = [];
    const queue = [...new Set(ids)];
    await Promise.all(
      Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
        for (let id = queue.shift(); id; id = queue.shift()) {
          try {
            const raw = await deps.salsify.getProduct(id);
            await storeRaw(db, [raw], now);
            fetched.push(raw);
            products++;
          } catch (e) {
            failed.push(id);
            error ??= e instanceof Error ? e.message : String(e);
          }
        }
      }),
    );
    return fetched;
  };
  const own = await fetchAll(members.map((m) => m.salsifyId));
  // Parents hold inherited values, so refresh them too.
  await fetchAll(own.map((r) => parentOf(r)).filter((p): p is string => !!p));

  return {
    products,
    failed,
    ...(error ? { error } : {}),
    listings: await remapListings(deps, listingIds),
  };
}

/** Check these listings again (the editable ones) from the cached Salsify data. */
export async function remapListings(deps: OnboardingDeps, listingIds: number[]): Promise<number> {
  if (!listingIds.length) return 0;
  const editable = await deps.db
    .select({ id: onboardingListing.id })
    .from(onboardingListing)
    .where(
      and(
        inArray(onboardingListing.id, listingIds),
        inArray(onboardingListing.state, EDITABLE_STATES),
      ),
    );
  for (const { id } of editable) await mapListing(deps, id);
  return editable.length;
}
