import { lt, sql } from 'drizzle-orm';
import { ebayListing } from '@emp/db';
import type { Context } from '../context';
import { log } from '../log';

/** Snapshot all active eBay listings; anything not seen in this run is marked inactive. */
export async function syncEbayListings(ctx: Context) {
  const startedAt = new Date();
  const listings = await ctx.trading().getActiveListings();
  for (let i = 0; i < listings.length; i += 500) {
    const rows = listings.slice(i, i + 500).map((l) => ({
      itemId: l.itemId,
      sku: l.sku,
      variationSkus: l.variationSkus,
      title: l.title,
      price: l.price === null ? null : l.price.toFixed(2),
      currency: l.currency,
      quantityAvailable: l.quantityAvailable,
      categoryId: l.categoryId,
      startedAt: l.startTime ? new Date(l.startTime) : null,
      active: true,
      lastSeenAt: startedAt,
    }));
    await ctx.db
      .insert(ebayListing)
      .values(rows)
      .onConflictDoUpdate({
        target: ebayListing.itemId,
        set: {
          sku: sql`excluded.sku`,
          variationSkus: sql`excluded.variation_skus`,
          title: sql`excluded.title`,
          price: sql`excluded.price`,
          currency: sql`excluded.currency`,
          quantityAvailable: sql`excluded.quantity_available`,
          categoryId: sql`excluded.category_id`,
          startedAt: sql`coalesce(excluded.started_at, ${ebayListing.startedAt})`,
          active: true,
          lastSeenAt: sql`excluded.last_seen_at`,
        },
      });
  }
  await ctx.db
    .update(ebayListing)
    .set({ active: false })
    .where(lt(ebayListing.lastSeenAt, startedAt));
  log('info', 'ebay listing sync done', { active: listings.length });
  return { active: listings.length };
}
