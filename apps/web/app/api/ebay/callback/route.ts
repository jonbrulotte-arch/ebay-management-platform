import { eq } from 'drizzle-orm';
import { auditEvent, oauthState } from '@emp/db';
import { loadEnv } from '@emp/config';
import { getEbayUser } from '@emp/ebay';
import { db, ebayOAuth, tokenStore } from '@/lib/server';

export const dynamic = 'force-dynamic';

const STATE_TTL_MS = 10 * 60 * 1000;

/**
 * eBay redirects here after consent (configure this URL as the RuName's "auth accepted URL").
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  if (!code || !state) {
    return new Response('eBay did not return an authorization code (consent declined?)', {
      status: 400,
    });
  }

  const [row] = await db().delete(oauthState).where(eq(oauthState.state, state)).returning();
  if (!row || Date.now() - row.createdAt.getTime() > STATE_TTL_MS) {
    return new Response('Invalid or expired state. Start again from the dashboard.', {
      status: 400,
    });
  }

  const tokens = await ebayOAuth().exchangeCode(code);
  let identity: { userId?: string; username?: string } = {};
  try {
    identity = await getEbayUser(loadEnv().EBAY_ENV, tokens.accessToken);
  } catch {
    // Identity is informational only; the connection still works without it.
  }
  await tokenStore().save(tokens, identity);
  await db()
    .insert(auditEvent)
    .values({ actor: 'user', action: 'ebay.connected', target: identity.username ?? null });

  return Response.redirect(new URL('/', loadEnv().APP_BASE_URL), 302);
}
