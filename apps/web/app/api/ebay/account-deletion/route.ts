import { eq } from 'drizzle-orm';
import { loadEnv, requireEnv } from '@emp/config';
import { accountDeletionNotice, auditEvent, ebayConnection } from '@emp/db';
import {
  type AccountDeletionNotification,
  challengeResponse,
  ebayHosts,
  fetchNotificationPublicKey,
  parseSignatureHeader,
  verifyNotificationSignature,
} from '@emp/ebay';
import { db, ebayOAuth } from '@/lib/server';

export const dynamic = 'force-dynamic';

/** Must exactly match the endpoint URL entered in the eBay developer portal. */
function endpointUrl() {
  return new URL('/api/ebay/account-deletion', loadEnv().APP_BASE_URL).toString();
}

/** eBay's endpoint-validation challenge. */
export async function GET(req: Request) {
  const challengeCode = new URL(req.url).searchParams.get('challenge_code');
  if (!challengeCode) return new Response('Missing challenge_code', { status: 400 });
  const token = requireEnv(loadEnv(), 'EBAY_DELETION_VERIFICATION_TOKEN');
  return Response.json({
    challengeResponse: challengeResponse(challengeCode, token, endpointUrl()),
  });
}

const keyCache = new Map<string, string>();

/** A Marketplace Account Deletion notification. */
export async function POST(req: Request) {
  const raw = await req.text();
  const header = req.headers.get('x-ebay-signature');
  if (!header) return new Response('Missing signature', { status: 412 });

  const sig = parseSignatureHeader(header);
  let key = keyCache.get(sig.kid);
  if (!key) {
    const app = await ebayOAuth().applicationToken();
    key = await fetchNotificationPublicKey(
      ebayHosts(loadEnv().EBAY_ENV).api,
      app.accessToken,
      sig.kid,
    );
    keyCache.set(sig.kid, key);
  }
  if (!verifyNotificationSignature(raw, sig, key)) {
    return new Response('Invalid signature', { status: 412 });
  }

  const body = JSON.parse(raw) as AccountDeletionNotification;
  const n = body.notification;
  await db()
    .insert(accountDeletionNotice)
    .values({
      notificationId: n.notificationId,
      ebayUserId: n.data.userId,
      username: n.data.username,
      eventDate: n.eventDate ? new Date(n.eventDate) : null,
    })
    .onConflictDoNothing();

  // Delete everything we hold about that eBay user. Today that can only be the connected seller
  // itself; buyer data (orders) arrives in later phases and must be purged here too.
  await db().delete(ebayConnection).where(eq(ebayConnection.ebayUserId, n.data.userId));
  await db()
    .update(accountDeletionNotice)
    .set({ processedAt: new Date() })
    .where(eq(accountDeletionNotice.notificationId, n.notificationId));
  await db()
    .insert(auditEvent)
    .values({ actor: 'ebay', action: 'ebay.account_deletion', target: n.data.userId });

  return new Response(null, { status: 204 });
}
