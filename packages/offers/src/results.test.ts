import { describe, expect, it } from 'vitest';
import { matchSales, offerPrice, saleLines } from './results';

const offer = (id: number, sentAt: string, over = {}) => ({
  id,
  listingId: 'L1',
  price: 100,
  discountPercent: 10,
  sentAt: new Date(sentAt),
  ...over,
});
const sale = (id: string, soldAt: string, unitPrice: number, listingId = 'L1') => ({
  lineItemId: id,
  orderId: `o${id}`,
  listingId,
  quantity: 1,
  unitPrice,
  soldAt: new Date(soldAt),
});

describe('offer matching', () => {
  it('works out the offer price', () => {
    expect(offerPrice({ price: 24.99, discountPercent: 15 })).toBe(21.24);
    expect(offerPrice({ price: null, discountPercent: 15 })).toBeNull();
  });

  it('matches a sale to the latest offer in the 72-hour window', () => {
    const m = matchSales(
      [offer(1, '2026-12-01T10:00:00Z'), offer(2, '2026-12-03T10:00:00Z')],
      [
        sale('a', '2026-12-04T09:00:00Z', 90),
        sale('b', '2026-12-04T12:00:00Z', 100),
        sale('c', '2026-12-08T12:00:00Z', 90),
        sale('d', '2026-12-02T12:00:00Z', 90, 'L2'),
        sale('e', '2026-11-30T12:00:00Z', 90),
      ],
    );
    expect(m.map((x) => [x.lineItemId, x.offerSentId, x.match])).toEqual([
      ['a', 2, 'offer'],
      ['b', 2, 'other'],
    ]);
  });

  it('reads sale lines and skips cancelled orders', () => {
    const lines = saleLines([
      {
        orderId: 'o1',
        creationDate: '2026-12-04T09:00:00Z',
        lineItems: [
          {
            lineItemId: 'li1',
            legacyItemId: 'L1',
            quantity: 2,
            lineItemCost: { value: '180.00', currency: 'USD' },
          },
        ],
      },
      {
        orderId: 'o2',
        creationDate: '2026-12-04T09:00:00Z',
        cancelStatus: { cancelState: 'CANCELED' },
        lineItems: [
          {
            lineItemId: 'li2',
            legacyItemId: 'L1',
            quantity: 1,
            lineItemCost: { value: '90', currency: 'USD' },
          },
        ],
      },
    ]);
    expect(lines).toEqual([
      {
        lineItemId: 'li1',
        orderId: 'o1',
        listingId: 'L1',
        quantity: 2,
        unitPrice: 90,
        soldAt: new Date('2026-12-04T09:00:00Z'),
      },
    ]);
  });
});
