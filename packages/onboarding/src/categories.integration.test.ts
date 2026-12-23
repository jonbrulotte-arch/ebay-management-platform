/** eBay category tree storage, search and suggestions (TEST_DATABASE_URL). */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, ebayListing, salsifyProduct, type Db } from '@emp/db';
import { freshTestDatabase } from '@emp/db/testing';
import {
  categoryTreeOf,
  otherCategoryTrees,
  fetchCategoryTrees,
  categoriesUsedByJspCategory,
  categoryDetails,
  categoryTreeInfo,
  invalidCategories,
  searchCategories,
  storeCategoryTree,
} from './categories';

const base = process.env.TEST_DATABASE_URL;

const cat = (categoryId: string, path: string, leaf = true, parentId: string | null = null) => ({
  categoryId,
  name: path.split(' > ').at(-1)!,
  path,
  parentId,
  leaf,
  level: path.split(' > ').length,
});

describe.skipIf(!base)('eBay categories (integration)', () => {
  let db: Db;
  let close: () => Promise<void>;

  beforeAll(async () => {
    const c = createDb(await freshTestDatabase(base!, 'categories'), { max: 2 });
    db = c.db;
    close = () => c.sql.end();
  });
  afterAll(async () => close?.());

  it('stores the tree and replaces it on refresh', async () => {
    expect(await invalidCategories(db, ['1'])).toEqual([]); // nothing to check against yet
    await storeCategoryTree(db, { version: '1', categories: [cat('9', 'Old')] });
    await storeCategoryTree(db, {
      version: '2',
      categories: [
        cat('6000', 'eBay Motors', false),
        cat('34998', 'eBay Motors > Tools & Supplies', false, '6000'),
        cat('179466', 'eBay Motors > Tools & Supplies > Tire Repair Kits & Tools', true, '34998'),
        cat('43990', 'eBay Motors > Tools & Supplies > Hand Tools', true, '34998'),
        cat('42230', 'Home & Garden > Tools & Workshop Equipment > Hand Tools > Pickup Tools'),
      ],
    });
    expect(await categoryTreeInfo(db)).toMatchObject({ count: 5, version: '2' });
  });

  it('searches leaf categories by every word, or by number', async () => {
    expect((await searchCategories(db, 'tire repair')).map((c) => c.categoryId)).toEqual([
      '179466',
    ]);
    expect((await searchCategories(db, 'hand tools')).map((c) => c.categoryId)).toEqual([
      '43990',
      '42230',
    ]);
    expect((await searchCategories(db, 'tools & supplies')).every((c) => c.leaf)).toBe(true);
    expect((await searchCategories(db, '42230'))[0]!.name).toBe('Pickup Tools');
    expect(await searchCategories(db, '100%')).toEqual([]);
  });

  it('flags category numbers that cannot hold listings', async () => {
    expect(await invalidCategories(db, ['179466', '34998', '999'])).toEqual(['34998', '999']);
    expect((await categoryDetails(db, ['179466'])).get('179466')!.path).toContain('Tire Repair');
  });

  it('suggests the eBay categories live listings use for each JSP Category', async () => {
    const product = (id: string, ebayId: string, jsp: unknown) => ({
      salsifyId: id,
      raw: { 'salsify:id': id, 'eBay ID': ebayId, 'JSP Category': jsp },
    });
    await db
      .insert(salsifyProduct)
      .values([
        product('A', '1', 'Automotive Tools|Tire Shop|Tire Repair'),
        product('B', '2', ['Automotive Tools|Tire Shop|Tire Repair', 'Hand Tools']),
        product('C', '3', 'Automotive Tools|Tire Shop|Valve Stems'),
      ]);
    await db.insert(ebayListing).values([
      { itemId: '1', title: 'a', categoryId: '179466' },
      { itemId: '2', title: 'b', categoryId: '179466' },
      { itemId: '3', title: 'c', categoryId: '43990' },
    ]);
    const used = await categoriesUsedByJspCategory(db);
    expect(used.get('Automotive Tools|Tire Shop|Tire Repair')).toEqual([
      { categoryId: '179466', listings: 2 },
    ]);
    expect(used.get('Automotive Tools|Tire Shop')).toEqual([
      { categoryId: '179466', listings: 2 },
      { categoryId: '43990', listings: 1 },
    ]);
    expect(used.get('Hand Tools')).toEqual([{ categoryId: '179466', listings: 1 }]);
  });

  it('stores eBay Motors categories from their own tree, marked and prefixed', async () => {
    const taxonomy = {
      defaultTreeId: async (m: string) => (m === 'EBAY_MOTORS_US' ? '100' : '0'),
      categories: async (treeId?: string) =>
        treeId === '100'
          ? {
              version: 'm1',
              categories: [
                cat('6028', 'Parts & Accessories', false),
                cat('34998', 'Parts & Accessories > Automotive Tools & Supplies', true, '6028'),
              ],
            }
          : { version: 'u1', categories: [cat('42230', 'Home & Garden > Hand Tools')] },
    };
    const { trees, motorsError } = await fetchCategoryTrees(taxonomy);
    expect(motorsError).toBeNull();
    expect(await storeCategoryTree(db, trees)).toBe(3);
    expect(await categoryTreeOf(db, '34998')).toBe('100');
    expect(await categoryTreeOf(db, '42230')).toBe('0');
    expect(await categoryTreeOf(db, '1')).toBeNull();
    expect(await otherCategoryTrees(db)).toEqual(['100']);
    expect((await searchCategories(db, 'automotive tools'))[0]).toMatchObject({
      categoryId: '34998',
      path: 'eBay Motors > Parts & Accessories > Automotive Tools & Supplies',
    });
    // If eBay Motors' tree can't be read, the US one is still loaded.
    const failing = { ...taxonomy, defaultTreeId: async () => Promise.reject(new Error('down')) };
    expect(await fetchCategoryTrees(failing)).toMatchObject({ motorsError: 'down' });
  });
});
