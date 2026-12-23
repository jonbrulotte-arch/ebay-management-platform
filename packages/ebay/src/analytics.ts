/**
 * Sell Analytics API: seller standards (account standing), customer service metrics and the
 * listing traffic report. Scope sell.analytics.readonly.
 */
import type { EbayRestClient } from './rest';

/** A number from eBay's metric values, which come as numbers, strings or { value: … }. */
export function metricNumber(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string') {
    const n = Number(v);
    return v.trim() !== '' && Number.isFinite(n) ? n : null;
  }
  if (typeof v === 'object' && 'value' in (v as object))
    return metricNumber((v as { value: unknown }).value);
  return null;
}

export interface StandardsMetric {
  key: string;
  name: string | null;
  value: number | null;
  /** e.g. GOOD, WARNING, BELOW_STANDARD, as eBay reports it. */
  level: string | null;
  /** eBay's limit for this metric, when it gives one. */
  threshold: number | null;
  numerator: number | null;
  denominator: number | null;
  lookbackStart: string | null;
  lookbackEnd: string | null;
}

export interface StandardsProfile {
  program: string;
  cycle: 'CURRENT' | 'PROJECTED' | string;
  evaluationDate: string | null;
  evaluationMonth: string | null;
  /** TOP_RATED, ABOVE_STANDARD or BELOW_STANDARD. */
  standardsLevel: string | null;
  defaultProgram: boolean;
  metrics: StandardsMetric[];
}

type RawMetric = Record<string, unknown>;

function parseStandardsMetric(m: RawMetric): StandardsMetric {
  const value = m.value as unknown;
  const obj = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  const str = (x: unknown) => (typeof x === 'string' ? x : null);
  return {
    key: String(m.metricKey ?? m.key ?? ''),
    name: str(m.name),
    value: metricNumber(value),
    level: str(m.level),
    threshold: metricNumber(m.thresholdUpperBound ?? m.thresholdLowerBound ?? m.threshold),
    numerator: metricNumber(obj.numerator ?? m.numerator),
    denominator: metricNumber(obj.denominator ?? m.denominator),
    lookbackStart: str(m.lookbackStartDate),
    lookbackEnd: str(m.lookbackEndDate),
  };
}

/** Exported for tests. */
export function parseStandardsProfiles(body: unknown): StandardsProfile[] {
  const list = ((body as { standardsProfiles?: unknown[] } | null)?.standardsProfiles ??
    []) as Record<string, unknown>[];
  return list.map((p) => {
    const cycle = (p.cycle ?? {}) as Record<string, unknown>;
    return {
      program: String(p.program ?? ''),
      cycle: String(cycle.cycleType ?? ''),
      evaluationDate: typeof cycle.evaluationDate === 'string' ? cycle.evaluationDate : null,
      evaluationMonth: typeof cycle.evaluationMonth === 'string' ? cycle.evaluationMonth : null,
      standardsLevel: typeof p.standardsLevel === 'string' ? p.standardsLevel : null,
      defaultProgram: p.defaultProgram === true,
      metrics: ((p.metrics ?? []) as RawMetric[]).map(parseStandardsMetric),
    };
  });
}

export type ServiceMetricType = 'ITEM_NOT_AS_DESCRIBED' | 'ITEM_NOT_RECEIVED';

export interface ServiceMetricRow {
  /** What the row is grouped by, e.g. a listing category or shipping region. */
  dimensionKey: string | null;
  dimension: string;
  /** The seller's rate, as eBay reports it. */
  rate: number | null;
  /** Peer average for the same dimension. */
  peerAverage: number | null;
  /** LOW, MEDIUM, HIGH or VERY_HIGH (lower is better). */
  rating: string | null;
  count: number | null;
  transactions: number | null;
}

export interface ServiceMetric {
  type: ServiceMetricType;
  evaluationType: string;
  evaluationDate: string | null;
  startDate: string | null;
  endDate: string | null;
  rows: ServiceMetricRow[];
}

/** Exported for tests. */
export function parseServiceMetric(type: ServiceMetricType, body: unknown): ServiceMetric {
  const b = (body ?? {}) as Record<string, unknown>;
  const cycle = (b.evaluationCycle ?? {}) as Record<string, unknown>;
  const s = (x: unknown) => (typeof x === 'string' ? x : null);
  const rows = ((b.dimensionMetrics ?? []) as Record<string, unknown>[]).map((dm) => {
    const d = (dm.dimension ?? {}) as Record<string, unknown>;
    const metrics = (dm.metrics ?? []) as Record<string, unknown>[];
    const by = (k: string) => metrics.find((m) => m.metricKey === k);
    const rate = by('RATE');
    const bench = (rate?.benchmark ?? {}) as Record<string, unknown>;
    return {
      dimensionKey: s(d.dimensionKey),
      dimension: String(d.value ?? d.name ?? ''),
      rate: metricNumber(rate?.value),
      peerAverage: metricNumber((bench.metadata as Record<string, unknown> | undefined)?.average),
      rating: s(bench.rating),
      count: metricNumber(by('COUNT')?.value),
      transactions: metricNumber(by('TRANSACTION_COUNT')?.value),
    };
  });
  return {
    type,
    evaluationType: String(cycle.evaluationType ?? ''),
    evaluationDate: s(cycle.evaluationDate),
    startDate: s(cycle.startDate),
    endDate: s(cycle.endDate),
    rows,
  };
}

/**
 * Counts only: eBay's own rate metrics don't say whether they are fractions or percentages, so
 * click-through (search views / search impressions) and conversion (sales / views) are worked out
 * from these.
 */
export const TRAFFIC_METRICS = [
  'LISTING_IMPRESSION_TOTAL',
  'LISTING_IMPRESSION_SEARCH_RESULTS_PAGE',
  'LISTING_VIEWS_TOTAL',
  'LISTING_VIEWS_SOURCE_SEARCH_RESULTS_PAGE',
  'TRANSACTION',
] as const;
export type TrafficMetric = (typeof TRAFFIC_METRICS)[number];

export interface ListingTraffic {
  listingId: string;
  metrics: Partial<Record<TrafficMetric, number | null>>;
}

export interface TrafficReport {
  startDate: string | null;
  endDate: string | null;
  lastUpdatedDate: string | null;
  rows: ListingTraffic[];
}

/** Exported for tests. Reads a dimension=LISTING report. */
export function parseTrafficReport(
  body: unknown,
  metrics: readonly TrafficMetric[],
): TrafficReport {
  const b = (body ?? {}) as Record<string, unknown>;
  const header = (b.header ?? {}) as { metrics?: { key?: string }[] };
  // Metric values come in the order of the header (or, failing that, of the request).
  const order = header.metrics?.length
    ? header.metrics.map((m) => String(m.key ?? '').toUpperCase())
    : [...metrics];
  const rows = ((b.records ?? []) as Record<string, unknown>[]).map((r) => {
    const dims = (r.dimensionValues ?? []) as { value?: unknown }[];
    const vals = (r.metricValues ?? []) as { value?: unknown; applicable?: boolean }[];
    const out: Partial<Record<TrafficMetric, number | null>> = {};
    order.forEach((key, i) => {
      if ((metrics as readonly string[]).includes(key)) {
        const v = vals[i];
        out[key as TrafficMetric] = v && v.applicable !== false ? metricNumber(v.value) : null;
      }
    });
    return { listingId: String(dims[0]?.value ?? ''), metrics: out };
  });
  const s = (x: unknown) => (typeof x === 'string' ? x : null);
  return {
    startDate: s(b.startDate),
    endDate: s(b.endDate),
    lastUpdatedDate: s(b.lastUpdatedDate),
    rows: rows.filter((r) => r.listingId),
  };
}

/** YYYYMMDD for the traffic report's date_range (Pacific dates). */
const ymd = (d: string) => d.replace(/-/g, '');

export class AnalyticsClient {
  constructor(private readonly rest: EbayRestClient) {}

  async standardsProfiles(): Promise<StandardsProfile[]> {
    return parseStandardsProfiles(
      await this.rest.getOptional('api', '/sell/analytics/v1/seller_standards_profile'),
    );
  }

  async serviceMetric(
    type: ServiceMetricType,
    evaluationType: 'CURRENT' | 'PROJECTED' = 'CURRENT',
    marketplaceId = 'EBAY_US',
  ): Promise<ServiceMetric> {
    const body = await this.rest.getOptional(
      'api',
      `/sell/analytics/v1/customer_service_metric/${type}/${evaluationType}`,
      { evaluation_marketplace_id: marketplaceId },
    );
    return parseServiceMetric(type, body);
  }

  /** Store-wide totals for a date range (YYYY-MM-DD, at most 90 days), summed over the days. */
  async storeTraffic(
    from: string,
    to: string,
    metrics: readonly TrafficMetric[] = TRAFFIC_METRICS,
    marketplaceId = 'EBAY_US',
  ): Promise<Partial<Record<TrafficMetric, number>>> {
    const body = await this.rest.getOptional('api', '/sell/analytics/v1/traffic_report', {
      dimension: 'DAY',
      metric: metrics.join(','),
      filter: `marketplace_ids:{${marketplaceId}},date_range:[${ymd(from)}..${ymd(to)}]`,
    });
    const out: Partial<Record<TrafficMetric, number>> = {};
    for (const row of parseTrafficReport(body, metrics).rows)
      for (const [k, v] of Object.entries(row.metrics))
        out[k as TrafficMetric] = (out[k as TrafficMetric] ?? 0) + (v ?? 0);
    return out;
  }

  /**
   * Traffic per listing for a date range (YYYY-MM-DD, at most 90 days), for up to 200 listings.
   */
  async listingTraffic(
    listingIds: string[],
    from: string,
    to: string,
    metrics: readonly TrafficMetric[] = TRAFFIC_METRICS,
    marketplaceId = 'EBAY_US',
  ): Promise<TrafficReport> {
    if (listingIds.length > 200) throw new Error('At most 200 listings per traffic report.');
    const filter = [
      `marketplace_ids:{${marketplaceId}}`,
      `date_range:[${ymd(from)}..${ymd(to)}]`,
      ...(listingIds.length ? [`listing_ids:{${listingIds.join('|')}}`] : []),
    ].join(',');
    const body = await this.rest.getOptional('api', '/sell/analytics/v1/traffic_report', {
      dimension: 'LISTING',
      metric: metrics.join(','),
      filter,
    });
    return parseTrafficReport(body, metrics);
  }
}
