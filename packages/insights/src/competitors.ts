/**
 * Competitor price watch: for every live listing with a UPC/EAN, the cheapest new, fixed-price
 * listing from another seller (Browse API by GTIN). A seventh of the listings is checked each
 * night, so every listing is checked weekly.
 */
import { and, asc, eq, notInArray, sql } from 'drizzle-orm';
import { competitorPrice, ebayConnection, ebayListing, listingDetail, type Db } from '@emp/db';
import { EbayApiError, type BrowseClient, type MarketListing } from '@emp/ebay';
import { syncAlerts } from '@emp/ops';

/** A competitor this much cheaper (price + shipping vs our price) counts as undercutting. */
export const UNDERCUT_PERCENT = 5;
export const ROTATION_DAYS = 7;

export interface CompetitorDeps {
  db: Db;
  browse: Pick<BrowseClient, 'searchByGtin'>;
  now?: () => Date;
}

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

/** Nightly: check the next seventh of the listings with a UPC, oldest-checked first. */
export async function refreshCompetitorPrices(deps: CompetitorDeps) {
  const now = deps.now?.() ?? new Date();
  const gtin = sql<string>`coalesce(${listingDetail.upc}, ${listingDetail.ean})`;
  const watched = await deps.db
    .select({ itemId: ebayListing.itemId, price: ebayListing.price, gtin })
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
  const batch = watched.slice(0, Math.ceil(watched.length / ROTATION_DAYS));
  const ourIds = new Set(
    (await deps.db.select({ id: ebayListing.itemId }).from(ebayListing)).map((r) => r.id),
  );
  const [conn] = await deps.db.select({ user: ebayConnection.ebayUserId }).from(ebayConnection);
  const ours = { itemIds: ourIds, seller: conn?.user ?? null };
  let checked = 0;
  let failed = 0;
  for (const w of batch) {
    const ourPrice = w.price === null ? null : w.price;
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
    } catch (e) {
      // A bad GTIN is recorded; anything else (token, network) stops the run.
      if (!(e instanceof EbayApiError) || e.status >= 500 || e.status === 401 || e.status === 429)
        throw e;
      failed++;
      const set = { gtin: w.gtin, ourPrice, error: e.message.slice(0, 300), checkedAt: now };
      await deps.db
        .insert(competitorPrice)
        .values({ itemId: w.itemId, ...set })
        .onConflictDoUpdate({ target: competitorPrice.itemId, set });
    }
  }
  // Listings no longer live or without a UPC are no longer watched.
  const ids = watched.map((w) => w.itemId);
  await deps.db
    .delete(competitorPrice)
    .where(ids.length ? notInArray(competitorPrice.itemId, ids) : undefined);
  await syncCompetitorAlert(deps.db, now);
  return { watched: watched.length, checked, failed };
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

/** Watched listings that haven't been checked yet (for the page's coverage line). */
export async function competitorCoverage(db: Db) {
  const [r] = await db
    .select({
      withGtin: sql<number>`count(*)::int`,
      checked: sql<number>`count(${competitorPrice.itemId})::int`,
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
