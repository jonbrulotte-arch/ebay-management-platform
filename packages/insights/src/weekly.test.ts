import { describe, expect, it } from 'vitest';
import { easternMidnight, lastWeek, normalizeWeeklySettings, salesTotals } from './weekly';

describe('weekly report dates', () => {
  it('gives last Monday–Sunday in Eastern time', () => {
    // Monday Dec 21 2026, 7:30 AM Eastern.
    const w = lastWeek(new Date('2026-12-21T12:30:00Z'));
    expect(w).toMatchObject({ start: '2026-12-14', end: '2026-12-20', prevStart: '2026-12-07' });
    expect(w.from.toISOString()).toBe('2026-12-14T05:00:00.000Z');
    expect(w.to.toISOString()).toBe('2026-12-21T05:00:00.000Z');
    // Sunday night Eastern is still the week before.
    expect(lastWeek(new Date('2026-12-21T04:00:00Z')).start).toBe('2026-12-07');
  });

  it('handles daylight saving time', () => {
    expect(easternMidnight('2026-07-06').toISOString()).toBe('2026-07-06T04:00:00.000Z');
    expect(easternMidnight('2026-03-08').toISOString()).toBe('2026-03-08T05:00:00.000Z');
  });

  it('normalizes settings', () => {
    expect(normalizeWeeklySettings(null)).toEqual({
      enabled: true,
      recipients: [],
      day: 1,
      hour: 7,
    });
    expect(normalizeWeeklySettings({ day: 9, hour: 3, recipients: ['a@b.co', 'x'] })).toEqual({
      enabled: true,
      recipients: ['a@b.co'],
      day: 1,
      hour: 3,
    });
  });
});

describe('salesTotals', () => {
  it('totals the week and ranks best sellers', () => {
    const li = (id: string, q: number, v: string) => ({
      lineItemId: `li${id}${q}`,
      legacyItemId: id,
      sku: `S${id}`,
      title: `T${id}`,
      quantity: q,
      lineItemCost: { value: v, currency: 'USD' },
    });
    const r = salesTotals(
      [
        {
          orderId: 'a',
          creationDate: '2026-12-15T00:00:00Z',
          lineItems: [li('1', 2, '20.00'), li('2', 1, '5.50')],
        },
        { orderId: 'b', creationDate: '2026-12-16T00:00:00Z', lineItems: [li('2', 3, '16.50')] },
        {
          orderId: 'c',
          creationDate: '2026-12-16T00:00:00Z',
          cancelStatus: { cancelState: 'CANCELED' },
          lineItems: [li('1', 9, '90')],
        },
        { orderId: 'd', creationDate: '2026-12-22T00:00:00Z', lineItems: [li('1', 9, '90')] },
      ],
      new Date('2026-12-14T05:00:00Z'),
      new Date('2026-12-21T05:00:00Z'),
    );
    expect(r.totals).toEqual({ orders: 2, units: 6, revenue: 42 });
    expect(r.top.map((t) => [t.itemId, t.units])).toEqual([
      ['2', 4],
      ['1', 2],
    ]);
  });
});
