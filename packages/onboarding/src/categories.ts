import { and, asc, eq, ilike, inArray, sql } from 'drizzle-orm';
import { ebayCategory, ebayCategoryAspects, ebayListing, salsifyProduct, type Db } from '@emp/db';
import { MOTORS_MARKETPLACE, type CategoryAspect, type EbayCategory } from '@emp/ebay';
import { F } from '@emp/salsify';
import { list, type Raw } from './map';

export const US_TREE_ID = '0';
/** Shown before the paths of eBay Motors categories, so they can be told apart. */
export const MOTORS_PATH_PREFIX = 'eBay Motors > ';

export interface CategoryTree {
  /** '0' for eBay US; eBay Motors' tree ID for its categories. */
  treeId?: string;
  version: string;
  categories: EbayCategory[];
}

/** Replace the stored category trees (eBay US, and eBay Motors) with fresh copies from eBay. */
export async function storeCategoryTree(
  db: Db,
  trees: CategoryTree | CategoryTree[],
): Promise<number> {
  const list = Array.isArray(trees) ? trees : [trees];
  if (!list[0]?.categories.length) throw new Error('eBay returned an empty category tree');
  const now = new Date();
  let count = 0;
  await db.transaction(async (tx) => {
    await tx.delete(ebayCategory);
    for (const tree of list) {
      const treeId = tree.treeId ?? US_TREE_ID;
      const prefix = treeId === US_TREE_ID ? '' : MOTORS_PATH_PREFIX;
      for (let i = 0; i < tree.categories.length; i += 1000) {
        const done = await tx
          .insert(ebayCategory)
          .values(
            tree.categories.slice(i, i + 1000).map((c) => ({
              ...c,
              path: prefix && !c.path.startsWith('eBay Motors') ? prefix + c.path : c.path,
              treeVersion: tree.version,
              treeId,
              updatedAt: now,
            })),
          )
          // A category in both trees is kept as the US one.
          .onConflictDoNothing()
          .returning({ id: ebayCategory.categoryId });
        count += done.length;
      }
    }
  });
  return count;
}

/** Load eBay US's category tree and eBay Motors' (if eBay Motors' can't be read, the note says why). */
export async function fetchCategoryTrees(taxonomy: {
  categories(treeId?: string): Promise<{ version: string; categories: EbayCategory[] }>;
  defaultTreeId(marketplaceId: string): Promise<string>;
}): Promise<{ trees: CategoryTree[]; motorsError: string | null }> {
  const us = { treeId: US_TREE_ID, ...(await taxonomy.categories(US_TREE_ID)) };
  try {
    const motorsId = await taxonomy.defaultTreeId(MOTORS_MARKETPLACE);
    if (motorsId === US_TREE_ID) return { trees: [us], motorsError: null };
    return {
      trees: [us, { treeId: motorsId, ...(await taxonomy.categories(motorsId)) }],
      motorsError: null,
    };
  } catch (e) {
    return { trees: [us], motorsError: e instanceof Error ? e.message : String(e) };
  }
}

/** The stored category trees other than eBay US's (eBay Motors'), for suggestions. */
export async function otherCategoryTrees(db: Db): Promise<string[]> {
  const rows = await db
    .selectDistinct({ treeId: ebayCategory.treeId })
    .from(ebayCategory)
    .where(sql`${ebayCategory.treeId} <> ${US_TREE_ID}`);
  return rows.map((r) => r.treeId);
}

/** The category tree a category is in ('0' = eBay US), or null when it isn't stored. */
export async function categoryTreeOf(db: Db, categoryId: string): Promise<string | null> {
  const [row] = await db
    .select({ treeId: ebayCategory.treeId })
    .from(ebayCategory)
    .where(eq(ebayCategory.categoryId, categoryId));
  return row?.treeId ?? null;
}

export async function categoryTreeInfo(db: Db) {
  const [row] = await db
    .select({
      count: sql<number>`count(*)::int`,
      version: sql<string | null>`max(${ebayCategory.treeVersion})`,
      updatedAt: sql<Date | null>`max(${ebayCategory.updatedAt})`,
    })
    .from(ebayCategory);
  return {
    count: row?.count ?? 0,
    version: row?.version ?? null,
    updatedAt: row?.updatedAt ? new Date(row.updatedAt) : null,
  };
}

export interface CategoryHit {
  categoryId: string;
  name: string;
  path: string;
  leaf: boolean;
}

/** Leaf categories whose path contains every word of the query (or whose number is the query). */
export async function searchCategories(db: Db, q: string, limit = 20): Promise<CategoryHit[]> {
  const query = q.trim();
  if (!query) return [];
  const cols = {
    categoryId: ebayCategory.categoryId,
    name: ebayCategory.name,
    path: ebayCategory.path,
    leaf: ebayCategory.leaf,
  };
  if (/^\d+$/.test(query))
    return db.select(cols).from(ebayCategory).where(eq(ebayCategory.categoryId, query));
  const words = query.split(/\s+/).filter(Boolean).slice(0, 6);
  const escape = (w: string) => w.replace(/[\\%_]/g, (m) => `\\${m}`);
  return (
    db
      .select(cols)
      .from(ebayCategory)
      .where(
        and(
          eq(ebayCategory.leaf, true),
          ...words.map((w) => ilike(ebayCategory.path, `%${escape(w)}%`)),
        ),
      )
      // Matches in the category's own name first, then shorter paths.
      .orderBy(
        sql`(${ebayCategory.name} ilike ${`%${escape(words[0]!)}%`}) desc`,
        sql`length(${ebayCategory.path})`,
        asc(ebayCategory.path),
      )
      .limit(limit)
  );
}

/** Name and path for category numbers (unknown ones are left out). */
export async function categoryDetails(db: Db, ids: string[]): Promise<Map<string, CategoryHit>> {
  const unique = [...new Set(ids.filter(Boolean))];
  if (!unique.length) return new Map();
  const rows = await db
    .select({
      categoryId: ebayCategory.categoryId,
      name: ebayCategory.name,
      path: ebayCategory.path,
      leaf: ebayCategory.leaf,
    })
    .from(ebayCategory)
    .where(inArray(ebayCategory.categoryId, unique));
  return new Map(rows.map((r) => [r.categoryId, r]));
}

/**
 * Category numbers that are not leaf categories or that eBay does not have, among `ids`.
 * Returns nothing when the tree has not been loaded yet (nothing to check against).
 */
export async function invalidCategories(db: Db, ids: string[]): Promise<string[]> {
  if (!ids.length || (await categoryTreeInfo(db)).count === 0) return [];
  const known = await categoryDetails(db, ids);
  return [...new Set(ids)].filter((id) => !known.get(id)?.leaf);
}

export interface UsedCategory {
  categoryId: string;
  listings: number;
}

/**
 * For each JSP Category, the eBay categories your live listings of products in it use, most used
 * first. Built from Salsify products with an eBay ID and the nightly eBay listing sync.
 */
export async function categoriesUsedByJspCategory(db: Db): Promise<Map<string, UsedCategory[]>> {
  const listings = await db
    .select({ itemId: ebayListing.itemId, categoryId: ebayListing.categoryId })
    .from(ebayListing)
    .where(and(eq(ebayListing.active, true), sql`${ebayListing.categoryId} is not null`));
  const categoryOfItem = new Map(listings.map((l) => [l.itemId, l.categoryId!]));
  if (!categoryOfItem.size) return new Map();

  const products = await db
    .select({
      ebayId: sql<string | null>`${salsifyProduct.raw}->>${F.ebayId}`,
      jsp: sql<unknown>`${salsifyProduct.raw}->${F.jspCategory}`,
    })
    .from(salsifyProduct)
    .where(sql`${salsifyProduct.raw} ? ${F.ebayId}`);

  const counts = new Map<string, Map<string, number>>();
  for (const p of products) {
    const cat = p.ebayId ? categoryOfItem.get(p.ebayId.trim()) : undefined;
    if (!cat) continue;
    for (const path of list({ [F.jspCategory]: p.jsp } as Raw, F.jspCategory)) {
      // Count the category for the path and each of its parents, so broader entries get hints too.
      const parts = path.split('|').map((x) => x.trim());
      for (let n = parts.length; n > 0; n--) {
        const key = parts.slice(0, n).join('|');
        const m = counts.get(key) ?? new Map<string, number>();
        m.set(cat, (m.get(cat) ?? 0) + 1);
        counts.set(key, m);
      }
    }
  }
  return new Map(
    [...counts].map(([key, m]) => [
      key,
      [...m]
        .sort((a, b) => b[1] - a[1])
        .map(([categoryId, listings]) => ({ categoryId, listings })),
    ]),
  );
}

/**
 * eBay's item specifics for a category, as last fetched while checking a listing (cached for the
 * pipeline), or null if no listing in the category has been checked yet.
 */
export async function cachedCategoryAspects(
  db: Db,
  categoryId: string,
): Promise<CategoryAspect[] | null> {
  if (!categoryId) return null;
  const [row] = await db
    .select({ aspects: ebayCategoryAspects.aspects })
    .from(ebayCategoryAspects)
    .where(eq(ebayCategoryAspects.categoryId, categoryId));
  return row ? (row.aspects as CategoryAspect[]) : null;
}
