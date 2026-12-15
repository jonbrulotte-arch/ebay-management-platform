import { eq } from 'drizzle-orm';
import { reconcile, type LiveListing, type ReconciliationResult } from '@emp/core';
import { ebayListing, reconciliationIssue, reconciliationRun, salsifyProduct } from '@emp/db';
import { normalizeProduct, type RawProduct } from '@emp/salsify';
import type { Context } from '../context';
import { log } from '../log';

/** Reconcile the stored Salsify and eBay snapshots and persist the run and its issues. */
export async function runReconciliation(
  ctx: Context,
): Promise<ReconciliationResult & { runId: number }> {
  const [run] = await ctx.db.insert(reconciliationRun).values({}).returning();
  if (!run) throw new Error('Could not create reconciliation run');
  try {
    const products = (await ctx.db.select({ raw: salsifyProduct.raw }).from(salsifyProduct)).map(
      (r) => normalizeProduct(r.raw as RawProduct),
    );
    const listings: LiveListing[] = (
      await ctx.db.select().from(ebayListing).where(eq(ebayListing.active, true))
    ).map((l) => ({
      itemId: l.itemId,
      sku: l.sku,
      variationSkus: l.variationSkus,
      title: l.title,
      price: l.price === null ? null : Number(l.price),
      currency: l.currency,
      quantityAvailable: l.quantityAvailable,
      categoryId: l.categoryId,
    }));

    const result = reconcile(products, listings);

    for (let i = 0; i < result.issues.length; i += 1000) {
      const chunk = result.issues.slice(i, i + 1000).map((issue) => ({ runId: run.id, ...issue }));
      if (chunk.length) await ctx.db.insert(reconciliationIssue).values(chunk);
    }
    await ctx.db
      .update(reconciliationRun)
      .set({ status: 'succeeded', finishedAt: new Date(), summary: result.summary })
      .where(eq(reconciliationRun.id, run.id));
    log('info', 'reconciliation done', { runId: run.id, ...result.summary.issuesByType });
    return { ...result, runId: run.id };
  } catch (err) {
    await ctx.db
      .update(reconciliationRun)
      .set({ status: 'failed', finishedAt: new Date(), error: String(err) })
      .where(eq(reconciliationRun.id, run.id));
    throw err;
  }
}
