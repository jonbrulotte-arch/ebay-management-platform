/** Send Offers: eligible list, sending with history, cooldown and the schedule (TEST_DATABASE_URL). */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { auditEvent, createDb, ebayListing, offerSent, type Db } from '@emp/db';
import { freshTestDatabase } from '@emp/db/testing';
import { EbayApiError, type OfferRequest } from '@emp/ebay';
import {
  eligibleListings,
  getOfferSettings,
  getOfferState,
  refreshEligible,
  runAutoOffers,
  saveOfferSettings,
  sendOffers,
  type OfferDeps,
} from './offers';

const base = process.env.TEST_DATABASE_URL;

describe.skipIf(!base)('send offers (integration)', () => {
  let db: Db;
  let close: () => Promise<void>;
  let now = new Date('2026-12-21T15:05:00Z'); // 10:05 in New York
  let eligible = ['111', '222', '333'];
  const sent: OfferRequest[] = [];
  let down = false;
  const deps = (): OfferDeps => ({
    db,
    now: () => now,
    negotiation: {
      eligibleListingIds: async () => {
        if (down) throw new Error('eBay is down');
        return eligible;
      },
      sendOffer: async (req) => {
        sent.push(req);
        if (req.listingId === '444') throw new EbayApiError('x', 401, 'expired');
        if (req.listingId === '333')
          throw new EbayApiError(
            'x',
            409,
            JSON.stringify({ errors: [{ errorId: 150018, message: 'A best offer exists.' }] }),
          );
        return [
          { offerId: `O-${req.listingId}-1`, offerStatus: 'PENDING', buyer: 'a***' },
          { offerId: `O-${req.listingId}-2`, offerStatus: 'PENDING', buyer: 'b***' },
        ];
      },
    },
  });

  beforeAll(async () => {
    const c = createDb(await freshTestDatabase(base!, 'offers'), { max: 2 });
    db = c.db;
    close = () => c.sql.end();
    await db.insert(ebayListing).values([
      { itemId: '111', sku: 'B-2', title: 'Two', price: '40.00', currency: 'USD' },
      { itemId: '222', sku: 'B-10', title: 'Ten', price: '15.00', currency: 'USD' },
      { itemId: '333', sku: 'A-1', title: 'One', price: '90.00', currency: 'USD' },
    ]);
  });
  afterAll(async () => close?.());

  it('keeps the eligible list from eBay, by SKU', async () => {
    expect(await refreshEligible(deps())).toBe(3);
    const list = await eligibleListings(db, await getOfferSettings(db), now);
    expect(list.map((l) => l.sku)).toEqual(['A-1', 'B-2', 'B-10']);
    expect(list[1]).toMatchObject({ listingId: '111', price: 40, blocked: null });
    expect((await getOfferState(db)).lastRefreshAt).toBe(now.toISOString());
  });

  it('sends offers, records each result and keeps going after a refusal', async () => {
    const r = await sendOffers(
      deps(),
      ['333', '111'],
      { discountPercent: 15, message: 'Thanks for watching' },
      { userId: 7, auto: false },
    );
    expect(r).toMatchObject({ sent: 1, failed: 1, buyers: 2 });
    expect(r.errors[0]).toContain('A-1: [150018] A best offer exists.');
    const rows = await db.select().from(offerSent);
    expect(rows.find((x) => x.listingId === '111')).toMatchObject({
      status: 'sent',
      buyers: 2,
      sku: 'B-2',
      discountPercent: '15.00',
      userId: 7,
    });
    expect(rows.find((x) => x.listingId === '333')).toMatchObject({ status: 'failed' });
    expect((await db.select().from(auditEvent)).map((a) => a.action)).toContain('offers.send');
    await expect(
      sendOffers(deps(), ['111'], { discountPercent: 3, message: 'x' }, { userId: 7, auto: false }),
    ).rejects.toThrow(/between 5% and 90%/);
  });

  it('holds back a listing that just got an offer', async () => {
    const list = await eligibleListings(db, await getOfferSettings(db), now);
    expect(list.find((l) => l.listingId === '111')!.blocked).toMatch(/Offer sent/);
    expect(list.find((l) => l.listingId === '333')!.blocked).toBeNull(); // failed ones don't count
  });

  it('stops when a problem would fail every listing', async () => {
    const r = await sendOffers(
      deps(),
      ['444', '222'],
      { discountPercent: 15, message: 'Thanks for watching' },
      { userId: 7, auto: false },
    );
    expect(r).toMatchObject({ sent: 0, failed: 1, notSent: 1 });
    expect((await db.select().from(offerSent)).map((x) => x.listingId)).not.toContain('222');
  });

  it('sends on the schedule once a day, at the set hour, when turned on', async () => {
    sent.length = 0;
    expect(await runAutoOffers(deps())).toEqual({ ran: false, reason: 'automatic sending is off' });
    await saveOfferSettings(db, { autoSend: true, autoHour: 11, minPrice: 20 });
    expect(await runAutoOffers(deps())).toEqual({ ran: false, reason: 'not the set hour' });
    await saveOfferSettings(db, { autoHour: 10 });
    down = true;
    await expect(runAutoOffers(deps())).rejects.toThrow('eBay is down');
    expect((await getOfferState(db)).lastAutoDate).toBeNull(); // free to try again
    down = false;
    const r = await runAutoOffers(deps());
    // 111 is in its cooldown, 222 is under the $20 minimum: only 333 is tried.
    expect(r).toMatchObject({ ran: true, eligible: 3, chosen: 1, failed: 1 });
    expect(sent.map((s) => s.listingId)).toEqual(['333']);
    expect(await runAutoOffers(deps())).toEqual({ ran: false, reason: 'already ran today' });
    const auto = await db.select().from(offerSent);
    expect(auto.filter((x) => x.auto)).toHaveLength(1);
    now = new Date('2026-12-22T15:05:00Z');
    eligible = [];
    expect(await runAutoOffers(deps())).toMatchObject({ ran: true, eligible: 0, chosen: 0 });
  });
});
