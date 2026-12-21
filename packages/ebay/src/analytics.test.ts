import { describe, expect, it } from 'vitest';
import { vi } from 'vitest';
import { EbayRestClient } from './rest';
import {
  AnalyticsClient,
  metricNumber,
  parseServiceMetric,
  parseStandardsProfiles,
  parseTrafficReport,
} from './analytics';

describe('metricNumber', () => {
  it('reads numbers, numeric strings and { value }', () => {
    expect(metricNumber(1.5)).toBe(1.5);
    expect(metricNumber('0.25')).toBe(0.25);
    expect(metricNumber({ value: '3' })).toBe(3);
    expect(metricNumber('')).toBeNull();
    expect(metricNumber('n/a')).toBeNull();
    expect(metricNumber(undefined)).toBeNull();
  });
});

describe('parseStandardsProfiles', () => {
  it('reads level, cycle and metrics leniently', () => {
    const [p] = parseStandardsProfiles({
      standardsProfiles: [
        {
          program: 'PROGRAM_US',
          defaultProgram: true,
          standardsLevel: 'TOP_RATED',
          cycle: { cycleType: 'CURRENT', evaluationDate: '2026-12-20T00:00:00.000Z' },
          metrics: [
            {
              metricKey: 'DEFECTIVE_TRANSACTION_RATE',
              name: 'Transaction defect rate',
              level: 'TOP_RATED',
              value: { value: '0.12', numerator: 1, denominator: 830 },
              thresholdUpperBound: { value: '0.5' },
              lookbackStartDate: '2026-09-01',
            },
          ],
        },
      ],
    });
    expect(p).toMatchObject({
      program: 'PROGRAM_US',
      cycle: 'CURRENT',
      standardsLevel: 'TOP_RATED',
    });
    expect(p!.metrics[0]).toMatchObject({
      key: 'DEFECTIVE_TRANSACTION_RATE',
      value: 0.12,
      numerator: 1,
      denominator: 830,
      threshold: 0.5,
    });
    expect(parseStandardsProfiles(null)).toEqual([]);
  });
});

describe('parseServiceMetric', () => {
  it('reads rate, peer average and rating per dimension', () => {
    const m = parseServiceMetric('ITEM_NOT_AS_DESCRIBED', {
      evaluationCycle: {
        evaluationType: 'CURRENT',
        startDate: '2026-09-01',
        endDate: '2026-12-01',
      },
      dimensionMetrics: [
        {
          dimension: { dimensionKey: 'LISTING_CATEGORY', name: 'Tools', value: 'Hand Tools' },
          metrics: [
            {
              metricKey: 'RATE',
              value: '0.8',
              benchmark: { rating: 'HIGH', metadata: { average: '0.3' } },
            },
            { metricKey: 'COUNT', value: 4 },
            { metricKey: 'TRANSACTION_COUNT', value: 500 },
          ],
        },
      ],
    });
    expect(m.rows[0]).toEqual({
      dimensionKey: 'LISTING_CATEGORY',
      dimension: 'Hand Tools',
      rate: 0.8,
      peerAverage: 0.3,
      rating: 'HIGH',
      count: 4,
      transactions: 500,
    });
    expect(m.startDate).toBe('2026-09-01');
  });
});

describe('parseTrafficReport', () => {
  it('orders values by the header and blanks values that do not apply', () => {
    const r = parseTrafficReport(
      {
        header: { metrics: [{ key: 'LISTING_VIEWS_TOTAL' }, { key: 'TRANSACTION' }] },
        records: [
          {
            dimensionValues: [{ value: '1234' }],
            metricValues: [{ value: 40 }, { value: 0.02, applicable: false }],
          },
          { dimensionValues: [], metricValues: [] },
        ],
        startDate: '2026-11-01',
      },
      ['TRANSACTION', 'LISTING_VIEWS_TOTAL'],
    );
    expect(r.rows).toEqual([
      { listingId: '1234', metrics: { LISTING_VIEWS_TOTAL: 40, TRANSACTION: null } },
    ]);
  });
});

describe('AnalyticsClient.storeTraffic', () => {
  it('sums the days of a DAY report', async () => {
    const f = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          header: { metrics: [{ key: 'LISTING_VIEWS_TOTAL' }, { key: 'TRANSACTION' }] },
          records: [
            {
              dimensionValues: [{ value: '20261214' }],
              metricValues: [{ value: 10 }, { value: 1 }],
            },
            {
              dimensionValues: [{ value: '20261215' }],
              metricValues: [{ value: 5 }, { value: 2 }],
            },
          ],
        }),
      ),
    );
    const a = new AnalyticsClient(
      new EbayRestClient({ env: 'production', getAccessToken: async () => 't', fetch: f }),
    );
    expect(
      await a.storeTraffic('2026-12-14', '2026-12-20', ['LISTING_VIEWS_TOTAL', 'TRANSACTION']),
    ).toEqual({
      LISTING_VIEWS_TOTAL: 15,
      TRANSACTION: 3,
    });
    const url = new URL(String(f.mock.calls[0]![0]));
    expect(url.searchParams.get('dimension')).toBe('DAY');
    expect(url.searchParams.get('filter')).toBe(
      'marketplace_ids:{EBAY_US},date_range:[20261214..20261220]',
    );
  });
});
