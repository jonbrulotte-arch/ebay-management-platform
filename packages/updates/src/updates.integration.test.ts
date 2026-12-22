/** Listing updates against a database (TEST_DATABASE_URL). */
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  alert,
  appRole,
  appUser,
  contentBaseline,
  contentUpdateLog,
  createDb,
  ebayListing,
  listingDetail,
  salsifyProduct,
  type Db,
} from '@emp/db';
import { freshTestDatabase } from '@emp/db/testing';
import { TradingApiError, type ContentRevision, type ListingContent } from '@emp/ebay';
import {
  changeCounts,
  knownProperties,
  listChanges,
  mappingCoverage,
  previewMapping,
  queueChanges,
  refreshContentChanges,
  saveUpdateSettings,
  sendQueuedChanges,
  setSkipped,
  unknownProperties,
  type UpdatesDeps,
} from './store';
import { hashOf, normalizeUpdateSettings } from './compare';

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
  /** What GetItem returns for a listing's item specifics; the default otherwise. */
  const ebaySpecifics = new Map<string, Record<string, string[]>>();
  const getItemCalls: string[] = [];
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
        ...(getItemCalls.push(itemId) && {}),
        itemId,
        sku: null,
        title: null,
        categoryId: null,
        conditionId: null,
        listingStatus: 'Active',
        specifics: ebaySpecifics.get(itemId) ?? {
          Brand: ['STEELMAN'],
          'Country/Region of Manufacture': ['Taiwan'],
        },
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

  it('lists properties, counts how many listed products fill each, and previews one', async () => {
    await db.insert(salsifyProduct).values([
      { salsifyId: 'PARENT', raw: { 'salsify:id': 'PARENT', 'Country of Origin': 'Vietnam' } },
      {
        salsifyId: 'KID',
        raw: {
          'salsify:id': 'KID',
          'salsify:parent_id': 'PARENT',
          'Part Number': 'KID-1',
          'eBay ID': '555',
          'eBay Price': '7.00',
          'eBay: Price Ready': 'No',
        },
      },
    ]);
    const known = await knownProperties(db);
    expect(known).toContain('Shipping Weight (Pounds)');
    expect(known).not.toContain('salsify:id');
    const settings = normalizeUpdateSettings({});
    expect(unknownProperties(settings, known)).toEqual([]);
    expect(
      unknownProperties(normalizeUpdateSettings({ mapping: { weight: 'Wieght' } }), known),
    ).toEqual(['Wieght']);

    const cov = await mappingCoverage(db, settings);
    expect(cov.listed).toBe(1); // only KID has an eBay ID
    expect(cov.filled['Country of Origin']).toBe(1); // inherited from its parent
    expect(cov.filled['Shipping Weight (Pounds)']).toBe(0);

    const p = await previewMapping(db, 'kid-1', settings);
    expect(p).toMatchObject({ salsifyId: 'KID', partNumber: 'KID-1', ebayId: '555' });
    const row = (f: string) => p!.rows.find((r) => r.field === f)!;
    expect(row('country').value).toEqual({
      name: 'Country/Region of Manufacture',
      value: 'Vietnam',
    });
    expect(row('price').value).toBeNull();
    expect(row('price').note).toBe('Not sent: eBay: Price Ready is not Yes');
    expect(row('package').note).toBe('Not sent: a value is missing');
    expect(await previewMapping(db, 'nothing', settings)).toBeNull();
  });

  it('does not flag photos again after they were sent', async () => {
    await saveUpdateSettings(db, normalizeUpdateSettings({}));
    const pics = ['https://images.salsify.com/p1.jpg', 'https://images.salsify.com/p2.jpg'];
    await db.insert(salsifyProduct).values([
      { salsifyId: 'PIC-1', raw: product('PIC-1', { 'Marketplace Image URLs': pics }) },
      { salsifyId: 'PIC-2', raw: product('PIC-2', { 'Marketplace Image URLs': pics }) },
    ]);
    const sent = await sendFirst('PIC-1', 'picX');
    const item = (id: string, count: number): ListingContent => ({
      itemId: id,
      sku: id === 'picX' ? 'PIC-1' : 'PIC-2',
      title: '',
      descriptionHtml: '',
      price: null,
      currency: 'USD',
      // eBay re-hosts the photos under its own URLs.
      pictureUrls: Array.from({ length: count }, (_, i) => `https://i.ebayimg.com/${id}/${i}.jpg`),
      package: null,
      specifics: {},
      variations: [],
    });
    expect(sent).toBe(true);

    // PIC-2 was sent by an earlier release, which saved the baseline the old way.
    await db
      .insert(contentBaseline)
      .values({ itemId: 'picY', field: 'images', hash: hashOf({ urls: pics }) });

    live = [item('picX', 2), item('picY', 2)];
    await refreshContentChanges(deps());
    const photos = await listChanges(db, {
      statuses: ['pending', 'failed', 'skipped', 'queued'],
      field: 'images',
    });
    expect(photos.rows.map((r) => r.itemId)).toEqual([]);
    // The old-style baseline is rewritten, so it keeps matching.
    const [y] = await db.select().from(contentBaseline).where(eq(contentBaseline.itemId, 'picY'));
    expect(y!.hash).not.toBe(hashOf({ urls: pics }));
    await refreshContentChanges(deps());
    expect((await listChanges(db, { statuses: ['pending'], field: 'images' })).rows).toHaveLength(
      0,
    );

    // A new photo in Salsify is still noticed.
    await db
      .update(salsifyProduct)
      .set({
        raw: product('PIC-2', {
          'Marketplace Image URLs': [...pics, 'https://images.salsify.com/p3.jpg'],
        }),
      })
      .where(eq(salsifyProduct.salsifyId, 'PIC-2'));
    await refreshContentChanges(deps());
    expect(
      (await listChanges(db, { statuses: ['pending'], field: 'images' })).rows.map((r) => r.itemId),
    ).toEqual(['picY']);
  });

  it('reads country from GetItem when the bulk read has no item specifics', async () => {
    await saveUpdateSettings(db, normalizeUpdateSettings({}));
    const ids = ['c1', 'c2', 'c3', 'c4'];
    await db.insert(salsifyProduct).values(
      ids.map((id) => ({ salsifyId: `C-${id}`, raw: product(`C-${id}`) })), // China
    );
    const pkg = { lbs: 1, oz: 2, length: 9, width: 7, depth: 2 };
    const bulk = (id: string): ListingContent => ({
      itemId: id,
      sku: `C-${id}`,
      title: `Steelman Tool C-${id}`,
      descriptionHtml: '',
      price: 10,
      currency: 'USD',
      pictureUrls: ['https://i.ebayimg.com/1.jpg'],
      package: pkg,
      specifics: {}, // the bulk read left them out
      variations: [],
    });
    const china = { 'Country/Region of Manufacture': ['China'] };
    const taiwan = { 'Country/Region of Manufacture': ['Taiwan'] };
    // c1: stored GetItem result already says China. c2: stored says Taiwan, but eBay now says
    // China. c3: really Taiwan. c4: never read.
    await db.insert(listingDetail).values([
      { itemId: 'c1', specifics: china },
      { itemId: 'c2', specifics: taiwan },
      { itemId: 'c3', specifics: taiwan },
    ]);
    ebaySpecifics.set('c2', china).set('c3', taiwan).set('c4', china);
    getItemCalls.length = 0;
    live = ids.map(bulk);
    await refreshContentChanges(deps());
    const country = async () =>
      (await listChanges(db, { statuses: ['pending'], field: 'country' })).rows.map(
        (r) => r.itemId,
      );
    expect(await country()).toEqual(['c3']);
    expect(getItemCalls.sort()).toEqual(['c2', 'c3', 'c4']); // c1 needed no call
    const [c2] = await db.select().from(listingDetail).where(eq(listingDetail.itemId, 'c2'));
    expect(c2!.specifics).toEqual(china);

    // Send c3's country; the next check takes eBay's word from what was sent, with no call.
    const [row] = (await listChanges(db, { statuses: ['pending'], field: 'country' })).rows;
    await queueChanges(db, [row!.id], userId);
    ebaySpecifics.set('c3', { Brand: ['STEELMAN'], ...taiwan });
    expect((await sendQueuedChanges(deps())).sent).toBe(1);
    getItemCalls.length = 0;
    await refreshContentChanges(deps());
    expect(await country()).toEqual([]);
    expect(getItemCalls).toEqual([]);
    expect((await listChanges(db, { statuses: ['pending'], field: 'package' })).rows).toEqual([]);
  });

  /** Find a listing's photo change from eBay's first look, and send it. */
  async function sendFirst(sku: string, itemId: string): Promise<boolean> {
    refuse = new Set();
    live = [
      {
        itemId,
        sku,
        title: '',
        descriptionHtml: '',
        price: null,
        currency: 'USD',
        pictureUrls: ['https://i.ebayimg.com/old.jpg'], // 1 photo on eBay, 2 in Salsify
        package: null,
        specifics: {},
        variations: [],
      },
    ];
    await refreshContentChanges(deps());
    const { rows } = await listChanges(db, { statuses: ['pending'], field: 'images' });
    const mine = rows.filter((r) => r.itemId === itemId);
    if (mine.length !== 1) return false;
    await queueChanges(db, [mine[0]!.id], userId);
    const r = await sendQueuedChanges(deps());
    return (
      r.failed === 0 && revised.some((x) => x.itemId === itemId && x.pictureUrls?.length === 2)
    );
  }
});
