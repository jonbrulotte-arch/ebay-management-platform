import {
  categoryDetails,
  categoryTreeInfo,
  MOTORS_PATH_PREFIX,
  otherCategoryTrees,
  searchCategories,
  US_TREE_ID,
} from '@emp/onboarding';
import { currentUser } from '@/lib/auth';
import { db, taxonomyClient } from '@/lib/server';

export const dynamic = 'force-dynamic';

/**
 * Category search for the onboarding pickers.
 *   ?q=tire repair   leaf categories from the stored eBay tree (eBay's suggestions if it is not loaded)
 *   ?suggest=…       eBay's own suggestions for a phrase, e.g. a product name
 */
export async function GET(req: Request) {
  const user = await currentUser();
  if (!user) return Response.json({ error: 'Sign in first.' }, { status: 401 });
  if (!user.permissions.has('onboarding.settings') && !user.permissions.has('listings.publish'))
    return Response.json({ error: 'Not allowed.' }, { status: 403 });

  const params = new URL(req.url).searchParams;
  const q = (params.get('q') ?? '').slice(0, 100).trim();
  const suggest = (params.get('suggest') ?? '').slice(0, 200).trim();
  const headers = { 'Cache-Control': 'private, no-store' };
  try {
    if (q && (await categoryTreeInfo(db())).count > 0)
      return Response.json({ results: await searchCategories(db(), q) }, { headers });
    const phrase = suggest || q;
    if (!phrase) return Response.json({ results: [] }, { headers });
    // eBay's suggestions from the US tree and from eBay Motors' (when it is loaded).
    const taxonomy = taxonomyClient();
    const trees = [US_TREE_ID, ...(await otherCategoryTrees(db()))];
    const lists = await Promise.all(
      trees.map(async (treeId) => {
        const found = await taxonomy.suggest(phrase, treeId).catch((e) => {
          if (treeId === US_TREE_ID) throw e;
          return [];
        });
        return treeId === US_TREE_ID
          ? found
          : found.map((f) => ({ ...f, path: MOTORS_PATH_PREFIX + f.path }));
      }),
    );
    const suggestions = lists.flat();
    // eBay suggests leaf categories; mark them so with the stored tree when it is there.
    const known = await categoryDetails(
      db(),
      suggestions.map((s) => s.categoryId),
    );
    return Response.json(
      {
        results: suggestions.map((s) => ({ ...s, leaf: known.get(s.categoryId)?.leaf ?? true })),
      },
      { headers },
    );
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : String(err), results: [] },
      { status: 502, headers },
    );
  }
}
