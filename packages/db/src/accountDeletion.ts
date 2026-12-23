import { eq } from 'drizzle-orm';
import type { AccountDeletionNotification } from '@emp/ebay';
import type { Db } from './client';
import { accountDeletionNotice, auditEvent, ebayConnection } from './schema';

/**
 * Record a *verified* eBay Marketplace Account Deletion notice and delete what we hold about that
 * eBay user. Idempotent per notificationId. Every table that stores eBay user data (buyer data from
 * orders/payouts in later phases) must be purged here.
 */
export async function processAccountDeletion(
  db: Db,
  body: AccountDeletionNotification,
  source: 'direct' | 'relay',
): Promise<{ alreadyProcessed: boolean }> {
  const n = body.notification;
  const [existing] = await db
    .select({ processedAt: accountDeletionNotice.processedAt })
    .from(accountDeletionNotice)
    .where(eq(accountDeletionNotice.notificationId, n.notificationId));
  if (existing?.processedAt) return { alreadyProcessed: true };

  await db.transaction(async (tx) => {
    await tx
      .insert(accountDeletionNotice)
      .values({
        notificationId: n.notificationId,
        ebayUserId: n.data.userId,
        username: n.data.username,
        eventDate: n.eventDate ? new Date(n.eventDate) : null,
      })
      .onConflictDoNothing();
    await tx.delete(ebayConnection).where(eq(ebayConnection.ebayUserId, n.data.userId));
    await tx
      .update(accountDeletionNotice)
      .set({ processedAt: new Date() })
      .where(eq(accountDeletionNotice.notificationId, n.notificationId));
    await tx.insert(auditEvent).values({
      actor: 'ebay',
      action: 'ebay.account_deletion',
      target: n.data.userId,
      details: { source },
    });
  });
  return { alreadyProcessed: false };
}
