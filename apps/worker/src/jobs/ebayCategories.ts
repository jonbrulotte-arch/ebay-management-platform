import { categoryTreeInfo, fetchCategoryTrees, storeCategoryTree } from '@emp/onboarding';
import type { Context } from '../context';
import { log } from '../log';

/** Weekly: refresh eBay's category tree, used to pick categories by name in onboarding. */
export async function refreshEbayCategoriesJob(ctx: Context) {
  const { trees, motorsError } = await fetchCategoryTrees(ctx.taxonomy());
  const count = await storeCategoryTree(ctx.db, trees);
  if (motorsError) log('warn', 'eBay Motors categories not loaded', { err: motorsError });
  log('info', 'eBay categories refreshed', { count, trees: trees.map((t) => t.treeId) });
  return `${count} categories (${trees.length === 2 ? 'eBay US and eBay Motors' : 'eBay US only'})`;
}

/** At startup: load the tree once if it has never been loaded (needs eBay to be connected). */
export async function loadEbayCategoriesIfMissing(ctx: Context) {
  if ((await categoryTreeInfo(ctx.db)).count > 0) return;
  try {
    await refreshEbayCategoriesJob(ctx);
  } catch (err) {
    log('warn', 'eBay categories not loaded yet', { err: String(err) });
  }
}
