/** Listing checks and seller standing against a database (TEST_DATABASE_URL). */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { alert, createDb, ebayListing, listingCheck, listingDetail, type Db } from '@emp/db';
import { freshTestDatabase } from '@emp/db/testing';
import { TradingApiError, type ItemDetail, type StandardsProfile } from '@emp/ebay';
import { checkSummary, listChecks, listingChecksJob } from './listingChecks';
import { latestStanding, refreshStanding } from './standing';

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
});
