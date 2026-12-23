/** The onboarding pipeline against a real Postgres, with fake Salsify and eBay (TEST_DATABASE_URL). */
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ebayCategory,
  auditEvent,
  createDb,
  ebayListing,
  onboardingListing,
  onboardingProduct,
  salsifyProduct,
  type Db,
} from '@emp/db';
import { freshTestDatabase } from '@emp/db/testing';
import { TradingApiError, type ListingDraft } from '@emp/ebay';
import {
  getOnboardingSettings,
  groupProducts,
  mapAll,
  pickupFromList,
  publishListing,
  relatedListings,
  resetFailed,
  runOnboarding,
  saveOnboardingSettings,
  setHeld,
  setOverrides,
  syncListingsFromSalsify,
  ungroupListing,
  verifyListing,
  type OnboardingDeps,
} from './pipeline';

const base = process.env.TEST_DATABASE_URL;

type P = Record<string, unknown>;
const ready = (id: string, extra: P = {}): P => ({
  'salsify:id': id,
  'Part Number': id,
  Brand: 'STEELMAN',
  'Item Name': { 'en-US': `Product ${id}` },
  'Product Description': { 'en-US': 'Description' },
  'JSP Category': 'Automotive Tools|Tire Shop',
  'eBay Price': '19.99',
  'eBay: Price Ready': 'Yes',
  'Available Inventory': '5',
  'Ship Method': 'UPS Ground',
  'Marketplace Image URLs': [`https://images.salsify.com/${id}.jpg`],
  ...extra,
});

function fakes() {
  const store = new Map<string, P>();
  const list = new Set<string>();
  const put = (p: P, onList = true) => {
    store.set(String(p['salsify:id']), p);
    if (onList) list.add(String(p['salsify:id']));
  };
  const added: ListingDraft[] = [];
  const aspectCalls: string[] = [];
  let nextItem = 400000000001;
  let failNext: Error | null = null;
  const deps = (db: Db): OnboardingDeps => ({
    db,
    listId: 's-list',
    salsify: {
      async *iterateProducts(opts) {
        expect(opts.filter).toBe("=list:'s-list'");
        yield [...list].map((id) => structuredClone(store.get(id)!));
      },
      getProduct: async (id) => structuredClone(store.get(id)!),
      updateProduct: async (id, props) => {
        store.set(id, { ...store.get(id)!, ...props });
        return {};
      },
    },
    trading: {
      verifyAddFixedPriceItem: async () => ({
        itemId: null,
        fees: { ListingFee: 0.35 },
        warnings: [],
      }),
      addFixedPriceItem: async (d) => {
        if (failNext) {
          const e = failNext;
          failNext = null;
          throw e;
        }
        added.push(d);
        return { itemId: String(nextItem++), fees: {}, warnings: [] };
      },
    },
    fetchAspects: async (categoryId, treeId) =>
      (aspectCalls.push(`${categoryId}@${treeId ?? '-'}`), categoryId === '999')
        ? [
            {
              name: 'Type',
              required: true,
              recommended: false,
              selectionOnly: false,
              multiValued: false,
              variationAllowed: false,
              values: [],
            },
          ]
        : [],
  });
  return { store, list, put, added, aspectCalls, deps, failWith: (e: Error) => (failNext = e) };
}

describe.skipIf(!base)('onboarding pipeline (integration)', () => {
  let db: Db;
  let close: () => Promise<void>;
  const f = fakes();
  let deps: OnboardingDeps;
  const listingOf = async (salsifyId: string) => {
    const [p] = await db
      .select()
      .from(onboardingProduct)
      .where(eq(onboardingProduct.salsifyId, salsifyId));
    if (!p?.listingId) return null;
    const [l] = await db
      .select()
      .from(onboardingListing)
      .where(eq(onboardingListing.id, p.listingId));
    return l ?? null;
  };

  beforeAll(async () => {
    const url = await freshTestDatabase(base!, 'onboarding');
    const c = createDb(url, { max: 2 });
    db = c.db;
    close = () => c.sql.end();
    deps = f.deps(db);
    await saveOnboardingSettings(db, {
      postalCode: '53186',
      returnPolicyId: 'R',
      paymentPolicyId: 'P',
      shippingPolicyByShipMethod: { 'UPS Ground': 'S' },
      categoryByJspCategory: { 'Automotive Tools|Tire Shop': '179466' },
    });
    f.put(ready('CRAYON'));
    f.put(ready('OLD', { 'Inventory Status': ['Discontinued'] }));
    f.put(
      {
        'salsify:id': 'GLOVE',
        'Item Name': { 'en-US': 'Operator Gloves' },
        Brand: '212 PERFORMANCE',
      },
      false,
    );
    for (const [sku, size] of [
      ['GLOVE-S', 'Small'],
      ['GLOVE-M', 'Medium'],
    ] as const)
      f.put({
        ...ready(sku, { 'Glove Size': size, 'salsify:parent_id': 'GLOVE' }),
        Brand: undefined,
      });
  });
  afterAll(async () => close?.());

  it('picks up the list: one single listing per listable product, skipping discontinued', async () => {
    const r = await pickupFromList(deps);
    expect(r).toMatchObject({ onList: 4, newListings: 3, skipped: 1 });
    const [old] = await db
      .select()
      .from(onboardingProduct)
      .where(eq(onboardingProduct.salsifyId, 'OLD'));
    expect(old!.skipReason).toContain('Discontinued');
    expect(old!.listingId).toBeNull();
    expect(old!.familyKey).toBe('OLD');
    const [s] = await db
      .select()
      .from(onboardingProduct)
      .where(eq(onboardingProduct.salsifyId, 'GLOVE-S'));
    expect(s!.familyKey).toBe('GLOVE');
  });

  it('maps listings; children inherit the brand from their parent', async () => {
    expect(await mapAll(deps)).toBe(3);
    const crayon = await listingOf('CRAYON');
    expect(crayon!.state).toBe('ready');
    const glove = await listingOf('GLOVE-S');
    expect(glove!.state).toBe('ready');
    expect((glove!.draft as ListingDraft).title).toBe('212 Performance Product GLOVE-S');
  });

  it('flags a SKU already live on eBay', async () => {
    await db
      .insert(ebayListing)
      .values({ itemId: '1', title: 'x', sku: null, variationSkus: ['CRAYON'] });
    await mapAll(deps);
    const crayon = await listingOf('CRAYON');
    expect(crayon!.state).toBe('error');
    expect(JSON.stringify(crayon!.problems)).toContain('CRAYON is already on eBay (item 1)');
    await db.delete(ebayListing);
    await mapAll(deps);
    expect((await listingOf('CRAYON'))!.state).toBe('ready');
  });

  it('checks required item specifics for the category, and overrides fix them', async () => {
    const id = (await listingOf('CRAYON'))!.id;
    await setOverrides(db, id, { categoryId: '999' });
    await mapAll(deps);
    let l = await listingOf('CRAYON');
    expect(l!.state).toBe('error');
    expect(l!.categorySource).toBe('override');
    await setOverrides(db, id, { categoryId: '999', itemSpecifics: { Type: ['Crayon'] } });
    await mapAll(deps);
    l = await listingOf('CRAYON');
    expect(l!.state).toBe('ready');
    await setOverrides(db, id, {});
    await mapAll(deps);
  });

  it('lists a product in an eBay Motors category through the eBay Motors site', async () => {
    await db.insert(ebayCategory).values({
      categoryId: '34998',
      name: 'Automotive Tools & Supplies',
      path: 'eBay Motors > Parts & Accessories > Automotive Tools & Supplies',
      leaf: true,
      level: 2,
      treeVersion: 'm1',
      treeId: '100',
    });
    const id = (await listingOf('CRAYON'))!.id;
    await setOverrides(db, id, { categoryId: '34998' });
    await mapAll(deps);
    const l = await listingOf('CRAYON');
    expect(l!.draft).toMatchObject({ categoryId: '34998', site: 'eBayMotors' });
    expect(f.aspectCalls).toContain('34998@100');
    await setOverrides(db, id, {});
    await mapAll(deps);
    expect((await listingOf('CRAYON'))!.draft).not.toHaveProperty('site');
    await db.delete(ebayCategory).where(eq(ebayCategory.categoryId, '34998'));
  });

  it('groups a family into one variation listing and splits it again', async () => {
    const id = await groupProducts(db, ['GLOVE-S', 'GLOVE-M']);
    await mapAll(deps);
    let l = await listingOf('GLOVE-S');
    expect(l!.id).toBe(id);
    expect(l!.kind).toBe('variation');
    expect(l!.state).toBe('ready');
    const d = l!.draft as ListingDraft;
    expect(d.title).toBe('212 Performance Operator Gloves');
    expect(d.variations!.axes).toEqual([{ name: 'Glove Size', values: ['Medium', 'Small'] }]);
    expect(await db.select().from(onboardingListing)).toHaveLength(2);

    const singles = await ungroupListing(db, id);
    expect(singles).toHaveLength(2);
    await groupProducts(db, ['GLOVE-S', 'GLOVE-M']);
    await mapAll(deps);
    l = await listingOf('GLOVE-M');
    expect(l!.state).toBe('ready');
  });

  it('syncs listings from Salsify again: fresh product data, then a new check', async () => {
    const listing = await listingOf('CRAYON');
    f.store.set('CRAYON', { ...f.store.get('CRAYON')!, 'Finish Type': 'Gloss' });
    const r = await syncListingsFromSalsify(deps, [listing!.id]);
    expect(r).toEqual({ products: 1, failed: [], listings: 1 });
    const [cached] = await db
      .select()
      .from(salsifyProduct)
      .where(eq(salsifyProduct.salsifyId, 'CRAYON'));
    expect((cached!.raw as P)['Finish Type']).toBe('Gloss');
    expect((await listingOf('CRAYON'))!.mappedAt!.getTime()).toBeGreaterThanOrEqual(
      listing!.mappedAt!.getTime(),
    );
  });

  it('dry-runs with eBay and records the result', async () => {
    const id = (await listingOf('CRAYON'))!.id;
    const r = await verifyListing(deps, id, null);
    expect(r).toEqual({ ok: true, fees: { ListingFee: 0.35 }, warnings: [], errors: [] });
    expect((await listingOf('CRAYON'))!.verifiedAt).not.toBeNull();
  });

  it('records an eBay rejection; the listing stays failed until reset', async () => {
    const id = (await listingOf('CRAYON'))!.id;
    f.failWith(
      new TradingApiError('x', 'AddFixedPriceItem', [
        { code: '21919303', message: 'Type is missing', severity: 'Error' },
      ]),
    );
    const out = await publishListing(deps, id, 7);
    expect(out).toEqual({ ok: false, error: '[21919303] Type is missing' });
    await mapAll(deps);
    expect((await listingOf('CRAYON'))!.state).toBe('failed');
    await resetFailed(db, id);
    await mapAll(deps);
    expect((await listingOf('CRAYON'))!.state).toBe('ready');
  });

  it('checks a rejected listing again once it is changed', async () => {
    const id = (await listingOf('CRAYON'))!.id;
    f.failWith(
      new TradingApiError('x', 'AddFixedPriceItem', [
        { code: '1', message: 'No', severity: 'Error' },
      ]),
    );
    await publishListing(deps, id, 7);
    expect((await listingOf('CRAYON'))!.state).toBe('failed');
    await setOverrides(db, id, { title: 'Steelman Tire Crayons, fixed' });
    await mapAll(deps);
    let l = await listingOf('CRAYON');
    expect(l!.state).toBe('ready');
    expect(l!.lastError).toBeNull();
    // Back as it was, ready to publish in the next test.
    await setOverrides(db, id, {});
    await mapAll(deps);
    l = await listingOf('CRAYON');
    expect(l!.state).toBe('ready');
  });

  it('publishes, writes back to Salsify and verifies it', async () => {
    const id = (await listingOf('CRAYON'))!.id;
    const out = await publishListing(deps, id, 7);
    expect(out).toEqual({ ok: true, itemId: '400000000001', writtenBack: true });
    const l = await listingOf('CRAYON');
    expect(l!.state).toBe('live');
    expect(l!.publishedByUserId).toBe(7);
    expect(f.added[0]!.uuid).toMatch(/^[0-9a-f]{32}$/);
    expect(f.added[0]!.quantity).toBe(5);
    expect(f.store.get('CRAYON')).toMatchObject({
      'eBay ID': '400000000001',
      'eBay Status': 'Active',
      'eBay URL': 'https://www.ebay.com/itm/400000000001',
    });
    // Publishing again is refused.
    expect((await publishListing(deps, id, 7)).ok).toBe(false);
    // On the next pickup the product has an eBay ID, but its live listing is kept.
    await pickupFromList(deps);
    expect((await listingOf('CRAYON'))!.state).toBe('live');
    const actions = (await db.select().from(auditEvent)).map((a) => a.action);
    expect(actions).toEqual(
      expect.arrayContaining([
        'onboarding.publish',
        'onboarding.writeback',
        'onboarding.publish_failed',
      ]),
    );
  });

  it('recovers the item ID when eBay reports the UUID was already used', async () => {
    f.put(ready('LOST'));
    await pickupFromList(deps);
    await mapAll(deps);
    const id = (await listingOf('LOST'))!.id;
    f.failWith(
      new TradingApiError('x', 'AddFixedPriceItem', [
        {
          code: '488',
          message: 'Duplicate UUID used. Item ID 400000000099 was listed with it.',
          severity: 'Error',
        },
      ]),
    );
    expect(await publishListing(deps, id, null)).toEqual({
      ok: true,
      itemId: '400000000099',
      writtenBack: true,
    });
  });

  it('auto-publishes ready listings, but never held ones', async () => {
    const glove = (await listingOf('GLOVE-S'))!;
    await setHeld(db, glove.id, true);
    expect((await runOnboarding(deps)).autoPublished).toBe(0); // auto-publish is off
    await saveOnboardingSettings(db, { autoPublish: true });
    expect((await getOnboardingSettings(db)).autoPublish).toBe(true);
    expect((await runOnboarding(deps)).autoPublished).toBe(0); // held
    await setHeld(db, glove.id, false);
    const r = await runOnboarding(deps);
    expect(r.autoPublished).toBe(1);
    const l = await listingOf('GLOVE-S');
    expect(l!.state).toBe('live');
    expect(l!.publishedByUserId).toBeNull();
    expect(f.store.get('GLOVE-M')!['eBay ID']).toBe(l!.ebayItemId);
    expect(f.added.at(-1)!.variations!.items.map((i) => i.sku)).toEqual(['GLOVE-M', 'GLOVE-S']);
  });

  it('drops unpublished listings whose products leave the list', async () => {
    f.put(ready('GONE'));
    await pickupFromList(deps);
    expect(await listingOf('GONE')).not.toBeNull();
    f.list.delete('GONE');
    const r = await pickupFromList(deps);
    expect(r.removed).toBe(1);
    expect(await listingOf('GONE')).toBeNull();
  });
});

describe.skipIf(!base)('onboarding description and ship-from (integration)', () => {
  let db: Db;
  let close: () => Promise<void>;
  const f = fakes();
  afterAll(async () => close?.());

  it('links related products that are live on eBay and ships from the fullest warehouse', async () => {
    const url = await freshTestDatabase(base!, 'onboarding_desc');
    const c = createDb(url, { max: 2 });
    db = c.db;
    close = () => c.sql.end();
    await saveOnboardingSettings(db, {
      postalCode: '53186',
      location: 'Waukesha, WI',
      returnPolicyId: 'R',
      paymentPolicyId: 'P',
      shippingPolicyByShipMethod: { 'UPS Ground': 'S' },
      categoryByJspCategory: { 'Automotive Tools|Tire Shop': '179466' },
      shipFromSites: {
        '0': { postalCode: '53186', location: 'Waukesha, WI' },
        '1': { postalCode: '89115', location: 'Las Vegas, NV' },
      },
    });
    // RACK is live on eBay; ENDED's listing has ended; NOPE was never listed.
    await db.insert(salsifyProduct).values([
      { salsifyId: 'RACK', raw: { 'salsify:id': 'RACK', 'eBay ID': ' 111 ' } },
      { salsifyId: 'ENDED', raw: { 'salsify:id': 'ENDED', 'eBay ID': '222' } },
      { salsifyId: 'NOPE', raw: { 'salsify:id': 'NOPE' } },
    ]);
    await db.insert(ebayListing).values([
      { itemId: '111', title: 'Steel Rack', active: true },
      { itemId: '222', title: 'Old Rack', active: false },
    ]);
    expect([...(await relatedListings(db, ['RACK', 'ENDED', 'NOPE']))]).toEqual([
      ['RACK', { title: 'Steel Rack', url: 'https://www.ebay.com/itm/111' }],
    ]);

    const asked: string[][] = [];
    let siteStock: Record<string, number> = { '0': 2, '1': 9 };
    let free: number | null = 6;
    let broken = false;
    const deps: OnboardingDeps = {
      ...f.deps(db),
      inventory: {
        async stock(products, sites) {
          if (broken) throw new Error('connect ETIMEDOUT');
          asked.push(sites);
          if (free === null) return new Map();
          return new Map(
            products.map((p) => [
              p.toUpperCase(),
              {
                free: free!,
                sites: Object.entries(siteStock).map(([site, available]) => ({ site, available })),
              },
            ]),
          );
        },
      },
    };
    f.put(ready('shelf', { 'Related Items': ['RACK', 'ENDED', 'NOPE'] }));
    await pickupFromList(deps);
    await mapAll(deps);
    const latest = async () => (await db.select().from(onboardingListing))[0]!;
    let l = await latest();
    let draft = l.draft as ListingDraft;
    expect(asked[0]).toEqual(['0', '1']);
    expect(draft.location).toMatchObject({ postalCode: '89115', location: 'Las Vegas, NV' });
    expect(draft.quantity).toBe(6); // free stock, not Salsify's Available Inventory (5)
    expect(draft.descriptionHtml).toContain(
      '<u><ul><LI><a href="https://www.ebay.com/itm/111">Steel Rack</a></LI></ul></u>',
    );
    expect(l.state).toBe('ready');

    // No stock at any listed site: the Settings location, with a warning.
    siteStock = { '0': 0, '1': -1 };
    await mapAll(deps);
    l = await latest();
    expect((l.draft as ListingDraft).location?.postalCode).toBe('53186');
    expect(JSON.stringify(l.problems)).toContain('No warehouse site has stock');
    expect(l.state).toBe('ready');

    // Not in the inventory database, or the database is down: the listing waits.
    free = null;
    await mapAll(deps);
    l = await latest();
    expect(JSON.stringify(l.problems)).toContain('Not in the inventory database');
    expect(l.state).toBe('error');
    free = 6;
    broken = true;
    await mapAll(deps);
    l = await latest();
    expect(JSON.stringify(l.problems)).toContain('Could not read the inventory database');
    expect(l.state).toBe('error');
    broken = false;
    await mapAll(deps);
    draft = (await latest()).draft as ListingDraft;
    expect((await latest()).state).toBe('ready');
    expect(draft.quantity).toBe(6);
  });
});
