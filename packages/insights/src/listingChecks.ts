/**
 * Listing checks. eBay's Compliance API is retired, so the platform checks listings itself:
 * GetItem a few hundred listings a day in rotation, then compare each with its category's
 * required and recommended item specifics, photos, SKU and product IDs. Listings eBay ended
 * for a policy violation come from GetSellerList.
 */
import { and, asc, eq, gte, inArray, sql } from 'drizzle-orm';
import {
  adminEndedListing,
  ebayCategoryAspects,
  ebayListing,
  listingCheck,
  listingDetail,
  type Db,
} from '@emp/db';
import {
  TradingApiError,
  type CategoryAspect,
  type ItemDetail,
  type TradingClient,
} from '@emp/ebay';
import { syncAlerts, type AlertInput, type AlertSeverity } from '@emp/ops';

export const CHECKS = {
  'admin-ended': { label: 'Ended by eBay', severity: 'critical' },
  'required-specifics': { label: 'Missing required item specifics', severity: 'warning' },
  'no-photos': { label: 'No photos', severity: 'warning' },
  'no-sku': { label: 'No SKU', severity: 'warning' },
  'recommended-specifics': { label: 'Missing recommended item specifics', severity: 'info' },
  'few-photos': { label: 'Fewer than 3 photos', severity: 'info' },
  'no-product-id': { label: 'No UPC or EAN', severity: 'info' },
} as const satisfies Record<string, { label: string; severity: AlertSeverity }>;
export type CheckName = keyof typeof CHECKS;
export const checkNames = Object.keys(CHECKS) as CheckName[];

/** Listings read with GetItem per daily run: about 2,400 listings are all read in ~5 days. */
export const DETAILS_PER_RUN = 500;
/** Category aspects are refetched after a week; at most this many per run. */
const ASPECT_CACHE_DAYS = 7;
const ASPECT_FETCHES_PER_RUN = 60;
/** Look back this far for listings eBay ended. */
export const ADMIN_ENDED_DAYS = 30;
const MIN_PHOTOS = 3;

export interface Finding {
  check: CheckName;
  detail: string;
}

export interface CheckedListing {
  sku: string | null;
  variationSkus: string[];
}

const norm = (s: string) => s.trim().toLowerCase();

/** The problems with one listing. `detail` and `aspects` are null when not known yet. */
export function checkListing(
  listing: CheckedListing,
  detail: Pick<ItemDetail, 'specifics' | 'pictureCount' | 'upc' | 'ean'> | null,
  aspects: CategoryAspect[] | null,
): Finding[] {
  const out: Finding[] = [];
  if (!listing.sku && !listing.variationSkus.length)
    out.push({
      check: 'no-sku',
      detail: 'The listing has no SKU, so it cannot be matched to Salsify.',
    });
  if (!detail) return out;
  if (aspects) {
    const have = new Set(
      Object.entries(detail.specifics)
        .filter(([, v]) => v.some((x) => x.trim()))
        .map(([k]) => norm(k)),
    );
    const missing = (pick: (a: CategoryAspect) => boolean) =>
      aspects.filter((a) => pick(a) && !have.has(norm(a.name))).map((a) => a.name);
    const req = missing((a) => a.required);
    if (req.length) out.push({ check: 'required-specifics', detail: req.join(', ') });
    const rec = missing((a) => a.recommended && !a.required);
    if (rec.length) out.push({ check: 'recommended-specifics', detail: rec.join(', ') });
  }
  if (detail.pictureCount === 0) out.push({ check: 'no-photos', detail: 'No photos.' });
  else if (detail.pictureCount < MIN_PHOTOS)
    out.push({
      check: 'few-photos',
      detail: `${detail.pictureCount} photo${detail.pictureCount === 1 ? '' : 's'}.`,
    });
  if (!detail.upc && !detail.ean)
    out.push({ check: 'no-product-id', detail: 'No UPC or EAN on the listing.' });
  return out;
}

export interface ListingCheckDeps {
  db: Db;
  trading: Pick<TradingClient, 'getItemDetail' | 'getAdminEndedListings'>;
  fetchAspects: (categoryId: string) => Promise<CategoryAspect[]>;
  now?: () => Date;
}

/** Read the next listings due (never read first, then the oldest) with GetItem. */
export async function refreshListingDetails(deps: ListingCheckDeps, limit = DETAILS_PER_RUN) {
  const now = deps.now?.() ?? new Date();
  const due = await deps.db
    .select({ itemId: ebayListing.itemId })
    .from(ebayListing)
    .leftJoin(listingDetail, eq(listingDetail.itemId, ebayListing.itemId))
    .where(eq(ebayListing.active, true))
    .orderBy(sql`${listingDetail.fetchedAt} asc nulls first`, asc(ebayListing.itemId))
    .limit(limit);
  let fetched = 0;
  let failed = 0;
  for (const { itemId } of due) {
    try {
      const d = await deps.trading.getItemDetail(itemId);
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
        site: d.site,
        error: null,
        fetchedAt: now,
      };
      await deps.db
        .insert(listingDetail)
        .values({ itemId, ...row })
        .onConflictDoUpdate({ target: listingDetail.itemId, set: row });
      fetched++;
    } catch (e) {
      // A problem with one listing (e.g. it just ended) is kept; anything else stops the run.
      if (!(e instanceof TradingApiError)) throw e;
      failed++;
      await deps.db
        .insert(listingDetail)
        .values({ itemId, error: e.message.slice(0, 500), fetchedAt: now })
        .onConflictDoUpdate({
          target: listingDetail.itemId,
          set: { error: e.message.slice(0, 500), fetchedAt: now },
        });
    }
  }
  return { fetched, failed };
}

/** Store the listings eBay ended for a policy violation in the last 30 days. */
export async function refreshAdminEnded(deps: ListingCheckDeps) {
  const now = deps.now?.() ?? new Date();
  const from = new Date(now.getTime() - ADMIN_ENDED_DAYS * 86_400_000);
  const rows = await deps.trading.getAdminEndedListings(from, now);
  for (const r of rows) {
    const set = {
      sku: r.sku,
      title: r.title,
      endTime: r.endTime ? new Date(r.endTime) : null,
      policyId: r.policyId,
      policyText: r.policyText,
    };
    await deps.db
      .insert(adminEndedListing)
      .values({ itemId: r.itemId, ...set, firstSeenAt: now })
      .onConflictDoUpdate({ target: adminEndedListing.itemId, set });
  }
  return rows.length;
}

/** Category aspects from the cache, fetching missing or stale ones (a limited number per run). */
async function aspectsByCategory(
  deps: ListingCheckDeps,
  categoryIds: string[],
  now: Date,
): Promise<Map<string, CategoryAspect[]>> {
  const out = new Map<string, CategoryAspect[]>();
  if (!categoryIds.length) return out;
  const cached = await deps.db
    .select()
    .from(ebayCategoryAspects)
    .where(inArray(ebayCategoryAspects.categoryId, categoryIds));
  const fresh = new Set<string>();
  for (const c of cached) {
    out.set(c.categoryId, c.aspects as CategoryAspect[]);
    if (now.getTime() - c.fetchedAt.getTime() < ASPECT_CACHE_DAYS * 86_400_000)
      fresh.add(c.categoryId);
  }
  let fetches = 0;
  for (const id of categoryIds) {
    if (fresh.has(id) || fetches >= ASPECT_FETCHES_PER_RUN) continue;
    fetches++;
    try {
      const aspects = await deps.fetchAspects(id);
      out.set(id, aspects);
      await deps.db
        .insert(ebayCategoryAspects)
        .values({ categoryId: id, aspects, fetchedAt: now })
        .onConflictDoUpdate({
          target: ebayCategoryAspects.categoryId,
          set: { aspects, fetchedAt: now },
        });
    } catch {
      // Keep a stale copy if there is one; the category is retried next run.
    }
  }
  return out;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Recheck every live listing from the stored details, rebuild listing_check and sync alerts. */
export async function runListingChecks(deps: ListingCheckDeps) {
  const now = deps.now?.() ?? new Date();
  const listings = await deps.db
    .select({
      itemId: ebayListing.itemId,
      sku: ebayListing.sku,
      variationSkus: ebayListing.variationSkus,
      categoryId: ebayListing.categoryId,
    })
    .from(ebayListing)
    .where(eq(ebayListing.active, true));
  const details = new Map(
    (await deps.db.select().from(listingDetail)).map((d) => [d.itemId, d] as const),
  );
  const categoryOf = (l: (typeof listings)[number]) =>
    details.get(l.itemId)?.categoryId ?? l.categoryId;
  const categories = [...new Set(listings.map(categoryOf).filter((c): c is string => !!c))];
  const aspects = await aspectsByCategory(deps, categories, now);

  const rows: (typeof listingCheck.$inferInsert)[] = [];
  for (const l of listings) {
    const d = details.get(l.itemId);
    const usable = d && !d.error ? d : null;
    const cat = categoryOf(l);
    const found = checkListing(
      l,
      usable
        ? {
            specifics: usable.specifics as Record<string, string[]>,
            pictureCount: usable.pictureCount,
            upc: usable.upc,
            ean: usable.ean,
          }
        : null,
      cat ? (aspects.get(cat) ?? null) : null,
    );
    for (const f of found)
      rows.push({
        itemId: l.itemId,
        check: f.check,
        severity: CHECKS[f.check].severity,
        detail: f.detail,
        foundAt: now,
      });
  }
  const ended = await deps.db
    .select()
    .from(adminEndedListing)
    .where(
      gte(adminEndedListing.firstSeenAt, new Date(now.getTime() - ADMIN_ENDED_DAYS * 86_400_000)),
    );
  for (const e of ended)
    rows.push({
      itemId: e.itemId,
      check: 'admin-ended',
      severity: 'critical',
      detail: e.policyText ?? 'Ended by eBay for a policy violation.',
      foundAt: now,
    });

  // Keep the first time each problem was found.
  const before = new Map(
    (await deps.db.select().from(listingCheck)).map(
      (r) => [`${r.itemId}|${r.check}`, r.foundAt] as const,
    ),
  );
  for (const r of rows) r.foundAt = before.get(`${r.itemId}|${r.check}`) ?? now;
  await deps.db.transaction(async (tx) => {
    await tx.delete(listingCheck);
    for (let i = 0; i < rows.length; i += 1000)
      await tx.insert(listingCheck).values(rows.slice(i, i + 1000));
  });

  const counts = Object.fromEntries(checkNames.map((c) => [c, 0])) as Record<CheckName, number>;
  for (const r of rows) counts[r.check as CheckName]++;
  // One alert per kind of problem (warnings only; info is on the page), and one per listing
  // eBay ended, since those need someone to read eBay's reason.
  const alerts: AlertInput[] = [];
  for (const c of checkNames) {
    const def = CHECKS[c];
    if (c === 'admin-ended' || def.severity !== 'warning' || !counts[c]) continue;
    alerts.push({
      key: `listings:${c}`,
      category: 'listings',
      severity: 'warning',
      title: `${def.label}: ${plural(counts[c], 'listing')}`,
      link: `/listings?check=${c}`,
    });
  }
  for (const e of ended)
    alerts.push({
      key: `listings:admin-ended:${e.itemId}`,
      category: 'listings',
      severity: 'critical',
      title: `eBay ended listing ${e.itemId}${e.sku ? ` (${e.sku})` : ''}`,
      detail: [e.title, e.policyText].filter(Boolean).join(' — '),
      link: `/listings?check=admin-ended`,
    });
  await syncAlerts(deps.db, 'listings:', alerts, now);

  const checked = listings.filter((l) => details.get(l.itemId) && !details.get(l.itemId)!.error);
  return { listings: listings.length, checked: checked.length, ...counts };
}

/** The daily job: admin-ended listings, the next batch of details, then the checks. */
export async function listingChecksJob(deps: ListingCheckDeps) {
  const adminEnded = await refreshAdminEnded(deps);
  const details = await refreshListingDetails(deps);
  const result = await runListingChecks(deps);
  return { adminEnded, ...details, ...result };
}

export interface ListingCheckRow {
  itemId: string;
  check: string;
  severity: string;
  detail: string;
  foundAt: Date;
  sku: string | null;
  title: string | null;
}

/** Problems for the Listings page, most serious first. */
export async function listChecks(
  db: Db,
  opts: { check?: string | null; q?: string | null; limit?: number } = {},
): Promise<ListingCheckRow[]> {
  const q = opts.q?.trim();
  return db
    .select({
      itemId: listingCheck.itemId,
      check: listingCheck.check,
      severity: listingCheck.severity,
      detail: listingCheck.detail,
      foundAt: listingCheck.foundAt,
      sku: sql<string | null>`coalesce(${ebayListing.sku}, ${adminEndedListing.sku})`,
      title: sql<string | null>`coalesce(${ebayListing.title}, ${adminEndedListing.title})`,
    })
    .from(listingCheck)
    .leftJoin(ebayListing, eq(ebayListing.itemId, listingCheck.itemId))
    .leftJoin(adminEndedListing, eq(adminEndedListing.itemId, listingCheck.itemId))
    .where(
      and(
        opts.check ? eq(listingCheck.check, opts.check) : undefined,
        q
          ? sql`(${listingCheck.itemId} ilike ${`%${q}%`} or coalesce(${ebayListing.sku}, ${adminEndedListing.sku}, '') ilike ${`%${q}%`} or coalesce(${ebayListing.title}, ${adminEndedListing.title}, '') ilike ${`%${q}%`})`
          : undefined,
      ),
    )
    .orderBy(
      sql`case ${listingCheck.severity} when 'critical' then 0 when 'warning' then 1 else 2 end`,
      asc(listingCheck.check),
      asc(sql`coalesce(${ebayListing.sku}, ${adminEndedListing.sku})`),
    )
    .limit(opts.limit ?? 500);
}

/** How many listings have each problem, and how far the GetItem rotation has got. */
export async function checkSummary(db: Db) {
  const byCheck = await db
    .select({ check: listingCheck.check, count: sql<number>`count(*)::int` })
    .from(listingCheck)
    .groupBy(listingCheck.check);
  const [cov] = await db
    .select({
      active: sql<number>`count(*)::int`,
      read: sql<number>`count(${listingDetail.itemId}) filter (where ${listingDetail.error} is null)::int`,
      oldest: sql<Date | null>`min(${listingDetail.fetchedAt})`,
    })
    .from(ebayListing)
    .leftJoin(listingDetail, eq(listingDetail.itemId, ebayListing.itemId))
    .where(eq(ebayListing.active, true));
  const counts = Object.fromEntries(checkNames.map((c) => [c, 0])) as Record<CheckName, number>;
  for (const r of byCheck) if (r.check in counts) counts[r.check as CheckName] = r.count;
  return {
    counts,
    active: cov?.active ?? 0,
    read: cov?.read ?? 0,
    oldest: cov?.oldest ? new Date(cov.oldest) : null,
  };
}
