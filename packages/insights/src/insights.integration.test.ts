/** Listing checks and seller standing against a database (TEST_DATABASE_URL). */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import {
  alert,
  auditEvent,
  createDb,
  discontinuedListing,
  ebayListing,
  listingCheck,
  listingDetail,
  salsifyProduct,
  type Db,
} from '@emp/db';
import { freshTestDatabase } from '@emp/db/testing';
import { TradingApiError, type ItemDetail, type StandardsProfile } from '@emp/ebay';
import { checkSummary, listChecks, listingChecksJob } from './listingChecks';
import { discontinuedCounts, endDiscontinued, refreshDiscontinued } from './discontinued';
import { listingPerformance, refreshListingTraffic } from './performance';
import { listCases, listReturns, refreshReturns, returnReasons, returnsSummary } from './returns';
import { latestStanding, refreshStanding } from './standing';
import { runWeeklyEmail, saveWeeklySettings } from './weekly';

const base = process.env.TEST_DATABASE_URL;

const detail = (itemId: string, over: Partial<ItemDetail> = {}): ItemDetail => ({
  itemId,
  sku: null,
  title: null,
  categoryId: '42',
  conditionId: '1000',
  listingStatus: 'Active',
  specifics: { Brand: ['Steelman'] },
  pictureCount: 4,
  watchCount: 2,
  upc: '012345678905',
  ean: null,
  mpn: null,
  brand: 'Steelman',
  ...over,
});

describe.skipIf(!base)('insights (integration)', () => {
  let db: Db;
  let close: () => Promise<void>;

  beforeAll(async () => {
    const c = createDb(await freshTestDatabase(base!, 'insights'), { max: 2 });
    db = c.db;
    close = () => c.sql.end();
  });
  afterAll(async () => close?.());

  it('reads listings in rotation, checks them and raises alerts', async () => {
    await db.insert(ebayListing).values([
      { itemId: '1', sku: 'A', title: 'Good wrench', categoryId: '42' },
      { itemId: '2', sku: 'B', title: 'Bare socket', categoryId: '42' },
      { itemId: '3', sku: null, title: 'No SKU', categoryId: '42' },
      { itemId: '4', sku: 'D', title: 'Gone', categoryId: '42' },
    ]);
    const asked: string[] = [];
    const deps = {
      db,
      now: () => new Date('2026-12-21T12:00:00Z'),
      fetchAspects: async () => [
        {
          name: 'Brand',
          required: true,
          recommended: false,
          selectionOnly: false,
          multiValued: false,
          variationAllowed: false,
          values: [],
        },
        {
          name: 'Type',
          required: true,
          recommended: false,
          selectionOnly: false,
          multiValued: false,
          variationAllowed: false,
          values: [],
        },
      ],
      trading: {
        getItemDetail: async (id: string) => {
          asked.push(id);
          if (id === '4') throw new TradingApiError('Item not found', 'GetItem', []);
          if (id === '2') return detail(id, { specifics: {}, pictureCount: 0 });
          return detail(id, { specifics: { Brand: ['x'], Type: ['y'] } });
        },
        getAdminEndedListings: async () => [
          {
            itemId: '9',
            sku: 'Z',
            title: 'Banned thing',
            endTime: '2026-12-20T00:00:00Z',
            policyId: '1',
            policyText: 'Prohibited',
          },
        ],
      },
    };
    const r = await listingChecksJob(deps);
    expect(asked).toEqual(['1', '2', '3', '4']);
    expect(r).toMatchObject({ adminEnded: 1, fetched: 3, failed: 1, checked: 3 });
    expect(r['required-specifics']).toBe(1);
    expect(r['no-photos']).toBe(1);
    expect(r['no-sku']).toBe(1);
    expect(r['admin-ended']).toBe(1);

    const rows = await listChecks(db);
    expect(rows[0]).toMatchObject({
      itemId: '9',
      check: 'admin-ended',
      sku: 'Z',
      detail: 'Prohibited',
    });
    expect((await listChecks(db, { check: 'required-specifics' }))[0]).toMatchObject({
      itemId: '2',
      detail: 'Brand, Type',
    });
    expect(await listChecks(db, { q: 'bare' })).toHaveLength(2);

    const alerts = await db.select().from(alert);
    expect(alerts.map((a) => [a.key, a.severity]).sort()).toEqual([
      ['listings:admin-ended:9', 'critical'],
      ['listings:no-photos', 'warning'],
      ['listings:no-sku', 'warning'],
      ['listings:required-specifics', 'warning'],
    ]);

    const summary = await checkSummary(db);
    expect(summary).toMatchObject({ active: 4, read: 3 });

    // Next run: the oldest are read first, fixed problems clear and their alerts resolve.
    asked.length = 0;
    deps.trading.getItemDetail = async (id: string) => {
      asked.push(id);
      return detail(id, { specifics: { Brand: ['x'], Type: ['y'] } });
    };
    await db.update(listingDetail).set({ fetchedAt: new Date('2026-12-01') });
    await db.update(ebayListing).set({ sku: 'C' });
    await listingChecksJob(deps);
    expect((await db.select().from(listingCheck)).map((c) => c.check)).toEqual(['admin-ended']);
    const open = (await db.select().from(alert)).filter((a) => !a.resolvedAt).map((a) => a.key);
    expect(open).toEqual(['listings:admin-ended:9']);
  });

  it('stores standing and alerts on a drop from Top Rated', async () => {
    const profiles = (level: string): StandardsProfile[] => [
      {
        program: 'PROGRAM_US',
        cycle: 'CURRENT',
        evaluationDate: null,
        evaluationMonth: null,
        standardsLevel: level,
        defaultProgram: true,
        metrics: [],
      },
    ];
    let level = 'TOP_RATED';
    const deps = {
      db,
      now: () => new Date(),
      analytics: {
        standardsProfiles: async () => profiles(level),
        serviceMetric: async () => {
          throw Object.assign(new Error('none'), { status: 404 });
        },
      },
    };
    expect(await refreshStanding(deps)).toMatchObject({ level: 'TOP_RATED', alerts: 0 });
    level = 'ABOVE_STANDARD';
    expect(await refreshStanding(deps)).toMatchObject({ level: 'ABOVE_STANDARD', alerts: 1 });
    expect((await latestStanding(db))?.notAsDescribed).toBeNull();
    const a = (await db.select().from(alert)).find((x) => x.key === 'standing:level');
    expect(a?.title).toBe('Seller level dropped from Top Rated to Above Standard');
  });

  it('reads traffic for live listings in batches and works out rates', async () => {
    const calls: { ids: string[]; from: string; to: string }[] = [];
    const r = await refreshListingTraffic({
      db,
      now: () => new Date('2026-12-21T12:00:00Z'),
      analytics: {
        listingTraffic: async (ids, from, to) => {
          calls.push({ ids, from, to });
          const current = from === '2026-11-21';
          return {
            startDate: from,
            endDate: to,
            lastUpdatedDate: null,
            rows: [
              {
                listingId: '1',
                metrics: {
                  LISTING_IMPRESSION_TOTAL: current ? 900 : 1000,
                  LISTING_IMPRESSION_SEARCH_RESULTS_PAGE: 800,
                  LISTING_VIEWS_TOTAL: current ? 40 : 100,
                  LISTING_VIEWS_SOURCE_SEARCH_RESULTS_PAGE: 20,
                  TRANSACTION: 4,
                },
              },
            ],
          };
        },
      },
    });
    expect(r).toMatchObject({ listings: 4, calls: 2, from: '2026-11-21', to: '2026-12-20' });
    expect(calls[0]!.ids).toEqual(['1', '2', '3', '4']);
    const p = await listingPerformance(db);
    expect(p.rows).toHaveLength(4);
    const one = p.rows.find((x) => x.itemId === '1')!;
    expect(one).toMatchObject({ views: 40, sold: 4, ctr: 2.5, conversion: 10, viewsChange: -60 });
    expect(one.segments).toEqual(['falling', 'top']);
    expect(p.rows.find((x) => x.itemId === '2')!.segments).toEqual(['not-seen']);
    expect(p.totals.views).toBe(40);
    expect(p.previousTotals.views).toBe(100);
  });

  it('lists discontinued listings with no stock and ends the ticked ones', async () => {
    await db.insert(ebayListing).values([
      { itemId: '51', sku: 'D-1', title: 'Old wrench' },
      { itemId: '52', sku: 'D-2', title: 'Old socket' },
      { itemId: '53', sku: null, variationSkus: ['V-1', 'V-2'], title: 'Gloves' },
      { itemId: '54', sku: 'D-4', title: 'Old hammer' },
    ]);
    const product = (id: string, status = 'Discontinued') => ({
      salsifyId: id,
      raw: {
        'salsify:id': id,
        'Part Number': id,
        'eBay Status': 'Active',
        'Inventory Status': ['Case Pack Program', status],
      },
    });
    await db
      .insert(salsifyProduct)
      .values([
        product('D-1'),
        product('D-2'),
        product('V-1'),
        product('V-2', 'Active'),
        product('D-4'),
      ]);
    const counts = await refreshDiscontinued({
      db,
      inventory: {
        stock: async (parts) =>
          new Map(parts.map((p) => [p.toUpperCase(), { free: p === 'D-2' ? 7 : 0 }])),
      },
    });
    expect(counts).toEqual({ ready: 2, 'in-stock': 1, 'cannot-end': 1 });
    expect((await db.select().from(alert)).find((a) => a.key === 'discontinued:ready')?.title).toBe(
      '2 discontinued listings are out of stock and ready to end',
    );

    const r = await endDiscontinued(
      {
        db,
        trading: {
          endItems: async (items) =>
            items.map((i) => ({
              itemId: i.itemId,
              ended: i.itemId === '51',
              endTime: null,
              error: i.itemId === '51' ? null : '[17] Not allowed',
            })),
        },
      },
      ['51', '52', '54'],
      1,
    );
    expect(r).toEqual({
      ended: 1,
      failed: [{ itemId: '54', error: '[17] Not allowed' }],
      skipped: 1,
    });
    expect(await discontinuedCounts(db)).toEqual({
      ready: 1,
      'in-stock': 1,
      'cannot-end': 1,
      ended: 1,
    });
    const [l51] = await db.select().from(ebayListing).where(eq(ebayListing.itemId, '51'));
    expect(l51?.active).toBe(false);
    const [d54] = await db
      .select()
      .from(discontinuedListing)
      .where(eq(discontinuedListing.itemId, '54'));
    expect(d54?.note).toBe('Last try failed: [17] Not allowed');
    const [ev] = await db.select().from(auditEvent);
    expect(ev).toMatchObject({ action: 'listings.end-discontinued', userId: 1 });
    expect((await db.select().from(alert)).find((a) => a.key === 'discontinued:ready')?.title).toBe(
      '1 discontinued listing is out of stock and ready to end',
    );
  });

  it('stores returns and cases and alerts on the ones that need a response', async () => {
    const now = new Date('2026-12-21T12:00:00Z');
    const ret = (id: string, over: Record<string, unknown> = {}) => ({
      returnId: id,
      orderId: 'o',
      itemId: '1',
      transactionId: 't',
      quantity: 1,
      reason: 'DOES_NOT_FIT',
      reasonType: 'REMORSE',
      type: 'MONEY_BACK',
      state: 'RETURN_REQUESTED',
      status: 'x',
      createdAt: '2026-12-15T00:00:00Z',
      sellerAction: null,
      respondBy: null,
      refund: 10,
      currency: 'USD',
      caseId: null,
      ...over,
    });
    const deps = {
      db,
      now: () => now,
      postOrder: {
        searchReturns: async () => [
          ret('R1', { sellerAction: 'SELLER_APPROVE_REQUEST', respondBy: '2026-12-22T00:00:00Z' }),
          ret('R2', {
            sellerAction: 'SELLER_ISSUE_REFUND',
            respondBy: '2026-12-25T00:00:00Z',
            reason: 'DEFECTIVE_ITEM',
            reasonType: 'SNAD',
          }),
          ret('R3', { state: 'CLOSED', createdAt: '2026-10-01T00:00:00Z' }),
        ],
        searchCases: async () => [
          {
            caseId: 'C1',
            caseType: 'ITEM_NOT_RECEIVED',
            status: 'OPEN',
            itemId: '1',
            transactionId: null,
            claimAmount: 20,
            currency: 'USD',
            createdAt: '2026-12-20T00:00:00Z',
            respondBy: null,
          },
          {
            caseId: 'C2',
            caseType: null,
            status: 'CLOSED',
            itemId: '2',
            transactionId: null,
            claimAmount: null,
            currency: null,
            createdAt: '2026-11-01T00:00:00Z',
            respondBy: null,
          },
        ],
      },
    };
    expect(await refreshReturns(deps)).toEqual({
      returns: 3,
      needsResponse: 2,
      cases: 2,
      openCases: 1,
    });
    const alerts = (await db.select().from(alert)).filter(
      (a) => a.key.startsWith('returns:') && !a.resolvedAt,
    );
    expect(alerts.map((a) => [a.key, a.severity]).sort()).toEqual([
      ['returns:case:C1', 'critical'],
      ['returns:return:R1', 'critical'],
      ['returns:return:R2', 'warning'],
    ]);
    expect(alerts.find((a) => a.key === 'returns:return:R2')?.detail).toContain('Defective item');
    expect((await listReturns(db, 'action')).map((x) => x.r.returnId)).toEqual(['R1', 'R2']);
    expect((await listReturns(db, 'all')).length).toBe(3);
    expect((await listCases(db)).map((x) => x.c.caseId)).toEqual(['C1', 'C2']);
    const reasons = await returnReasons(db, 90, now);
    expect(reasons[0]).toMatchObject({ itemId: '1', returns: 3, notAsDescribed: 1, refunds: 30 });
    expect(reasons[0]!.reasons[0]).toEqual({ reason: 'Does not fit', count: 2 });
    expect(await returnsSummary(db, now)).toMatchObject({
      open: 2,
      needsResponse: 2,
      openCases: 1,
      last30: 2,
      cases30: 1,
    });
  });

  it('sends the weekly email once, on the set day and hour', async () => {
    const sent: { to: string[]; subject: string; html: string }[] = [];
    let now = new Date('2026-12-21T11:30:00Z'); // Monday 6:30 AM Eastern
    const deps = {
      db,
      now: () => now,
      baseUrl: 'https://emp.example.com',
      send: async (m: { to: string[]; subject: string; html: string }) => {
        sent.push(m);
      },
      fulfillment: {
        searchOrders: async () => [
          {
            orderId: 'o1',
            creationDate: '2026-12-15T15:00:00Z',
            lineItems: [
              {
                lineItemId: 'l1',
                legacyItemId: '1',
                sku: 'A',
                title: 'Wrench <b>',
                quantity: 2,
                lineItemCost: { value: '30.00', currency: 'USD' },
              },
            ],
          },
        ],
      },
      analytics: {
        storeTraffic: async () => {
          throw new Error('traffic down');
        },
      },
    };
    await saveWeeklySettings(db, {
      enabled: true,
      recipients: ['boss@example.com'],
      day: 1,
      hour: 7,
    });
    expect(await runWeeklyEmail(deps)).toEqual({ status: 'not-due' });
    now = new Date('2026-12-21T12:05:00Z'); // 7:05 AM
    expect(await runWeeklyEmail(deps)).toMatchObject({
      status: 'sent',
      recipients: 1,
      week: '2026-12-14',
    });
    expect(await runWeeklyEmail(deps)).toEqual({ status: 'already-sent' });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.subject).toBe('eBay weekly report: Dec 14 – Dec 20');
    expect(sent[0]!.html).toContain('Wrench &lt;b&gt; (A)');
    expect(sent[0]!.html).toContain('$30.00');
    expect(sent[0]!.html).not.toContain('Traffic');
    expect(sent[0]!.html).toContain('Open cases');
  });
});
