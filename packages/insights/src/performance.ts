/**
 * Listing performance from eBay's traffic report: impressions, views and sales per live listing
 * for the last 30 days and the 30 days before, sorted into segments that say what to fix.
 */
import { eq, notInArray } from 'drizzle-orm';
import { ebayListing, listingTraffic, type Db } from '@emp/db';
import { TRAFFIC_METRICS, type AnalyticsClient, type TrafficReport } from '@emp/ebay';

export const PERIOD_DAYS = 30;
const BATCH = 200;

export interface PerformanceDeps {
  db: Db;
  analytics: Pick<AnalyticsClient, 'listingTraffic'>;
  now?: () => Date;
}

const ymd = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (d: Date, n: number) => new Date(d.getTime() + n * 86_400_000);

/** The two 30-day windows ending yesterday (eBay's data for today is incomplete). */
export function trafficWindows(now: Date) {
  const end = addDays(new Date(`${ymd(now)}T00:00:00Z`), -1);
  return {
    current: { from: ymd(addDays(end, -(PERIOD_DAYS - 1))), to: ymd(end) },
    previous: {
      from: ymd(addDays(end, -(2 * PERIOD_DAYS - 1))),
      to: ymd(addDays(end, -PERIOD_DAYS)),
    },
  };
}

const n = (v: number | null | undefined) => Math.max(0, Math.round(v ?? 0));

function rowsFrom(report: TrafficReport, ids: string[]) {
  const byId = new Map(report.rows.map((r) => [r.listingId, r.metrics]));
  // Listings eBay leaves out of the report had no traffic.
  return ids.map((id) => {
    const m = byId.get(id) ?? {};
    return {
      itemId: id,
      impressions: n(m.LISTING_IMPRESSION_TOTAL),
      searchImpressions: n(m.LISTING_IMPRESSION_SEARCH_RESULTS_PAGE),
      views: n(m.LISTING_VIEWS_TOTAL),
      searchViews: n(m.LISTING_VIEWS_SOURCE_SEARCH_RESULTS_PAGE),
      sold: n(m.TRANSACTION),
    };
  });
}

/** Daily: read the traffic report for every live listing, 200 at a time, for both windows. */
export async function refreshListingTraffic(deps: PerformanceDeps) {
  const now = deps.now?.() ?? new Date();
  const windows = trafficWindows(now);
  const ids = (
    await deps.db
      .select({ itemId: ebayListing.itemId })
      .from(ebayListing)
      .where(eq(ebayListing.active, true))
      .orderBy(ebayListing.itemId)
  ).map((r) => r.itemId);
  let calls = 0;
  for (let i = 0; i < ids.length; i += BATCH) {
    const batch = ids.slice(i, i + BATCH);
    for (const period of ['current', 'previous'] as const) {
      const w = windows[period];
      const report = await deps.analytics.listingTraffic(batch, w.from, w.to, TRAFFIC_METRICS);
      calls++;
      for (const r of rowsFrom(report, batch)) {
        const set = { ...r, period, startDate: w.from, endDate: w.to, fetchedAt: now };
        await deps.db
          .insert(listingTraffic)
          .values(set)
          .onConflictDoUpdate({ target: [listingTraffic.itemId, listingTraffic.period], set });
      }
    }
  }
  if (ids.length)
    await deps.db.delete(listingTraffic).where(notInArray(listingTraffic.itemId, ids));
  else await deps.db.delete(listingTraffic);
  return { listings: ids.length, calls, from: windows.current.from, to: windows.current.to };
}

export interface Traffic {
  impressions: number;
  searchImpressions: number;
  views: number;
  searchViews: number;
  sold: number;
}

/** Search click-through: views from search / search impressions, as a percentage. */
export const ctr = (t: Traffic) =>
  t.searchImpressions ? (100 * t.searchViews) / t.searchImpressions : null;
/** Sales / views, as a percentage. */
export const conversion = (t: Traffic) => (t.views ? (100 * t.sold) / t.views : null);

export const SEGMENTS = {
  'not-seen': {
    label: 'Hardly seen',
    help: 'Fewer than 100 impressions in 30 days: check the title, category and item specifics.',
  },
  'low-ctr': {
    label: 'Seen, rarely clicked',
    help: 'At least 500 search impressions but under half the store’s click-through: check the main photo, title and price.',
  },
  'no-sales': {
    label: 'Viewed, not bought',
    help: 'At least 30 views and no sales: check the price, shipping cost and description.',
  },
  falling: {
    label: 'Views halved',
    help: 'Views fell by half or more from the previous 30 days (which had at least 30).',
  },
  top: { label: 'Best sellers', help: 'The 50 listings that sold the most in 30 days.' },
} as const;
export type Segment = keyof typeof SEGMENTS;
export const segmentNames = Object.keys(SEGMENTS) as Segment[];

export interface PerformanceRow extends Traffic {
  itemId: string;
  sku: string | null;
  title: string;
  price: number | null;
  quantity: number | null;
  previous: Traffic | null;
  ctr: number | null;
  conversion: number | null;
  /** Views change from the previous 30 days, as a percentage. */
  viewsChange: number | null;
  segments: Segment[];
}

const sum = (rows: Traffic[]): Traffic =>
  rows.reduce(
    (a, r) => ({
      impressions: a.impressions + r.impressions,
      searchImpressions: a.searchImpressions + r.searchImpressions,
      views: a.views + r.views,
      searchViews: a.searchViews + r.searchViews,
      sold: a.sold + r.sold,
    }),
    { impressions: 0, searchImpressions: 0, views: 0, searchViews: 0, sold: 0 },
  );

/** Sort listings into segments. Exported for tests. */
export function segmentRows(
  rows: Omit<PerformanceRow, 'segments' | 'ctr' | 'conversion' | 'viewsChange'>[],
) {
  const storeCtr = ctr(sum(rows));
  const top = new Set(
    rows
      .filter((r) => r.sold > 0)
      .sort((a, b) => b.sold - a.sold || b.views - a.views)
      .slice(0, 50)
      .map((r) => r.itemId),
  );
  return rows.map((r): PerformanceRow => {
    const c = ctr(r);
    const segments: Segment[] = [];
    if (r.impressions < 100) segments.push('not-seen');
    if (r.searchImpressions >= 500 && c !== null && storeCtr !== null && c < storeCtr / 2)
      segments.push('low-ctr');
    if (r.views >= 30 && r.sold === 0) segments.push('no-sales');
    if (r.previous && r.previous.views >= 30 && r.views <= r.previous.views / 2)
      segments.push('falling');
    if (top.has(r.itemId)) segments.push('top');
    return {
      ...r,
      ctr: c,
      conversion: conversion(r),
      viewsChange:
        r.previous && r.previous.views
          ? (100 * (r.views - r.previous.views)) / r.previous.views
          : null,
      segments,
    };
  });
}

export interface Performance {
  rows: PerformanceRow[];
  totals: Traffic;
  previousTotals: Traffic;
  from: string | null;
  to: string | null;
  fetchedAt: Date | null;
}

/** Every live listing's traffic, with store totals. */
export async function listingPerformance(db: Db): Promise<Performance> {
  const traffic = await db.select().from(listingTraffic);
  const listings = await db
    .select({
      itemId: ebayListing.itemId,
      sku: ebayListing.sku,
      title: ebayListing.title,
      price: ebayListing.price,
      quantity: ebayListing.quantityAvailable,
    })
    .from(ebayListing)
    .where(eq(ebayListing.active, true));
  const cur = new Map(traffic.filter((t) => t.period === 'current').map((t) => [t.itemId, t]));
  const prev = new Map(traffic.filter((t) => t.period === 'previous').map((t) => [t.itemId, t]));
  const pick = (t: Traffic): Traffic => ({
    impressions: t.impressions,
    searchImpressions: t.searchImpressions,
    views: t.views,
    searchViews: t.searchViews,
    sold: t.sold,
  });
  const base = listings
    .filter((l) => cur.has(l.itemId))
    .map((l) => ({
      itemId: l.itemId,
      sku: l.sku,
      title: l.title,
      price: l.price === null ? null : Number(l.price),
      quantity: l.quantity,
      ...pick(cur.get(l.itemId)!),
      previous: prev.has(l.itemId) ? pick(prev.get(l.itemId)!) : null,
    }));
  const any = traffic.find((t) => t.period === 'current');
  return {
    rows: segmentRows(base),
    totals: sum(base),
    previousTotals: sum(base.map((b) => b.previous).filter((p): p is Traffic => !!p)),
    from: any?.startDate ?? null,
    to: any?.endDate ?? null,
    fetchedAt: any?.fetchedAt ?? null,
  };
}
