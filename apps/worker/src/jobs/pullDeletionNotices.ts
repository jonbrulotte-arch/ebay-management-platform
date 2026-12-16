import { auditEvent, processAccountDeletion } from '@emp/db';
import { ebayHosts, fetchNotificationPublicKey, RelayClient, verifyRelayNotice } from '@emp/ebay';
import type { Context } from '../context';
import { log } from '../log';

/**
 * Collect eBay account-deletion notices from the relay Worker, verify eBay's signature on each,
 * delete the user's data, and acknowledge them on the relay. Notices that fail verification are
 * audited and discarded. If eBay's key service is unreachable the run fails and nothing is
 * acknowledged, so the notices are retried next hour.
 */
export async function pullDeletionNotices(
  ctx: Context,
  deps: {
    relay?: RelayClient;
    getPublicKey?: (kid: string) => Promise<string>;
  } = {},
) {
  const { EBAY_RELAY_URL, EBAY_RELAY_TOKEN } = ctx.env;
  if (!deps.relay && (!EBAY_RELAY_URL || !EBAY_RELAY_TOKEN)) {
    log('info', 'relay not configured; skipping deletion-notice pull');
    return { processed: 0, rejected: 0, skipped: true };
  }
  const relay = deps.relay ?? new RelayClient(EBAY_RELAY_URL!, EBAY_RELAY_TOKEN!);

  const keys = new Map<string, string>();
  let appToken: string | undefined;
  const getPublicKey =
    deps.getPublicKey ??
    (async (kid: string) => {
      const cached = keys.get(kid);
      if (cached) return cached;
      appToken ??= (await ctx.ebayOAuth().applicationToken()).accessToken;
      const key = await fetchNotificationPublicKey(ebayHosts(ctx.env.EBAY_ENV).api, appToken, kid);
      keys.set(kid, key);
      return key;
    });

  let processed = 0;
  let rejected = 0;
  for (let round = 0; round < 50; round++) {
    const { notices, more } = await relay.pull();
    if (notices.length === 0) break;
    const done: string[] = [];
    for (const notice of notices) {
      const result = await verifyRelayNotice(notice, getPublicKey);
      if (result.ok) {
        await processAccountDeletion(ctx.db, result.notification, 'relay');
        processed++;
      } else {
        await ctx.db.insert(auditEvent).values({
          actor: 'worker',
          action: 'ebay.account_deletion_rejected',
          target: notice.id,
          details: { reason: result.reason, receivedAt: notice.receivedAt },
        });
        log('warn', 'rejected relayed deletion notice', { id: notice.id, reason: result.reason });
        rejected++;
      }
      done.push(notice.id);
    }
    await relay.ack(done);
    if (!more) break;
  }
  log('info', 'deletion notices pulled', { processed, rejected });
  return { processed, rejected, skipped: false };
}
