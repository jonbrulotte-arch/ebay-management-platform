import { randomBytes } from 'node:crypto';
import { lt } from 'drizzle-orm';
import { oauthState } from '@emp/db';
import { currentUser } from '@/lib/auth';
import { db, ebayOAuth } from '@/lib/server';

export const dynamic = 'force-dynamic';

/** Start the eBay consent flow. */
export async function GET() {
  const user = await currentUser();
  if (!user?.permissions.has('ebay.connect')) {
    return new Response('You do not have permission to connect eBay.', { status: 403 });
  }
  const state = randomBytes(24).toString('base64url');
  await db()
    .delete(oauthState)
    .where(lt(oauthState.createdAt, new Date(Date.now() - 60 * 60 * 1000)));
  await db().insert(oauthState).values({ state });
  return Response.redirect(ebayOAuth().authorizeUrl(state), 302);
}
