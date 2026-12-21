import { describe, expect, it } from 'vitest';
import {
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
        header: { metrics: [{ key: 'LISTING_VIEWS_TOTAL' }, { key: 'CLICK_THROUGH_RATE' }] },
        records: [
          {
            dimensionValues: [{ value: '1234' }],
            metricValues: [{ value: 40 }, { value: 0.02, applicable: false }],
          },
          { dimensionValues: [], metricValues: [] },
        ],
        startDate: '2026-11-01',
      },
      ['CLICK_THROUGH_RATE', 'LISTING_VIEWS_TOTAL'],
    );
    expect(r.rows).toEqual([
      { listingId: '1234', metrics: { LISTING_VIEWS_TOTAL: 40, CLICK_THROUGH_RATE: null } },
    ]);
  });
});
