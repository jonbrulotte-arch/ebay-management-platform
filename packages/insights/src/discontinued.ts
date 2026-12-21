/**
 * Ending discontinued listings. A daily job lists the live listings whose products are
 * discontinued in Salsify, with their free warehouse stock; someone ticks the ones with no stock
 * and ends them on eBay (EndItems, reason "no longer available").
 */
import { and, count, desc, eq, inArray, ne, notInArray } from 'drizzle-orm';
import { audit } from '@emp/auth';
import { reconcile, type LiveListing } from '@emp/core';
import { discontinuedListing, ebayListing, salsifyProduct, type Db } from '@emp/db';
import type { TradingClient } from '@emp/ebay';
import { syncAlerts } from '@emp/ops';
import { normalizeProduct, type RawProduct } from '@emp/salsify';

export type DiscontinuedRow = typeof discontinuedListing.$inferSelect;
export const DISCONTINUED_STATUSES = ['ready', 'in-stock', 'cannot-end', 'ended'] as const;
export type DiscontinuedStatus = (typeof DISCONTINUED_STATUSES)[number];

/** The warehouse stock reader (@emp/inventory); keys are upper-cased part numbers. */
export interface StockReader {
  stock(partNumbers: string[], sites: string[]): Promise<Map<string, { free: number }>>;
}

export interface DiscontinuedDeps {
  db: Db;
  inventory: StockReader | null;
  now?: () => Date;
}

/** The status of one listing. Exported for tests. */
export function classify(
  listing: { variationSkus: string[] },
  partNumbers: string[],
  freeStock: number | null,
): { status: DiscontinuedStatus; note: string | null } {
  const parts = new Set(partNumbers.map((p) => p.toLowerCase()));
  if (listing.variationSkus.length) {
    const done = listing.variationSkus.filter((s) => parts.has(s.toLowerCase())).length;
    if (done < listing.variationSkus.length)
      return {
        status: 'cannot-end',
        note: `Only ${done} of ${listing.variationSkus.length} variations are discontinued: end those variations in Seller Hub.`,
      };
  }
  if (!partNumbers.length)
    return { status: 'cannot-end', note: 'No part number in Salsify, so stock can’t be checked.' };
  if (freeStock === null)
    return {
      status: 'cannot-end',
      note: 'Warehouse stock can’t be read (the inventory database isn’t set up).',
    };
  if (freeStock > 0) return { status: 'in-stock', note: `${freeStock} in stock: selling through.` };
  return { status: 'ready', note: null };
}

/** Daily, after the Salsify ↔ eBay check: rebuild the list. */
export async function refreshDiscontinued(deps: DiscontinuedDeps) {
  const now = deps.now?.() ?? new Date();
  const products = (await deps.db.select({ raw: salsifyProduct.raw }).from(salsifyProduct)).map(
    (r) => normalizeProduct(r.raw as RawProduct),
  );
  const live = await deps.db.select().from(ebayListing).where(eq(ebayListing.active, true));
  const listings: LiveListing[] = live.map((l) => ({
    itemId: l.itemId,
    sku: l.sku,
    variationSkus: l.variationSkus,
    title: l.title,
    price: l.price === null ? null : Number(l.price),
    currency: l.currency,
    quantityAvailable: l.quantityAvailable,
    categoryId: l.categoryId,
  }));
  const byId = new Map(products.map((p) => [p.salsifyId, p]));
  const flagged = new Map<string, Set<string>>();
  for (const i of reconcile(products, listings).issues) {
    if (i.type !== 'DISCONTINUED_BUT_LIVE' || !i.ebayItemId || !i.salsifyId) continue;
    const parts = flagged.get(i.ebayItemId) ?? new Set<string>();
    const pn = byId.get(i.salsifyId)?.partNumber;
    if (pn) parts.add(pn);
    flagged.set(i.ebayItemId, parts);
  }
  const allParts = [...new Set([...flagged.values()].flatMap((s) => [...s]))];
  const stock = deps.inventory && allParts.length ? await deps.inventory.stock(allParts, []) : null;
  const liveById = new Map(live.map((l) => [l.itemId, l]));
  const counts: Record<string, number> = { ready: 0, 'in-stock': 0, 'cannot-end': 0 };
  for (const [itemId, partSet] of flagged) {
    const l = liveById.get(itemId)!;
    const parts = [...partSet].sort();
    const free = stock
      ? parts.reduce((a, p) => a + Math.max(0, stock.get(p.toUpperCase())?.free ?? 0), 0)
      : null;
    const { status, note } = classify(l, parts, free);
    counts[status] = (counts[status] ?? 0) + 1;
    const set = {
      sku: l.sku,
      title: l.title,
      partNumbers: parts,
      ebayQuantity: l.quantityAvailable,
      freeStock: free,
      status,
      note,
      checkedAt: now,
      endedAt: null,
      endedBy: null,
    };
    await deps.db
      .insert(discontinuedListing)
      .values({ itemId, ...set, firstSeenAt: now })
      .onConflictDoUpdate({ target: discontinuedListing.itemId, set });
  }
  // No longer discontinued, or no longer live: off the list (ended ones stay as history).
  const current = [...flagged.keys()];
  await deps.db
    .delete(discontinuedListing)
    .where(
      and(
        ne(discontinuedListing.status, 'ended'),
        current.length ? notInArray(discontinuedListing.itemId, current) : undefined,
      ),
    );
  await syncDiscontinuedAlert(deps.db, now);
  return counts;
}

/** One alert while listings are waiting to be ended. */
export async function syncDiscontinuedAlert(db: Db, now = new Date()) {
  const [r] = await db
    .select({ n: count() })
    .from(discontinuedListing)
    .where(eq(discontinuedListing.status, 'ready'));
  const n = r?.n ?? 0;
  await syncAlerts(
    db,
    'discontinued:',
    n
      ? [
          {
            key: 'discontinued:ready',
            category: 'discontinued',
            severity: 'warning',
            title: `${n} discontinued listing${n === 1 ? ' is' : 's are'} out of stock and ready to end`,
            link: '/listings/discontinued',
          },
        ]
      : [],
    now,
  );
}

export async function listDiscontinued(db: Db, status: DiscontinuedStatus) {
  return db
    .select()
    .from(discontinuedListing)
    .where(eq(discontinuedListing.status, status))
    .orderBy(
      status === 'ended' ? desc(discontinuedListing.endedAt) : discontinuedListing.sku,
      discontinuedListing.itemId,
    )
    .limit(status === 'ended' ? 300 : 2000);
}

export async function discontinuedCounts(db: Db): Promise<Record<DiscontinuedStatus, number>> {
  const rows = await db
    .select({ status: discontinuedListing.status, n: count() })
    .from(discontinuedListing)
    .groupBy(discontinuedListing.status);
  const out = { ready: 0, 'in-stock': 0, 'cannot-end': 0, ended: 0 };
  for (const r of rows) if (r.status in out) out[r.status as DiscontinuedStatus] = r.n;
  return out;
}

export interface EndDeps {
  db: Db;
  trading: Pick<TradingClient, 'endItems'>;
  now?: () => Date;
}

/** End the ticked listings that are still ready, 10 per EndItems call, and log it. */
export async function endDiscontinued(deps: EndDeps, itemIds: string[], userId: number) {
  const now = deps.now?.() ?? new Date();
  const ids = [...new Set(itemIds)];
  const ready = ids.length
    ? await deps.db
        .select()
        .from(discontinuedListing)
        .where(
          and(inArray(discontinuedListing.itemId, ids), eq(discontinuedListing.status, 'ready')),
        )
    : [];
  const ended: string[] = [];
  const failed: { itemId: string; error: string }[] = [];
  for (let i = 0; i < ready.length; i += 10) {
    const batch = ready.slice(i, i + 10).map((r) => r.itemId);
    let results: { itemId: string; ended: boolean; error: string | null }[];
    try {
      results = await deps.trading.endItems(
        batch.map((itemId) => ({ itemId, reason: 'NotAvailable' as const })),
      );
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      results = batch.map((itemId) => ({ itemId, ended: false, error }));
    }
    for (const r of results) {
      if (r.ended) {
        ended.push(r.itemId);
        await deps.db
          .update(discontinuedListing)
          .set({ status: 'ended', endedAt: now, endedBy: userId, note: null })
          .where(eq(discontinuedListing.itemId, r.itemId));
        await deps.db
          .update(ebayListing)
          .set({ active: false })
          .where(eq(ebayListing.itemId, r.itemId));
      } else {
        const error = (r.error ?? 'eBay did not end the listing').slice(0, 500);
        failed.push({ itemId: r.itemId, error });
        await deps.db
          .update(discontinuedListing)
          .set({ note: `Last try failed: ${error}` })
          .where(eq(discontinuedListing.itemId, r.itemId));
      }
    }
  }
  const skipped = ids.length - ready.length;
  if (ready.length)
    await audit(deps.db, {
      userId,
      action: 'listings.end-discontinued',
      target: ended.length === 1 ? ended[0] : `${ended.length} listings`,
      details: { ended, failed, skipped },
    });
  await syncDiscontinuedAlert(deps.db, now);
  return { ended: ended.length, failed, skipped };
}
