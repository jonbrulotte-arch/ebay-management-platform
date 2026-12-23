/** Filling in missing item specifics, against a database (TEST_DATABASE_URL). */
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  appRole,
  appUser,
  contentUpdateLog,
  createDb,
  ebayCategoryAspects,
  ebayListing,
  listingCheck,
  listingDetail,
  specificFix,
  type Db,
} from '@emp/db';
import { freshTestDatabase } from '@emp/db/testing';
import { TradingApiError, type CategoryAspect, type ContentRevision } from '@emp/ebay';
import {
  discardSpecific,
  listingsMissingSpecifics,
  queueSpecifics,
  sendQueuedSpecifics,
  summarizeMissing,
  validateEntries,
} from './specifics';

const base = process.env.TEST_DATABASE_URL;

const aspect = (name: string, over: Partial<CategoryAspect> = {}): CategoryAspect => ({
  name,
  required: false,
  recommended: true,
  selectionOnly: false,
  multiValued: false,
  variationAllowed: false,
  values: [],
  ...over,
});

describe.skipIf(!base)('missing item specifics (integration)', () => {
  let db: Db;
  let close: () => Promise<void>;
  let userId: number;
  beforeAll(async () => {
    const c = createDb(await freshTestDatabase(base!, 'specifics'), { max: 2 });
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

  it('lists what is missing, validates values, sends them and clears the checks', async () => {
    await db.insert(ebayCategoryAspects).values({
      categoryId: '42',
      aspects: [
        aspect('Brand', { required: true, recommended: false }),
        aspect('Teeth per Inch'),
        aspect('Material', { selectionOnly: true, values: ['Steel', 'Carbide'] }),
        aspect('Suitable For', { multiValued: true }),
        aspect('Colour', { recommended: false }), // optional: never listed
      ],
    });
    await db.insert(ebayListing).values([
      { itemId: 'a', sku: 'A', title: 'Blade A', price: '9.00', categoryId: '42' },
      { itemId: 'b', sku: 'B', title: 'Blade B', price: '9.00', categoryId: '42' },
      { itemId: 'c', sku: 'C', title: 'Blade C', price: '9.00', categoryId: '42' },
    ]);
    await db.insert(listingDetail).values([
      { itemId: 'a', categoryId: '42', specifics: { Brand: ['Spyder'] } },
      { itemId: 'b', categoryId: '42', specifics: { Brand: ['Spyder'], 'teeth per inch': ['24'] } },
      { itemId: 'c', categoryId: '42', specifics: { Brand: ['Spyder'] } },
    ]);
    // c's checks were cleared by a newer run: it isn't offered.
    await db.insert(listingCheck).values([
      {
        itemId: 'a',
        check: 'recommended-specifics',
        severity: 'info',
        detail: 'Teeth per Inch, Material, Suitable For',
      },
      {
        itemId: 'b',
        check: 'recommended-specifics',
        severity: 'info',
        detail: 'Material, Suitable For',
      },
    ]);

    const listings = await listingsMissingSpecifics(db);
    expect(listings.map((l) => [l.itemId, l.missing.map((m) => m.name)])).toEqual([
      ['a', ['Teeth per Inch', 'Material', 'Suitable For']],
      ['b', ['Material', 'Suitable For']], // eBay's names are matched ignoring case
    ]);
    expect(summarizeMissing(listings).map((s) => [s.name, s.listings])).toEqual([
      ['Material', 2],
      ['Suitable For', 2],
      ['Teeth per Inch', 1],
    ]);

    const { ok, problems } = validateEntries(listings, [
      { itemId: 'a', name: 'Material', value: 'steel' }, // eBay's spelling is used
      { itemId: 'a', name: 'Suitable For', value: 'Wood; Plastic ;Wood' },
      { itemId: 'a', name: 'Teeth per Inch', value: '  ' }, // left empty: skipped
      { itemId: 'b', name: 'Material', value: 'Rubber' }, // not one of eBay's values
      { itemId: 'b', name: 'Suitable For', value: 'x'.repeat(66) },
      { itemId: 'c', name: 'Material', value: 'Steel' }, // not missing
    ]);
    expect(ok).toEqual([
      { itemId: 'a', name: 'Material', values: ['Steel'] },
      { itemId: 'a', name: 'Suitable For', values: ['Wood', 'Plastic'] },
    ]);
    expect(problems).toEqual([
      "B: eBay doesn't accept “Rubber” for Material.",
      'B: Suitable For is over 65 characters.',
      "c: Material isn't missing any more.",
    ]);
    expect(await queueSpecifics(db, ok, userId)).toBe(2);
    await queueSpecifics(db, [{ itemId: 'b', name: 'Material', values: ['Carbide'] }], userId);

    // a is sent; b is refused by eBay.
    const revised: ContentRevision[] = [];
    const deps = {
      db,
      trading: {
        getItemDetail: async (itemId: string) => ({
          itemId,
          sku: null,
          title: '',
          categoryId: '42',
          conditionId: null,
          listingStatus: 'Active',
          specifics: (itemId === 'a'
            ? { Brand: ['Spyder'], Colour: ['Red'] }
            : { Brand: ['Spyder'] }) as Record<string, string[]>,
          pictureCount: 3,
          watchCount: 0,
          upc: null,
          ean: null,
          mpn: null,
          brand: null,
        }),
        reviseContent: async (r: ContentRevision) => {
          if (r.itemId === 'b')
            throw new TradingApiError('Material is not valid', 'ReviseFixedPriceItem', []);
          revised.push(r);
          return [];
        },
      },
    };
    expect(await sendQueuedSpecifics(deps)).toEqual({ listings: 2, sent: 2, failed: 1 });
    // The listing's other specifics are kept: eBay replaces the whole set.
    expect(revised).toEqual([
      {
        itemId: 'a',
        itemSpecifics: {
          Brand: ['Spyder'],
          Colour: ['Red'],
          Material: ['Steel'],
          'Suitable For': ['Wood', 'Plastic'],
        },
      },
    ]);
    const checks = await db.select().from(listingCheck);
    expect(checks.map((c) => [c.itemId, c.detail]).sort()).toEqual([
      ['a', 'Teeth per Inch'],
      ['b', 'Material, Suitable For'],
    ]);
    const [a] = await db.select().from(listingDetail).where(eq(listingDetail.itemId, 'a'));
    expect(a!.specifics).toMatchObject({ Material: ['Steel'] });
    const [failed] = await db.select().from(specificFix);
    expect(failed).toMatchObject({ itemId: 'b', status: 'failed', error: 'Material is not valid' });
    const log = await db.select().from(contentUpdateLog);
    expect(log.map((l) => [l.itemId, l.field, l.ok, l.after])).toEqual([
      ['a', 'specifics', true, { Material: ['Steel'] }],
      ['a', 'specifics', true, { 'Suitable For': ['Wood', 'Plastic'] }],
      ['b', 'specifics', false, { Material: ['Carbide'] }],
    ]);

    // The refused value shows on the listing until it is changed or discarded.
    const again = await listingsMissingSpecifics(db);
    expect(again.find((l) => l.itemId === 'b')!.missing[0]!.fix).toMatchObject({
      status: 'failed',
      values: ['Carbide'],
    });
    expect(await discardSpecific(db, 'b', 'Material', userId)).toBe(1);
    expect(await db.select().from(specificFix)).toEqual([]);
    expect(await sendQueuedSpecifics(deps)).toEqual({ listings: 0, sent: 0, failed: 0 });
  });
});
