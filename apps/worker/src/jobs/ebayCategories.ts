import { categoryTreeInfo, storeCategoryTree } from '@emp/onboarding';
import type { Context } from '../context';
import { log } from '../log';

/** Weekly: refresh eBay's category tree, used to pick categories by name in onboarding. */
export async function refreshEbayCategoriesJob(ctx: Context) {
  const tree = await ctx.taxonomy().categories();
  const count = await storeCategoryTree(ctx.db, tree);
  log('info', 'eBay categories refreshed', { count, version: tree.version });
  return `${count} categories (tree ${tree.version})`;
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
