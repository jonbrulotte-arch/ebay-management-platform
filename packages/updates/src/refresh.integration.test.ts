/** Listing Refresh against a database (TEST_DATABASE_URL). */
import { eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  alert,
  appRole,
  appUser,
  createDb,
  discontinuedListing,
  ebayListing,
  listingCheck,
  listingDetail,
  listingRefresh,
  refreshCandidate,
  salsifyProduct,
  type Db,
} from '@emp/db';
import { freshTestDatabase } from '@emp/db/testing';
import { SITE_ID_MOTORS, TradingApiError, type FulfillmentOrder } from '@emp/ebay';
import {
  getRefreshSettings,
  lastRefreshScan,
  MOTORS_REASON,
  resolveNotRelisted,
  requestRefresh,
  normalizeRefreshSettings,
  refreshCounts,
  runRefresh,
  saveRefreshSettings,
  type RefreshDeps,
} from './refresh';

const base = process.env.TEST_DATABASE_URL;
const DAY = 86_400_000;

describe('listing refresh settings', () => {
  it('defaults to off, 100 a day, 60 days; allows no limit; caps the window at 90 days', () => {
    expect(normalizeRefreshSettings(null)).toEqual({
      enabled: false,
      dailyLimit: 100,
      noSaleDays: 60,
      includeMotors: false,
    });
    expect(normalizeRefreshSettings({ enabled: true, dailyLimit: null, noSaleDays: 400 })).toEqual({
      enabled: true,
      dailyLimit: null,
      noSaleDays: 90,
      includeMotors: false,
    });
    expect(normalizeRefreshSettings({ dailyLimit: 0, noSaleDays: -1 })).toMatchObject({
      dailyLimit: 100,
      noSaleDays: 60,
    });
  });
});

describe.skipIf(!base)('listing refresh (integration)', () => {
  let db: Db;
  let close: () => Promise<void>;
  let userId: number;
  beforeAll(async () => {
    const c = createDb(await freshTestDatabase(base!, 'refresh'), { max: 2 });
    db = c.db;
    close = () => c.sql.end();
    const [role] = await db.insert(appRole).values({ name: 'Manager' }).returning();
    const [u] = await db
      .insert(appUser)
      .values({ email: 'u@example.com', name: 'U', passwordHash: 'x', roleId: role!.id })
      .returning();
    userId = u!.id;
  });
  afterAll(async () => close?.());

  it('ends and relists unsold listings, retries failed relists and writes to Salsify', async () => {
    const now = new Date('2026-12-22T09:00:00Z');
    const ago = (d: number) => new Date(now.getTime() - d * DAY);
    const listing = (itemId: string, days: number, over: Record<string, unknown> = {}) => ({
      itemId,
      sku: `SKU-${itemId}`,
      title: `Listing ${itemId}`,
      price: '10.00',
      quantityAvailable: 5,
      startedAt: ago(days),
      ...over,
    });
    await db.insert(ebayListing).values([
      listing('L1', 100), // due, oldest
      listing('L2', 90), // sold 10 days ago
      listing('L3', 30), // too new
      listing('L4', 80), // discontinued
      listing('L5', 80, { quantityAvailable: 0 }), // out of stock
      listing('L6', 70), // missing required item specifics
      listing('L7', 75), // eBay refuses the relist the first time
      listing('L8', 65), // eBay refuses to end it the first time
      listing('L9', 64), // due, over the daily limit
      listing('LX', 200, { active: false }), // ended already
      listing('L0', 0, { startedAt: null }), // start date not read yet
    ]);
    await db.insert(discontinuedListing).values({ itemId: 'L4', title: 'x', status: 'ready' });
    await db
      .insert(listingCheck)
      .values({ itemId: 'L6', check: 'required-specifics', severity: 'warning', detail: 'Brand' });
    const salsify = new Map<string, Record<string, unknown>>([
      ['P1', { 'salsify:id': 'P1', 'Part Number': 'X1', 'eBay ID': 'L1' }],
      ['P7', { 'salsify:id': 'P7', 'Part Number': 'SKU-L7' }],
      ['P9', { 'salsify:id': 'P9', 'Part Number': 'other', 'eBay ID': 'L9' }],
    ]);
    await db
      .insert(salsifyProduct)
      .values([...salsify].map(([salsifyId, raw]) => ({ salsifyId, raw })));

    const orders: FulfillmentOrder[] = [
      {
        orderId: 'o1',
        creationDate: ago(10).toISOString(),
        lineItems: [{ lineItemId: 'a', legacyItemId: 'L2' }],
      },
    ];
    const ended: string[] = [];
    const relisted: string[] = [];
    let refuseRelist = new Set(['L7']);
    let refuseEnd = new Set(['L8']);
    let next = 1;
    const deps: RefreshDeps = {
      db,
      now: () => now,
      fulfillment: { searchOrders: async () => orders },
      trading: {
        endItems: async (items) =>
          items.map((i) => {
            if (refuseEnd.has(i.itemId))
              return { itemId: i.itemId, ended: false, endTime: null, error: 'Item has a bid.' };
            ended.push(i.itemId);
            return { itemId: i.itemId, ended: true, endTime: now.toISOString(), error: null };
          }),
        getActiveListings: async () =>
          [
            { itemId: 'L0', startTime: ago(2).toISOString() },
            { itemId: 'LZ', startTime: ago(500).toISOString() },
          ] as never,
        getItemSite: async () => ({ site: 'US', categoryId: '1' }),
        relistFixedPriceItem: async (itemId) => {
          if (refuseRelist.has(itemId))
            throw new TradingApiError('Category is no longer valid.', 'RelistFixedPriceItem', []);
          relisted.push(itemId);
          return { itemId: `N${next++}`, fees: {}, warnings: [] };
        },
      },
      salsify: {
        getProduct: async (id) => salsify.get(id)!,
        updateProduct: async (id, props) => {
          salsify.set(id, { ...salsify.get(id), ...props });
        },
      },
    };

    // Off: the run only scans.
    const off = await runRefresh(deps);
    expect(off).toMatchObject({ ended: 0, note: 'Listing Refresh is off: nothing was ended.' });
    expect(off.scanned).toMatchObject({
      live: 10,
      noStartDate: 0,
      fetchedStartDates: 1,
      tooNew: 2,
      sold: 1,
      due: 4,
      skipped: 3,
    });
    expect(await lastRefreshScan(db)).toMatchObject({ due: 4, noSaleDays: 60, orders: 1 });
    const cands = await db.select().from(refreshCandidate);
    expect(Object.fromEntries(cands.map((c) => [c.itemId, c.reason ?? c.status]))).toMatchObject({
      L1: 'due',
      L4: expect.stringContaining('Discontinued'),
      L5: expect.stringContaining('Out of stock'),
      L6: expect.stringContaining('required item specifics'),
      L7: 'due',
      L8: 'due',
      L9: 'due',
    });
    expect(ended).toEqual([]);

    // Off, but two listings picked to refresh now: only those, and a skipped one can't be picked.
    await expect(requestRefresh(db, ['L5'], userId)).rejects.toThrow('no longer due');
    expect(await requestRefresh(db, ['L9', 'L8', 'L5'], userId)).toBe(2);
    refuseEnd = new Set();
    const picked = await runRefresh(deps, { userId });
    expect(picked).toMatchObject({ requested: 2, ended: 2, relisted: 2 });
    expect(picked.note).toContain('only the listings picked');
    expect(ended.sort()).toEqual(['L8', 'L9']);
    expect(salsify.get('P9')!['eBay ID']).toBe('N2');
    const again = await runRefresh(deps);
    expect([again.ended, again.requested]).toEqual([0, undefined]);
    // Undo the picks so the rest of the test runs as before.
    await db.delete(listingRefresh);
    await db.delete(alert);
    await db
      .update(ebayListing)
      .set({ active: true })
      .where(inArray(ebayListing.itemId, ['L8', 'L9']));
    await db.delete(ebayListing).where(inArray(ebayListing.itemId, ['N1', 'N2']));
    salsify.set('P9', { 'salsify:id': 'P9', 'Part Number': 'other', 'eBay ID': 'L9' });
    await db
      .update(salsifyProduct)
      .set({ raw: salsify.get('P9')! })
      .where(eq(salsifyProduct.salsifyId, 'P9'));
    ended.length = 0;
    relisted.length = 0;
    next = 1;
    refuseEnd = new Set(['L8']);
    await runRefresh(deps);

    // On, 3 a day: the three oldest due listings.
    await saveRefreshSettings(
      db,
      { enabled: true, dailyLimit: 3, noSaleDays: 60, includeMotors: false },
      userId,
    );
    const first = await runRefresh(deps);
    expect(first).toMatchObject({ ended: 2, relisted: 1, notRelisted: 1, notEnded: 1 });
    expect(ended).toEqual(['L1', 'L7']);
    expect(salsify.get('P1')).toMatchObject({
      'eBay ID': 'N1',
      'eBay URL': 'https://www.ebay.com/itm/N1',
    });
    expect(salsify.get('P9')!['eBay ID']).toBe('L9');
    const [n1] = await db.select().from(ebayListing).where(eq(ebayListing.itemId, 'N1'));
    expect(n1).toMatchObject({ active: true, sku: 'SKU-L1', startedAt: now });
    expect(
      (await db.select().from(alert))
        .filter((a) => !a.resolvedAt)
        .map((a) => [a.severity, a.title]),
    ).toEqual([['critical', '1 listing was ended by Listing Refresh but not relisted']]);
    expect(await refreshCounts(db, now)).toMatchObject({ problems: 1, usedToday: 2 });

    // Next run: the failed relist is retried first; one more fits today's limit.
    refuseRelist = new Set();
    refuseEnd = new Set();
    const second = await runRefresh(deps, { userId });
    expect(second).toMatchObject({ retried: 1, ended: 1, relisted: 2, notRelisted: 0 });
    expect(relisted).toEqual(['L1', 'L7', 'L8']);
    expect(salsify.get('P7')!['eBay ID']).toBe('N2'); // found by part number
    const rows = await db.select().from(listingRefresh);
    expect(rows.map((r) => [r.oldItemId, r.status, r.newItemId]).sort()).toEqual([
      ['L1', 'relisted', 'N1'],
      ['L7', 'relisted', 'N2'],
      ['L8', 'not-ended', null],
      ['L8', 'relisted', 'N3'],
    ]);
    // L8 had no Salsify product: shown as a Salsify problem, with a warning.
    expect(rows.find((r) => r.newItemId === 'N3')!.salsifyError).toContain('No Salsify product');
    expect(
      (await db.select().from(alert))
        .filter((a) => !a.resolvedAt)
        .map((a) => [a.severity, a.title]),
    ).toEqual([['warning', "The new eBay ID of 1 refreshed listing isn't in Salsify"]]);
    // The relisted listings aren't candidates (just started); L9 waits for tomorrow.
    expect(
      (await db.select().from(refreshCandidate))
        .filter((c) => c.status === 'due')
        .map((c) => c.itemId),
    ).toEqual(['L9']);

    // A day later, with no limit, L9 goes too.
    await saveRefreshSettings(db, { ...(await getRefreshSettings(db)), dailyLimit: null }, userId);
    const later = { ...deps, now: () => new Date(now.getTime() + DAY + 60_000) };
    expect(await runRefresh(later)).toMatchObject({ ended: 1, relisted: 1 });
    expect(salsify.get('P9')!['eBay ID']).toBe('N4');
  });
});

describe.skipIf(!base)('listing refresh: eBay Motors listings (integration)', () => {
  let db: Db;
  let close: () => Promise<void>;
  beforeAll(async () => {
    const c = createDb(await freshTestDatabase(base!, 'refresh_motors'), { max: 2 });
    db = c.db;
    close = () => c.sql.end();
  });
  afterAll(async () => close?.());

  it('leaves Motors listings alone unless picked or included, and relists them through eBay Motors', async () => {
    const now = new Date('2026-12-22T09:00:00Z');
    const ago = (d: number) => new Date(now.getTime() - d * DAY);
    const [role] = await db.insert(appRole).values({ name: 'Manager' }).returning();
    const [u] = await db
      .insert(appUser)
      .values({ email: 'm@example.com', name: 'M', passwordHash: 'x', roleId: role!.id })
      .returning();
    await db.insert(ebayListing).values(
      ['M1', 'M2', 'U1'].map((itemId) => ({
        itemId,
        sku: `SKU-${itemId}`,
        title: itemId,
        price: '5.00',
        quantityAvailable: 2,
        startedAt: ago(100),
      })),
    );
    // M1's site is known from the listing checks; M2's is only found when it is about to end.
    await db.insert(listingDetail).values({ itemId: 'M1', site: 'eBayMotors' });
    const motors = new Set(['M1', 'M2', 'X1']);
    const ended: string[] = [];
    const calls: string[] = [];
    let next = 1;
    const deps: RefreshDeps = {
      db,
      now: () => now,
      fulfillment: { searchOrders: async () => [] },
      salsify: { getProduct: async () => ({}), updateProduct: async () => undefined },
      trading: {
        getActiveListings: async () => [],
        getItemSite: async (id) => ({
          site: motors.has(id) ? 'eBayMotors' : 'US',
          categoryId: '1',
        }),
        endItems: async (items) =>
          items.map((i) => {
            ended.push(i.itemId);
            return { itemId: i.itemId, ended: true, endTime: now.toISOString(), error: null };
          }),
        relistFixedPriceItem: async (itemId, opts) => {
          calls.push(`${itemId}@${opts?.siteId}`);
          // A Motors listing is refused through the US site, as eBay does.
          if (motors.has(itemId) !== (opts?.siteId === SITE_ID_MOTORS))
            throw new TradingApiError('Wrong site.', 'RelistFixedPriceItem', []);
          return { itemId: `N${next++}`, fees: {}, warnings: [] };
        },
      },
    };
    await saveRefreshSettings(
      db,
      { enabled: true, dailyLimit: null, noSaleDays: 60, includeMotors: false },
      u!.id,
    );
    const first = await runRefresh(deps);
    expect(first).toMatchObject({ ended: 1, relisted: 1, motorsSkipped: 1 });
    expect(ended).toEqual(['U1']);
    expect(calls).toEqual(['U1@0']);
    const cands = await db.select().from(refreshCandidate);
    expect(cands.map((c) => [c.itemId, c.reason]).sort()).toEqual([
      ['M1', MOTORS_REASON],
      ['M2', MOTORS_REASON],
    ]);

    // Picking one tries it: relisted through eBay Motors.
    expect(await requestRefresh(db, ['M1'], u!.id)).toBe(1);
    expect(await runRefresh(deps, { userId: u!.id })).toMatchObject({ requested: 1, relisted: 1 });
    expect(calls.slice(1)).toEqual(['M1@100']);

    // A listing already ended but not relisted (before this fix) is retried on the right site.
    const [stuck] = await db
      .insert(listingRefresh)
      .values({ oldItemId: 'X1', title: 'X1', status: 'not-relisted', error: 'Wrong site.' })
      .returning();
    await runRefresh(deps);
    expect(calls.slice(2)).toEqual(['X1@100']);
    const [x] = await db.select().from(listingRefresh).where(eq(listingRefresh.id, stuck!.id));
    expect(x).toMatchObject({ status: 'relisted', newItemId: 'N3' });
  });

  it('marks a stuck listing as relisted by hand, or left ended', async () => {
    const [u] = await db.select().from(appUser);
    const [a, b] = await db
      .insert(listingRefresh)
      .values([
        { oldItemId: 'Y1', title: 'Y1', status: 'not-relisted' },
        { oldItemId: 'Y2', title: 'Y2', status: 'not-relisted' },
      ])
      .returning();
    await expect(resolveNotRelisted(db, a!.id, 'abc', u!.id)).rejects.toThrow('9–15 digits');
    expect(await resolveNotRelisted(db, a!.id, '123456789012', u!.id)).toMatchObject({
      status: 'relisted',
      newItemId: '123456789012',
      salsifyWrittenAt: null,
    });
    expect(await resolveNotRelisted(db, b!.id, '', u!.id)).toMatchObject({ status: 'dismissed' });
    await expect(resolveNotRelisted(db, b!.id, null, u!.id)).rejects.toThrow('no longer waiting');
  });
});
