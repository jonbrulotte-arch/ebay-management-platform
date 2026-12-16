import { asc, desc, eq, isNotNull, sql } from 'drizzle-orm';
import { onboardingListing, onboardingProduct, salsifyProduct, type Db } from '@emp/db';
import type { ListingDraft } from '@emp/ebay';
import { F } from '@emp/salsify';
import {
  shipMethodFor,
  list,
  withInheritance,
  type ListingOverrides,
  type Problem,
  type Raw,
} from './map';
import { loadRaw, type ListingState, type VerifyResult } from './pipeline';

export interface BoardMember {
  salsifyId: string;
  partNumber: string | null;
  parentId: string | null;
  familyKey: string;
}

export interface BoardListing {
  id: number;
  kind: 'single' | 'variation';
  state: ListingState;
  title: string;
  problems: Problem[];
  draft: ListingDraft | null;
  overrides: ListingOverrides;
  categorySource: string | null;
  verifiedAt: Date | null;
  verifyResult: VerifyResult | null;
  ebayItemId: string | null;
  publishedAt: Date | null;
  publishedByUserId: number | null;
  writtenBackAt: Date | null;
  lastError: string | null;
  mappedAt: Date | null;
  updatedAt: Date;
  members: BoardMember[];
}

function toBoard(row: typeof onboardingListing.$inferSelect, members: BoardMember[]): BoardListing {
  return {
    id: row.id,
    kind: row.kind as BoardListing['kind'],
    state: row.state as ListingState,
    title: row.title,
    problems: (row.problems ?? []) as Problem[],
    draft: (row.draft ?? null) as ListingDraft | null,
    overrides: (row.overrides ?? {}) as ListingOverrides,
    categorySource: row.categorySource,
    verifiedAt: row.verifiedAt,
    verifyResult: (row.verifyResult ?? null) as VerifyResult | null,
    ebayItemId: row.ebayItemId,
    publishedAt: row.publishedAt,
    publishedByUserId: row.publishedByUserId,
    writtenBackAt: row.writtenBackAt,
    lastError: row.lastError,
    mappedAt: row.mappedAt,
    updatedAt: row.updatedAt,
    members,
  };
}

const memberCols = {
  salsifyId: onboardingProduct.salsifyId,
  partNumber: onboardingProduct.partNumber,
  parentId: onboardingProduct.parentId,
  familyKey: onboardingProduct.familyKey,
  listingId: onboardingProduct.listingId,
};

/** Compare SKUs ascending, numbers within them by value (41590-2 before 41590-10). */
export const compareSku = (a: string, b: string) =>
  a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' });

const skuOf = (m: { partNumber: string | null; salsifyId: string }) => m.partNumber ?? m.salsifyId;

/** Every listing on the board with its products, by SKU ascending (a listing by its first SKU). */
export async function boardListings(db: Db): Promise<BoardListing[]> {
  const rows = await db.select().from(onboardingListing).orderBy(desc(onboardingListing.updatedAt));
  const members = await db
    .select(memberCols)
    .from(onboardingProduct)
    .where(isNotNull(onboardingProduct.listingId))
    .orderBy(asc(onboardingProduct.partNumber));
  const byListing = new Map<number, BoardMember[]>();
  for (const { listingId, ...m } of members) {
    const arr = byListing.get(listingId!) ?? [];
    arr.push(m);
    byListing.set(listingId!, arr);
  }
  const first = (l: BoardListing) => (l.members[0] ? skuOf(l.members[0]) : '');
  return rows
    .map((r) =>
      toBoard(
        r,
        (byListing.get(r.id) ?? []).sort((x, y) => compareSku(skuOf(x), skuOf(y))),
      ),
    )
    .sort((x, y) => compareSku(first(x), first(y)));
}

export async function boardListing(db: Db, id: number): Promise<BoardListing | null> {
  const [row] = await db.select().from(onboardingListing).where(eq(onboardingListing.id, id));
  if (!row) return null;
  const members = await db
    .select(memberCols)
    .from(onboardingProduct)
    .where(eq(onboardingProduct.listingId, id))
    .orderBy(asc(onboardingProduct.partNumber));
  return toBoard(
    row,
    members.map(({ listingId: _l, ...m }) => m).sort((x, y) => compareSku(skuOf(x), skuOf(y))),
  );
}

/** Products on the list that are not being listed, with the reason. */
export async function skippedProducts(db: Db) {
  return db
    .select({
      salsifyId: onboardingProduct.salsifyId,
      partNumber: onboardingProduct.partNumber,
      skipReason: onboardingProduct.skipReason,
      lastSeenAt: onboardingProduct.lastSeenAt,
    })
    .from(onboardingProduct)
    .where(sql`${onboardingProduct.onList} and ${onboardingProduct.skipReason} is not null`)
    .then((rows) => rows.sort((x, y) => compareSku(skuOf(x), skuOf(y))));
}

/**
 * Values seen on the list's products, for the settings page: ship methods and JSP Category paths,
 * with how many products use each.
 */
export async function onboardingVocabulary(db: Db) {
  const rows = await db
    .select({ raw: salsifyProduct.raw })
    .from(onboardingProduct)
    .innerJoin(salsifyProduct, eq(salsifyProduct.salsifyId, onboardingProduct.salsifyId))
    .where(eq(onboardingProduct.onList, true));
  const shipMethods = new Map<string, number>();
  const jspCategories = new Map<string, number>();
  const samples = new Map<string, string>();
  for (const { raw } of rows) {
    const r = raw as Raw;
    const m = shipMethodFor(r);
    if (m) shipMethods.set(m, (shipMethods.get(m) ?? 0) + 1);
    if (!list(r, F.ebayCategoryNumber).length)
      for (const c of list(r, F.jspCategory)) {
        jspCategories.set(c, (jspCategories.get(c) ?? 0) + 1);
        const name = list(r, F.itemName)[0];
        if (name && !samples.has(c)) samples.set(c, name);
      }
  }
  const sorted = (m: Map<string, number>) =>
    [...m]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([value, count]) => ({ value, count }));
  return {
    shipMethods: sorted(shipMethods),
    jspCategoriesWithoutEbayCategory: sorted(jspCategories).map((c) => ({
      ...c,
      sampleName: samples.get(c.value) ?? null,
    })),
  };
}

/**
 * JSP Category paths of each listing's products (inherited from Salsify parents), for filtering
 * the board. Listing ID → paths.
 */
export async function jspCategoriesByListing(
  db: Db,
  listings: Pick<BoardListing, 'id' | 'members'>[],
): Promise<Map<number, string[]>> {
  const raws = await loadRaw(
    db,
    listings.flatMap((l) => l.members.map((m) => m.salsifyId)),
  );
  const out = new Map<number, string[]>();
  for (const l of listings) {
    const paths = new Set<string>();
    for (const m of l.members) {
      const raw = raws.get(m.salsifyId);
      if (!raw) continue;
      for (const p of list(
        withInheritance(raw, (id) => raws.get(id)),
        F.jspCategory,
      ))
        paths.add(
          p
            .split('|')
            .map((x) => x.trim())
            .join('|'),
        );
    }
    out.set(l.id, [...paths].sort());
  }
  return out;
}
