import { describe, expect, it } from 'vitest';
import { cheapestOther, gapPercent, isUndercut } from './competitors';

const m = (itemId: string, price: number, shipping: number | null, seller: string | null) => ({
  itemId,
  title: itemId,
  price,
  shipping,
  currency: 'USD',
  seller,
  condition: 'New',
  url: null,
});

describe('competitor prices', () => {
  it('finds the cheapest other seller by price plus shipping', () => {
    const r = cheapestOther(
      [
        m('mine', 10, 0, 'rakdistribution'),
        m('a', 9, 0, 'RAKDISTRIBUTION'),
        m('b', 11, 2, 'x'),
        m('c', 12, 0, 'y'),
        m('d', 12.5, null, 'z'),
      ],
      { itemIds: new Set(['mine']), seller: 'rakdistribution' },
    );
    expect(r.count).toBe(3);
    expect(r.lowest?.itemId).toBe('c');
  });

  it('works out the gap and what counts as undercut', () => {
    expect(gapPercent(100, 90)).toBe(10);
    expect(gapPercent(100, 110)).toBe(-10);
    expect(gapPercent(null, 90)).toBeNull();
    expect(isUndercut({ gap: 5 })).toBe(false);
    expect(isUndercut({ gap: 5.1 })).toBe(true);
  });
});
