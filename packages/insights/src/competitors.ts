/**
 * Competitor price watch: for every live listing with a UPC/EAN, the cheapest new, fixed-price
 * listing from another seller (Browse API by GTIN). Each run checks every listing not checked in
 * the last week (new ones first), so the first run covers them all and each is re-checked weekly.
 */
import { and, asc, eq, gte, notInArray, sql } from 'drizzle-orm';
import { competitorPrice, ebayConnection, ebayListing, listingDetail, type Db } from '@emp/db';
import { EbayApiError, type BrowseClient, type MarketListing } from '@emp/ebay';
import { syncAlerts } from '@emp/ops';

/** A competitor this much cheaper (price + shipping vs our price) counts as undercutting. */
export const UNDERCUT_PERCENT = 5;
export const ROTATION_DAYS = 7;
/**
 * At most this many searches a run: eBay's Browse API allows 5,000 calls a day. Listings past it
 * are checked on the next run.
 */
export const MAX_CHECKS_PER_RUN = 3000;
/** This many failures in a row means eBay (or the network) is down: the run stops. */
const MAX_FAILURES_IN_A_ROW = 10;

export interface CompetitorDeps {
  db: Db;
  browse: Pick<BrowseClient, 'searchByGtin'>;
  now?: () => Date;
  /** Pause between searches, to stay clear of eBay's short-term rate limit. Default 100 ms. */
  pauseMs?: number;
}

export interface CompetitorRunResult {
  watched: number;
  /** Listings due a check this run (never checked, or not in the last week). */
  due: number;
  checked: number;
  failed: number;
  /** Why the run stopped before checking every listing due; the next run carries on. */
  stopped?: string;
}

/** A listing is due when it hasn't been checked for this long (a little under a week, so the
 * nightly run that falls on day 7 picks it up). */
const DUE_AFTER_MS = (ROTATION_DAYS - 0.5) * 86_400_000;

export const total = (m: Pick<MarketListing, 'price' | 'shipping'>) =>
  Math.round((m.price + (m.shipping ?? 0)) * 100) / 100;

/** The cheapest listing that isn't ours. Exported for tests. */
export function cheapestOther(
  found: MarketListing[],
  ours: { itemIds: Set<string>; seller: string | null },
) {
  const others = found.filter(
    (m) =>
      !ours.itemIds.has(m.itemId) &&
      !(ours.seller && m.seller && m.seller.toLowerCase() === ours.seller.toLowerCase()),
  );
  const lowest = [...others].sort((a, b) => total(a) - total(b))[0] ?? null;
  return { count: others.length, lowest };
}

/** How much cheaper the competitor is, as a percentage of our price (negative: we're cheaper). */
export const gapPercent = (ourPrice: number | null, lowestTotal: number | null) =>
  ourPrice && lowestTotal !== null ? (100 * (ourPrice - lowestTotal)) / ourPrice : null;

/** Nightly: check every listing with a UPC that is due, never-checked and oldest first. */
export async function refreshCompetitorPrices(deps: CompetitorDeps): Promise<CompetitorRunResult> {
  const now = deps.now?.() ?? new Date();
  const pause = deps.pauseMs ?? 100;
  const gtin = sql<string>`coalesce(${listingDetail.upc}, ${listingDetail.ean})`;
  const watched = await deps.db
    .select({
      itemId: ebayListing.itemId,
      price: ebayListing.price,
      gtin,
      checkedAt: competitorPrice.checkedAt,
    })
    .from(ebayListing)
    .innerJoin(listingDetail, eq(listingDetail.itemId, ebayListing.itemId))
    .leftJoin(competitorPrice, eq(competitorPrice.itemId, ebayListing.itemId))
    .where(
      and(
        eq(ebayListing.active, true),
        sql`coalesce(${listingDetail.upc}, ${listingDetail.ean}) is not null`,
      ),
    )
    .orderBy(sql`${competitorPrice.checkedAt} asc nulls first`, asc(ebayListing.itemId));
  const dueBefore = now.getTime() - DUE_AFTER_MS;
  const due = watched.filter((w) => !w.checkedAt || w.checkedAt.getTime() <= dueBefore);
  const batch = due.slice(0, MAX_CHECKS_PER_RUN);
  const ourIds = new Set(
    (await deps.db.select({ id: ebayListing.itemId }).from(ebayListing)).map((r) => r.id),
  );
  const [conn] = await deps.db.select({ user: ebayConnection.ebayUserId }).from(ebayConnection);
  const ours = { itemIds: ourIds, seller: conn?.user ?? null };
  let checked = 0;
  let failed = 0;
  let inARow = 0;
  let stopped: string | undefined;
  for (const [i, w] of batch.entries()) {
    const ourPrice = w.price === null ? null : w.price;
    if (i > 0 && pause > 0) await new Promise((r) => setTimeout(r, pause));
    try {
      const { count, lowest } = cheapestOther(await deps.browse.searchByGtin(w.gtin), ours);
      const set = {
        gtin: w.gtin,
        ourPrice,
        competitors: count,
        lowestItemId: lowest?.itemId ?? null,
        lowestTitle: lowest?.title.slice(0, 300) ?? null,
        lowestSeller: lowest?.seller ?? null,
        lowestPrice: lowest ? lowest.price.toFixed(2) : null,
        lowestShipping: lowest?.shipping === null || !lowest ? null : lowest.shipping.toFixed(2),
        lowestTotal: lowest ? total(lowest).toFixed(2) : null,
        error: null,
        checkedAt: now,
      };
      await deps.db
        .insert(competitorPrice)
        .values({ itemId: w.itemId, ...set })
        .onConflictDoUpdate({ target: competitorPrice.itemId, set });
      checked++;
      inARow = 0;
    } catch (e) {
      // The token is refused: nothing else will work either.
      if (e instanceof EbayApiError && (e.status === 401 || e.status === 403)) throw e;
      // eBay's limit is reached (after the client's retries): keep what's done, carry on next run.
      if (e instanceof EbayApiError && e.status === 429) {
        stopped = `eBay's search limit was reached after ${checked + failed} checks`;
        break;
      }
      // Anything else (a bad GTIN, an eBay or network error) is recorded on the listing, which
      // stays due, unless they all fail.
      if (++inARow >= MAX_FAILURES_IN_A_ROW) {
        stopped = `${inARow} searches in a row failed (last: ${errorText(e).slice(0, 200)})`;
        failed++;
        await recordError(deps.db, w, ourPrice, e);
        break;
      }
      failed++;
      await recordError(deps.db, w, ourPrice, e);
    }
  }
  if (!stopped && due.length > batch.length)
    stopped = `${(due.length - batch.length).toLocaleString('en-US')} more are due (at most ${MAX_CHECKS_PER_RUN.toLocaleString('en-US')} a run)`;
  // Listings no longer live or without a UPC are no longer watched.
  const ids = watched.map((w) => w.itemId);
  await deps.db
    .delete(competitorPrice)
    .where(ids.length ? notInArray(competitorPrice.itemId, ids) : undefined);
  await syncCompetitorAlert(deps.db, now);
  return { watched: watched.length, due: due.length, checked, failed, ...(stopped && { stopped }) };
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * Keep the error on the listing. A listing never checked is stored with a checked time long ago,
 * so it stays due; one checked before keeps its last result and time, so it is retried next run.
 */
async function recordError(
  db: Db,
  w: { itemId: string; gtin: string },
  ourPrice: string | null,
  e: unknown,
) {
  const error = errorText(e).slice(0, 300);
  await db
    .insert(competitorPrice)
    .values({ itemId: w.itemId, gtin: w.gtin, ourPrice, error, checkedAt: new Date(0) })
    .onConflictDoUpdate({ target: competitorPrice.itemId, set: { gtin: w.gtin, ourPrice, error } });
}

export interface CompetitorRow {
  itemId: string;
  sku: string | null;
  title: string;
  ourPrice: number | null;
  gtin: string;
  competitors: number;
  lowestItemId: string | null;
  lowestTitle: string | null;
  lowestSeller: string | null;
  lowestPrice: number | null;
  lowestShipping: number | null;
  lowestTotal: number | null;
  gap: number | null;
  error: string | null;
  checkedAt: Date;
}

export async function competitorRows(db: Db): Promise<CompetitorRow[]> {
  const rows = await db
    .select({
      c: competitorPrice,
      sku: ebayListing.sku,
      title: ebayListing.title,
      price: ebayListing.price,
    })
    .from(competitorPrice)
    .innerJoin(ebayListing, eq(ebayListing.itemId, competitorPrice.itemId));
  const n = (v: string | null) => (v === null ? null : Number(v));
  return rows.map(({ c, sku, title, price }) => {
    const ourPrice = n(price) ?? n(c.ourPrice);
    const lowestTotal = n(c.lowestTotal);
    return {
      itemId: c.itemId,
      sku,
      title,
      ourPrice,
      gtin: c.gtin,
      competitors: c.competitors,
      lowestItemId: c.lowestItemId,
      lowestTitle: c.lowestTitle,
      lowestSeller: c.lowestSeller,
      lowestPrice: n(c.lowestPrice),
      lowestShipping: n(c.lowestShipping),
      lowestTotal,
      gap: gapPercent(ourPrice, lowestTotal),
      error: c.error,
      checkedAt: c.checkedAt,
    };
  });
}

export const isUndercut = (r: Pick<CompetitorRow, 'gap'>) =>
  r.gap !== null && r.gap > UNDERCUT_PERCENT;

/** One alert while listings are undercut. */
export async function syncCompetitorAlert(db: Db, now = new Date()) {
  const n = (await competitorRows(db)).filter(isUndercut).length;
  await syncAlerts(
    db,
    'competitors:',
    n
      ? [
          {
            key: 'competitors:undercut',
            category: 'competitors',
            severity: 'warning',
            title: `${n} listing${n === 1 ? ' is' : 's are'} undercut by more than ${UNDERCUT_PERCENT}%`,
            link: '/competitors?view=undercut',
          },
        ]
      : [],
    now,
  );
}

/** Watched listings, and how many have a result from the last week (for the page's stats). */
export async function competitorCoverage(db: Db, now = new Date()) {
  const since = new Date(now.getTime() - ROTATION_DAYS * 86_400_000);
  const [r] = await db
    .select({
      withGtin: sql<number>`count(*)::int`,
      checked: sql<number>`count(${competitorPrice.itemId}) filter (where ${gte(competitorPrice.checkedAt, since)})::int`,
    })
    .from(ebayListing)
    .innerJoin(listingDetail, eq(listingDetail.itemId, ebayListing.itemId))
    .leftJoin(competitorPrice, eq(competitorPrice.itemId, ebayListing.itemId))
    .where(
      and(
        eq(ebayListing.active, true),
        sql`coalesce(${listingDetail.upc}, ${listingDetail.ean}) is not null`,
      ),
    );
  return { withGtin: r?.withGtin ?? 0, checked: r?.checked ?? 0 };
}
