/** Listing updates against a database (TEST_DATABASE_URL). */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  alert,
  appRole,
  appUser,
  contentBaseline,
  contentUpdateLog,
  createDb,
  ebayListing,
  salsifyProduct,
  type Db,
} from '@emp/db';
import { freshTestDatabase } from '@emp/db/testing';
import { TradingApiError, type ContentRevision, type ListingContent } from '@emp/ebay';
import {
  changeCounts,
  listChanges,
  queueChanges,
  refreshContentChanges,
  saveUpdateSettings,
  sendQueuedChanges,
  setSkipped,
  type UpdatesDeps,
} from './store';
import { normalizeUpdateSettings } from './compare';

const base = process.env.TEST_DATABASE_URL;

const product = (pn: string, over: Record<string, unknown> = {}) => ({
  'salsify:id': pn,
  'Part Number': pn,
  Brand: 'STEELMAN',
  'Item Name': { 'en-US': `Tool ${pn}` },
  'Product Description': { 'en-US': `About ${pn}.` },
  'eBay Item Title': `Steelman Tool ${pn}`,
  'eBay Price': '10.00',
  'eBay: Price Ready': 'Yes',
  'eBay Category Number': '63699',
  'Country of Origin': 'China',
  'Shipping Weight (Pounds)': '1.10',
  'Shipping Length (Inches)': '9',
  'Shipping Width (Inches)': '7',
  'Shipping Height (Inches)': '2',
  'Marketplace Image URLs': ['https://images.salsify.com/a.jpg'],
  ...over,
});

describe.skipIf(!base)('listing updates (integration)', () => {
  let db: Db;
  let close: () => Promise<void>;
  let userId: number;
  let live: ListingContent[];
  const revised: ContentRevision[] = [];
  const prices: unknown[] = [];
  let refuse = new Set<string>();
  const deps = (): UpdatesDeps => ({
    db,
    trading: {
      getListingContent: async () => live,
      reviseContent: async (r) => {
        if (refuse.has(r.itemId))
          throw new TradingApiError('ReviseFixedPriceItem failed: [21916] Bad', 'Revise', []);
        revised.push(r);
        return [];
      },
      revisePrices: async (items) => {
        prices.push(...items);
      },
      getItemDetail: async (itemId) => ({
        itemId,
        sku: null,
        title: null,
        categoryId: null,
        conditionId: null,
        listingStatus: 'Active',
        specifics: { Brand: ['STEELMAN'], 'Country/Region of Manufacture': ['Taiwan'] },
        pictureCount: 1,
        watchCount: 0,
        upc: null,
        ean: null,
        mpn: null,
        brand: null,
      }),
    },
    now: () => new Date('2026-12-21T09:00:00Z'),
  });

  beforeAll(async () => {
    const c = createDb(await freshTestDatabase(base!, 'updates'), { max: 2 });
    db = c.db;
    close = () => c.sql.end();
    const [role] = await db.insert(appRole).values({ name: 'Manager' }).returning();
    const [u] = await db
      .insert(appUser)
      .values({ email: 'u@example.com', name: 'U', passwordHash: 'x', roleId: role!.id })
      .returning();
    userId = u!.id;
    await db.insert(salsifyProduct).values(
      ['A-1', 'B-2', 'G-M', 'G-L'].map((pn) => ({
        salsifyId: pn,
        raw: product(pn, pn === 'G-L' ? { 'eBay Price': '12.00' } : {}),
      })),
    );
    await db
      .insert(ebayListing)
      .values({ itemId: '111', sku: 'A-1', title: 'Old A', price: '8.00' });
  });
  afterAll(async () => close?.());

  it('records differences, sends approved ones, and keeps refusals', async () => {
    const pkg = { lbs: 1, oz: 2, length: 9, width: 7, depth: 2 };
    live = [
      {
        itemId: '111',
        sku: 'A-1',
        title: 'Old A',
        descriptionHtml: '<p>old</p>',
        price: 8,
        currency: 'USD',
        pictureUrls: ['https://i.ebayimg.com/1.jpg'],
        package: null,
        specifics: { 'Country/Region of Manufacture': ['Taiwan'] },
        variations: [],
      },
      {
        itemId: '222',
        sku: 'B-2',
        title: 'Steelman Tool B-2',
        descriptionHtml: '<p>old</p>',
        price: 10,
        currency: 'USD',
        pictureUrls: ['https://i.ebayimg.com/2.jpg'],
        package: pkg,
        specifics: { 'Country/Region of Manufacture': ['China'] },
        variations: [],
      },
      {
        itemId: '333',
        sku: null,
        title: 'Gloves',
        descriptionHtml: '',
        price: null,
        currency: 'USD',
        pictureUrls: [],
        package: null,
        specifics: {},
        variations: [
          { sku: 'G-M', price: 10 },
          { sku: 'G-L', price: 10 },
        ],
      },
      {
        itemId: '444',
        sku: 'NOT-IN-SALSIFY',
        title: 'Orphan',
        descriptionHtml: '',
        price: 5,
        currency: 'USD',
        pictureUrls: [],
        package: null,
        specifics: {},
        variations: [],
      },
    ];
    const r = await refreshContentChanges(deps());
    expect(r).toMatchObject({ listings: 4, matched: 3 });
    const { rows } = await listChanges(db, { statuses: ['pending'] });
    expect(rows.map((x) => `${x.itemId}:${x.field}`).sort()).toEqual([
      '111:country',
      '111:description',
      '111:package',
      '111:price',
      '111:title',
      '222:description',
      '333:price',
    ]);
    // Photos match by count, so the Salsify set is recorded as what's on eBay.
    expect(await db.select().from(contentBaseline)).toHaveLength(2);
    expect((await db.select().from(alert)).map((a) => a.key)).toContain('updates:waiting');

    refuse = new Set(['222']);
    const ids = rows.map((x) => x.id);
    expect(await queueChanges(db, ids, userId)).toBe(7);
    // A queued change is left alone by the nightly check.
    await refreshContentChanges(deps());
    expect((await changeCounts(db)).queued).toBe(7);

    const sent = await sendQueuedChanges(deps());
    expect(sent).toEqual({ listings: 3, sent: 6, failed: 1 });
    const a = revised.find((x) => x.itemId === '111')!;
    expect(a).toMatchObject({
      title: 'Steelman Tool A-1',
      price: 10,
      package: pkg,
      itemSpecifics: { Brand: ['STEELMAN'], 'Country/Region of Manufacture': ['China'] },
    });
    expect(a.descriptionHtml).toContain('About A-1.');
    expect(prices).toEqual([{ itemId: '333', sku: 'G-L', price: 12 }]);
    const [listing] = await db.select().from(ebayListing);
    expect(listing).toMatchObject({ title: 'Steelman Tool A-1', price: '10.00' });

    const failed = await listChanges(db, { statuses: ['failed'] });
    expect(failed.rows.map((x) => x.itemId)).toEqual(['222']);
    expect(failed.rows[0]!.error).toContain('21916');
    const log = await db.select().from(contentUpdateLog);
    expect(log.filter((l) => l.ok)).toHaveLength(6);
    expect(log.filter((l) => !l.ok)).toHaveLength(1);
    expect(
      (await db.select().from(alert)).find((x) => x.key === 'updates:failed')?.resolvedAt,
    ).toBeNull();

    // eBay now matches for 111; 222 still differs and stays failed until someone sends it again.
    const sentA = revised.find((x) => x.itemId === '111')!;
    live[0] = {
      ...live[0]!,
      title: sentA.title!,
      descriptionHtml: sentA.descriptionHtml!,
      price: 10,
      package: pkg,
      specifics: { 'Country/Region of Manufacture': ['China'] },
    };
    live[2] = {
      ...live[2]!,
      variations: [
        { sku: 'G-M', price: 10 },
        { sku: 'G-L', price: 12 },
      ],
    };
    await refreshContentChanges(deps());
    expect(await changeCounts(db)).toEqual({ pending: 0, queued: 0, failed: 1, skipped: 0 });

    // Skipped stays skipped while Salsify is unchanged; a new Salsify value brings it back.
    await setSkipped(
      db,
      failed.rows.map((x) => x.id),
      true,
      userId,
    );
    await refreshContentChanges(deps());
    expect((await changeCounts(db)).skipped).toBe(1);
    await db
      .update(salsifyProduct)
      .set({ raw: product('B-2', { 'Product Description': { 'en-US': 'New words.' } }) });
    // (updates every product; only B-2's description differs from eBay)
    await refreshContentChanges(deps());
    const back = await listChanges(db, { statuses: ['pending'] });
    expect(back.rows.map((x) => `${x.itemId}:${x.field}`)).toContain('222:description');

    // A field turned off is no longer proposed.
    await saveUpdateSettings(db, normalizeUpdateSettings({ fields: { description: false } }));
    await refreshContentChanges(deps());
    const after = await listChanges(db, { statuses: ['pending', 'skipped', 'failed'] });
    expect(after.rows.filter((x) => x.field === 'description')).toHaveLength(0);
  });
});
