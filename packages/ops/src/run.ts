import { eq, sql } from 'drizzle-orm';
import { alert, type Db } from '@emp/db';
import { raiseAlert, resolveAlert } from './alerts';
import { finishJobRun, jobDef, startJobRun } from './jobs';

/** The job failed because the platform can't use the eBay account (not connected, sign-in expired). */
export function isEbayConnectionError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  return (
    err.name === 'EbayOAuthError' ||
    /eBay account not connected|refresh token|invalid_grant/i.test(err.message)
  );
}

/**
 * Run a job and record it on the Scheduled jobs page. A failure raises an alert (critical after
 * three in a row, or when eBay is disconnected); the next good run clears it. Errors are rethrown.
 */
export async function runRecordedJob<T>(
  db: Db,
  job: string,
  by: { trigger: 'schedule' | 'manual'; userId?: number | null },
  fn: () => Promise<T>,
  opts: { usesEbay?: boolean; now?: () => Date } = {},
): Promise<T> {
  const now = opts.now ?? (() => new Date());
  const id = await startJobRun(db, job, by);
  const label = jobDef(job)?.label ?? job;
  try {
    const result = await fn();
    await finishJobRun(db, id, { ok: true, result });
    await resolveAlert(db, `job:${job}`, now());
    if (opts.usesEbay) await resolveAlert(db, 'ebay:connection', now());
    return result;
  } catch (err) {
    await finishJobRun(db, id, { ok: false, error: err });
    const message = err instanceof Error ? err.message : String(err);
    if (isEbayConnectionError(err)) {
      await raiseAlert(
        db,
        {
          key: 'ebay:connection',
          category: 'ebay',
          severity: 'critical',
          title: 'The platform can’t use the eBay account',
          detail: `${label}: ${message.slice(0, 300)} Reconnect eBay on the Dashboard.`,
          link: '/dashboard',
        },
        now(),
      );
    }
    const raised = await raiseAlert(
      db,
      {
        key: `job:${job}`,
        category: 'jobs',
        severity: 'warning',
        title: `${label} failed`,
        detail: message.slice(0, 500),
        link: `/admin/jobs?job=${encodeURIComponent(job)}`,
      },
      now(),
    );
    // Three failures in a row (seen three times while open) is critical, and is emailed.
    await db
      .update(alert)
      .set({
        severity: 'critical',
        emailedAt: sql`case when ${alert.severity} = 'critical' then ${alert.emailedAt} else null end`,
      })
      .where(sql`${eq(alert.id, raised.id)} and ${alert.count} >= 3`);
    throw err;
  }
}
