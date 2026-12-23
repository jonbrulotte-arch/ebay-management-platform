/** Offer results against a database (TEST_DATABASE_URL). */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, offerSent, type Db } from '@emp/db';
import { freshTestDatabase } from '@emp/db/testing';
import { offerResultsByDiscount, recentOfferSales, refreshOfferResults } from './results';

const base = process.env.TEST_DATABASE_URL;

describe.skipIf(!base)('offer results (integration)', () => {
  let db: Db;
  let close: () => Promise<void>;
  beforeAll(async () => {
    const c = createDb(await freshTestDatabase(base!, 'offer_results'), { max: 2 });
    db = c.db;
    close = () => c.sql.end();
  });
  afterAll(async () => close?.());

  it('matches orders to offers and totals them by discount', async () => {
    const now = new Date('2026-12-21T12:00:00Z');
    const base = { message: 'm', status: 'sent', title: 'Wrench', sku: 'W1' };
    await db.insert(offerSent).values([
      {
        ...base,
        listingId: 'L1',
        price: '100.00',
        discountPercent: '10',
        buyers: 3,
        sentAt: new Date('2026-12-15T10:00:00Z'),
      },
      {
        ...base,
        listingId: 'L2',
        price: '50.00',
        discountPercent: '15',
        buyers: 2,
        sentAt: new Date('2026-12-15T10:00:00Z'),
      },
      {
        ...base,
        listingId: 'L3',
        price: '50.00',
        discountPercent: '15',
        buyers: 1,
        sentAt: new Date('2026-12-15T10:00:00Z'),
        status: 'failed',
      },
    ]);
    const line = (id: string, listing: string, cost: string, qty = 1) => ({
      lineItemId: id,
      legacyItemId: listing,
      quantity: qty,
      lineItemCost: { value: cost, currency: 'USD' },
    });
    const deps = {
      db,
      now: () => now,
      fulfillment: {
        searchOrders: async () => [
          {
            orderId: 'o1',
            creationDate: '2026-12-16T10:00:00Z',
            lineItems: [line('a', 'L1', '180.00', 2)],
          },
          {
            orderId: 'o2',
            creationDate: '2026-12-16T11:00:00Z',
            lineItems: [line('b', 'L2', '50.00')],
          },
          {
            orderId: 'o3',
            creationDate: '2026-12-20T11:00:00Z',
            lineItems: [line('c', 'L1', '90.00')],
          },
        ],
      },
    };
    expect(await refreshOfferResults(deps)).toEqual({ orders: 3, matched: 2, offerSales: 1 });
    // Idempotent.
    await refreshOfferResults(deps);
    expect(await offerResultsByDiscount(db, 90, now)).toEqual([
      {
        discountPercent: 10,
        offers: 1,
        buyers: 3,
        offerSales: 1,
        units: 2,
        revenue: 180,
        otherSales: 0,
      },
      {
        discountPercent: 15,
        offers: 1,
        buyers: 2,
        offerSales: 0,
        units: 0,
        revenue: 0,
        otherSales: 1,
      },
    ]);
    expect((await recentOfferSales(db)).map((r) => r.sale.lineItemId)).toEqual(['b', 'a']);
  });
});
