import { describe, expect, it } from 'vitest';
import { segmentRows, trafficWindows, type Traffic } from './performance';

const t = (over: Partial<Traffic> = {}): Traffic => ({
  impressions: 1000,
  searchImpressions: 800,
  views: 40,
  searchViews: 40,
  sold: 2,
  ...over,
});
const row = (itemId: string, cur: Partial<Traffic>, prev: Partial<Traffic> | null = {}) => ({
  itemId,
  sku: itemId,
  title: itemId,
  price: 10,
  quantity: 5,
  ...t(cur),
  previous: prev ? t(prev) : null,
});

describe('trafficWindows', () => {
  it('gives two 30-day windows ending yesterday', () => {
    expect(trafficWindows(new Date('2026-12-21T15:00:00Z'))).toEqual({
      current: { from: '2026-11-21', to: '2026-12-20' },
      previous: { from: '2026-10-22', to: '2026-11-20' },
    });
  });
});

describe('segmentRows', () => {
  it('sorts listings into segments', () => {
    const rows = segmentRows([
      row('ok', {}),
      row(
        'unseen',
        { impressions: 40, searchImpressions: 30, views: 1, searchViews: 1, sold: 0 },
        null,
      ),
      row(
        'noclick',
        { searchImpressions: 2000, searchViews: 10, views: 12, sold: 1 },
        { views: 12 },
      ),
      row('nosale', { views: 50, sold: 0 }),
      row('falling', { views: 20 }, { views: 60 }),
    ]);
    const seg = Object.fromEntries(rows.map((r) => [r.itemId, r.segments]));
    expect(seg).toEqual({
      ok: ['top'],
      unseen: ['not-seen'],
      noclick: ['low-ctr', 'top'],
      nosale: ['no-sales'],
      falling: ['falling', 'top'],
    });
    const ok = rows.find((r) => r.itemId === 'ok')!;
    expect(ok.ctr).toBe(5);
    expect(ok.conversion).toBe(5);
    expect(ok.viewsChange).toBe(0);
  });
});
