/**
 * Missing item specifics: fill in, on live listings, the required and recommended item specifics
 * eBay's category asks for and the listing doesn't have (found by the listing checks), and send
 * them to eBay. Values go to eBay only. Each send re-reads the listing's specifics with GetItem
 * and adds the new ones, because ReviseFixedPriceItem replaces the whole set.
 */
import { and, asc, eq, inArray } from 'drizzle-orm';
import { audit } from '@emp/auth';
import {
  contentUpdateLog,
  ebayCategoryAspects,
  ebayListing,
  listingCheck,
  listingDetail,
  specificFix,
  type Db,
} from '@emp/db';
import { EBAY_LIMITS, TradingApiError, type CategoryAspect, type TradingClient } from '@emp/ebay';

export const SPECIFICS_PATH = '/listings/specifics';
/** The listing checks that name missing item specifics. */
export const SPECIFIC_CHECKS = ['required-specifics', 'recommended-specifics'] as const;
/** Several values for one item specific are typed separated by this. */
export const VALUE_SEPARATOR = ';';

export interface MissingSpecific {
  name: string;
  required: boolean;
  /** eBay accepts only `values`. */
  selectionOnly: boolean;
  multiValued: boolean;
  /** eBay's suggested (or, when selectionOnly, allowed) values for the listing's category. */
  values: string[];
  /** A value already filled in and waiting to be sent, or refused by eBay. */
  fix: { values: string[]; status: 'queued' | 'failed'; error: string | null } | null;
}

export interface ListingMissing {
  itemId: string;
  title: string;
  sku: string | null;
  categoryId: string | null;
  missing: MissingSpecific[];
}

const norm = (s: string) => s.trim().toLowerCase();

/**
 * The listings the checks found missing item specifics, with what each is missing worked out
 * from its stored specifics and its category's aspects (the same way the checks do).
 */
export async function listingsMissingSpecifics(
  db: Db,
  opts: { itemIds?: string[] } = {},
): Promise<ListingMissing[]> {
  const flagged = await db
    .selectDistinct({ itemId: listingCheck.itemId })
    .from(listingCheck)
    .where(
      and(
        inArray(listingCheck.check, [...SPECIFIC_CHECKS]),
        opts.itemIds ? inArray(listingCheck.itemId, opts.itemIds) : undefined,
      ),
    );
  const ids = flagged.map((r) => r.itemId);
  if (!ids.length) return [];
  const rows = await db
    .select({
      itemId: ebayListing.itemId,
      title: ebayListing.title,
      sku: ebayListing.sku,
      listingCategory: ebayListing.categoryId,
      detailCategory: listingDetail.categoryId,
      specifics: listingDetail.specifics,
    })
    .from(ebayListing)
    .innerJoin(listingDetail, eq(listingDetail.itemId, ebayListing.itemId))
    .where(inArray(ebayListing.itemId, ids))
    .orderBy(asc(ebayListing.title));
  const categories = [
    ...new Set(
      rows.map((r) => r.detailCategory ?? r.listingCategory).filter((c): c is string => !!c),
    ),
  ];
  const aspects = new Map(
    categories.length
      ? (
          await db
            .select()
            .from(ebayCategoryAspects)
            .where(inArray(ebayCategoryAspects.categoryId, categories))
        ).map((a) => [a.categoryId, a.aspects as CategoryAspect[]] as const)
      : [],
  );
  const fixes = new Map(
    (await db.select().from(specificFix).where(inArray(specificFix.itemId, ids))).map(
      (f) => [`${f.itemId}|${f.name}`, f] as const,
    ),
  );

  const out: ListingMissing[] = [];
  for (const r of rows) {
    const categoryId = r.detailCategory ?? r.listingCategory;
    const have = new Set(
      Object.entries((r.specifics ?? {}) as Record<string, string[]>)
        .filter(([, v]) => v.some((x) => x.trim()))
        .map(([k]) => norm(k)),
    );
    const missing = (aspects.get(categoryId ?? '') ?? [])
      .filter((a) => (a.required || a.recommended) && !have.has(norm(a.name)))
      .map((a): MissingSpecific => {
        const f = fixes.get(`${r.itemId}|${a.name}`);
        return {
          name: a.name,
          required: a.required,
          selectionOnly: a.selectionOnly,
          multiValued: a.multiValued,
          values: a.values,
          fix: f
            ? {
                values: f.values as string[],
                status: f.status as 'queued' | 'failed',
                error: f.error,
              }
            : null,
        };
      });
    if (missing.length)
      out.push({ itemId: r.itemId, title: r.title, sku: r.sku, categoryId, missing });
  }
  return out;
}

export interface SpecificSummary {
  name: string;
  listings: number;
  /** Required by eBay on at least one of the listings. */
  required: boolean;
  queued: number;
  failed: number;
}

/** Each missing item specific with how many listings lack it, most common first. */
export function summarizeMissing(listings: ListingMissing[]): SpecificSummary[] {
  const by = new Map<string, SpecificSummary>();
  for (const l of listings)
    for (const m of l.missing) {
      const s = by.get(m.name) ?? {
        name: m.name,
        listings: 0,
        required: false,
        queued: 0,
        failed: 0,
      };
      s.listings++;
      s.required ||= m.required;
      if (m.fix?.status === 'queued') s.queued++;
      if (m.fix?.status === 'failed') s.failed++;
      by.set(m.name, s);
    }
  return [...by.values()].sort(
    (a, b) =>
      Number(b.required) - Number(a.required) ||
      b.listings - a.listings ||
      a.name.localeCompare(b.name),
  );
}

export interface SpecificEntry {
  itemId: string;
  name: string;
  /** As typed: several values separated by `;` where the item specific allows several. */
  value: string;
}

/**
 * Check typed values against what eBay accepts for each listing: the item specific must still
 * be missing, a selection-only one must use one of eBay's values (matched ignoring case), and
 * each value must fit eBay's length limit. Returns the values to queue and the problems.
 */
export function validateEntries(listings: ListingMissing[], entries: SpecificEntry[]) {
  const byItem = new Map(listings.map((l) => [l.itemId, l]));
  const ok: { itemId: string; name: string; values: string[] }[] = [];
  const problems: string[] = [];
  for (const e of entries) {
    const raw = e.value.trim();
    if (!raw) continue;
    const l = byItem.get(e.itemId);
    const m = l?.missing.find((x) => x.name === e.name);
    if (!l || !m) {
      problems.push(`${e.itemId}: ${e.name} isn't missing any more.`);
      continue;
    }
    let values = (m.multiValued ? raw.split(VALUE_SEPARATOR) : [raw])
      .map((v) => v.trim())
      .filter(Boolean);
    values = [...new Set(values)];
    if (m.selectionOnly) {
      const allowed = new Map(m.values.map((v) => [norm(v), v]));
      const bad = values.filter((v) => !allowed.has(norm(v)));
      if (bad.length) {
        problems.push(`${l.sku ?? l.itemId}: eBay doesn't accept “${bad[0]}” for ${e.name}.`);
        continue;
      }
      values = values.map((v) => allowed.get(norm(v))!);
    }
    const long = values.find((v) => v.length > EBAY_LIMITS.specificValueLength);
    if (long) {
      problems.push(
        `${l.sku ?? l.itemId}: ${e.name} is over ${EBAY_LIMITS.specificValueLength} characters.`,
      );
      continue;
    }
    ok.push({ itemId: e.itemId, name: e.name, values });
  }
  return { ok, problems };
}

/** Queue values to send (replacing any refused or waiting value for the same item specific). */
export async function queueSpecifics(
  db: Db,
  fixes: { itemId: string; name: string; values: string[] }[],
  userId: number,
): Promise<number> {
  if (!fixes.length) return 0;
  const now = new Date();
  for (const f of fixes)
    await db
      .insert(specificFix)
      .values({ ...f, status: 'queued', queuedBy: userId, queuedAt: now })
      .onConflictDoUpdate({
        target: [specificFix.itemId, specificFix.name],
        set: { values: f.values, status: 'queued', error: null, queuedBy: userId, queuedAt: now },
      });
  await audit(db, {
    userId,
    action: 'listings.specifics-send',
    details: {
      listings: new Set(fixes.map((f) => f.itemId)).size,
      values: fixes.length,
      specifics: [...new Set(fixes.map((f) => f.name))].slice(0, 20),
    },
  });
  return fixes.length;
}

/** Drop values someone filled in but no longer wants sent (only ones not being sent now). */
export async function discardSpecific(db: Db, itemId: string, name: string, userId: number) {
  const gone = await db
    .delete(specificFix)
    .where(
      and(
        eq(specificFix.itemId, itemId),
        eq(specificFix.name, name),
        eq(specificFix.status, 'failed'),
      ),
    )
    .returning({ id: specificFix.id });
  if (gone.length)
    await audit(db, { userId, action: 'listings.specifics-discard', details: { itemId, name } });
  return gone.length;
}

export interface SpecificsSendDeps {
  db: Db;
  trading: Pick<TradingClient, 'getItemDetail' | 'reviseContent'>;
  now?: () => Date;
}

/** Send the queued item specifics: one revision per listing, adding them to its current set. */
export async function sendQueuedSpecifics(deps: SpecificsSendDeps) {
  const { db } = deps;
  const now = deps.now?.() ?? new Date();
  const queued = await db
    .select()
    .from(specificFix)
    .where(eq(specificFix.status, 'queued'))
    .orderBy(asc(specificFix.itemId), asc(specificFix.id));
  const byItem = new Map<string, (typeof queued)[number][]>();
  for (const q of queued) byItem.set(q.itemId, [...(byItem.get(q.itemId) ?? []), q]);
  const result = { listings: 0, sent: 0, failed: 0 };
  if (!byItem.size) return result;

  const listings = new Map(
    (
      await db
        .select({ itemId: ebayListing.itemId, title: ebayListing.title, sku: ebayListing.sku })
        .from(ebayListing)
        .where(inArray(ebayListing.itemId, [...byItem.keys()]))
    ).map((l) => [l.itemId, l] as const),
  );

  for (const [itemId, fixes] of byItem) {
    result.listings++;
    const l = listings.get(itemId);
    const after = Object.fromEntries(fixes.map((f) => [f.name, f.values as string[]]));
    const log = (ok: boolean, error: string | null) =>
      db.insert(contentUpdateLog).values(
        fixes.map((f) => ({
          itemId,
          sku: l?.sku ?? null,
          listingTitle: l?.title ?? null,
          field: 'specifics',
          before: null,
          after: { [f.name]: f.values as string[] },
          ok,
          error,
          userId: f.queuedBy,
          sentAt: now,
        })),
      );
    let merged: Record<string, string[]>;
    try {
      // eBay replaces the whole set, so start from what the listing has now.
      const fresh = await deps.trading.getItemDetail(itemId);
      merged = { ...fresh.specifics };
      for (const [name, values] of Object.entries(after)) {
        const existing = Object.keys(merged).find((k) => norm(k) === norm(name));
        if (existing) delete merged[existing];
        merged[name] = values;
      }
      await deps.trading.reviseContent({ itemId, itemSpecifics: merged });
    } catch (e) {
      if (!(e instanceof TradingApiError)) throw e;
      const error = e.message.slice(0, 1000);
      await db
        .update(specificFix)
        .set({ status: 'failed', error })
        .where(
          inArray(
            specificFix.id,
            fixes.map((f) => f.id),
          ),
        );
      await log(false, error);
      result.failed += fixes.length;
      continue;
    }
    await db.delete(specificFix).where(
      inArray(
        specificFix.id,
        fixes.map((f) => f.id),
      ),
    );
    await log(true, null);
    // What eBay has now, so the checks and the list stop showing them before the next read.
    await db
      .update(listingDetail)
      .set({ specifics: merged, fetchedAt: now })
      .where(eq(listingDetail.itemId, itemId));
    await clearFromChecks(db, itemId, Object.keys(after));
    result.sent += fixes.length;
  }
  return result;
}

/** Take the item specifics just sent off the listing's check rows (removing emptied rows). */
async function clearFromChecks(db: Db, itemId: string, names: string[]) {
  const done = new Set(names.map(norm));
  const rows = await db
    .select()
    .from(listingCheck)
    .where(and(eq(listingCheck.itemId, itemId), inArray(listingCheck.check, [...SPECIFIC_CHECKS])));
  for (const r of rows) {
    const left = r.detail
      .split(', ')
      .filter((n) => !done.has(norm(n)))
      .join(', ');
    const where = and(eq(listingCheck.itemId, itemId), eq(listingCheck.check, r.check));
    if (left) await db.update(listingCheck).set({ detail: left }).where(where);
    else await db.delete(listingCheck).where(where);
  }
}
