import { and, desc, eq, isNotNull, isNull, lt, sql } from 'drizzle-orm';
import { jobRequest, jobRun, type Db } from '@emp/db';

/** All times are US Eastern. */
export const JOB_TIME_ZONE = 'America/New_York';

export interface JobDef {
  name: string;
  cron: string;
  label: string;
  /** When it runs, in words. */
  schedule: string;
  description: string;
  /** Someone may start it from the Scheduled jobs page. */
  manual: boolean;
  /** Calls eBay: a good run shows the eBay connection works. */
  usesEbay?: boolean;
}

/** Every scheduled job. The worker schedules these; the Scheduled jobs page lists them. */
export const JOBS = {
  backup: {
    name: 'backup',
    cron: '30 1 * * *',
    label: 'Nightly backup',
    schedule: 'Daily, 1:30 AM',
    description: 'Encrypted database backup, with old ones pruned.',
    manual: true,
  },
  backupVerify: {
    name: 'backup-verify',
    cron: '30 4 1 * *',
    label: 'Backup test restore',
    schedule: '1st of the month, 4:30 AM',
    description: 'Restores the newest backup into a scratch database to prove it works.',
    manual: true,
  },
  salsifySync: {
    name: 'salsify-sync',
    cron: '15 2 * * *',
    label: 'Salsify sync',
    schedule: 'Daily, 2:15 AM',
    description: 'Pulls every product from Salsify.',
    manual: true,
  },
  ebayListingsSync: {
    name: 'ebay-listings-sync',
    cron: '45 2 * * *',
    label: 'eBay listings sync',
    schedule: 'Daily, 2:45 AM',
    description: 'Reads every active eBay listing.',
    manual: true,
    usesEbay: true,
  },
  reconcile: {
    name: 'reconcile',
    cron: '30 3 * * *',
    label: 'Salsify ↔ eBay check',
    schedule: 'Daily, 3:30 AM',
    description: 'Compares Salsify with eBay after both syncs.',
    manual: true,
  },
  discontinued: {
    name: 'discontinued',
    cron: '50 3 * * *',
    label: 'Discontinued listings',
    schedule: 'Daily, 3:50 AM',
    description:
      'Lists live listings discontinued in Salsify, with free stock, for approval to end.',
    manual: true,
  },
  deletionNotices: {
    name: 'ebay-deletion-notices',
    cron: '7 * * * *',
    label: 'eBay account deletion notices',
    schedule: 'Hourly',
    description: 'Collects eBay marketplace account deletion notices from the relay.',
    manual: true,
  },
  payoutReport: {
    name: 'payout-report',
    cron: '0 9 * * 2',
    label: 'Payout report email',
    schedule: 'Tuesdays, 9:00 AM',
    description: 'Emails each new eBay payout report.',
    manual: false,
  },
  payoutArchive: {
    name: 'payout-archive',
    cron: '20 8 * * *',
    label: 'Payout log',
    schedule: 'Daily, 8:20 AM',
    description: 'Saves each new payout report to the payout log.',
    manual: true,
    usesEbay: true,
  },
  onboarding: {
    name: 'onboarding',
    cron: '*/15 * * * *',
    label: 'Onboarding',
    schedule: 'Every 15 minutes',
    description: 'Picks up the Salsify onboarding list and auto-publishes if turned on.',
    manual: true,
    usesEbay: true,
  },
  ebayCategories: {
    name: 'ebay-categories',
    cron: '10 3 * * 0',
    label: 'eBay categories',
    schedule: 'Sundays, 3:10 AM',
    description: "Refreshes eBay's category tree.",
    manual: true,
    usesEbay: true,
  },
  sellerStanding: {
    name: 'seller-standing',
    cron: '20 6 * * *',
    label: 'Seller standing',
    schedule: 'Daily, 6:20 AM',
    description: "Reads eBay's seller level and not-as-described / not-received rates.",
    manual: true,
    usesEbay: true,
  },
  listingChecks: {
    name: 'listing-checks',
    cron: '30 4 * * *',
    label: 'Listing checks',
    schedule: 'Daily, 4:30 AM',
    description:
      'Reads the next 500 listings in detail, checks every listing and finds listings eBay ended.',
    manual: true,
    usesEbay: true,
  },
  listingPerformance: {
    name: 'listing-performance',
    cron: '15 5 * * *',
    label: 'Listing performance',
    schedule: 'Daily, 5:15 AM',
    description: 'Reads impressions, views and sales per listing for the last 60 days.',
    manual: true,
    usesEbay: true,
  },
  listingUpdates: {
    name: 'listing-updates',
    cron: '10 4 * * *',
    label: 'Listing updates check',
    schedule: 'Daily, 4:10 AM',
    description:
      'Compares live listings’ title, description, price, package, country of origin and photos with Salsify, for review.',
    manual: true,
    usesEbay: true,
  },
  listingUpdatesSend: {
    name: 'listing-updates-send',
    cron: '25 * * * *',
    label: 'Listing updates: send',
    schedule: 'When someone sends updates, and hourly',
    description:
      'Sends the listing updates people approved, and filled-in item specifics, to eBay.',
    manual: true,
    usesEbay: true,
  },
  listingRefresh: {
    name: 'listing-refresh',
    cron: '0 4 * * *',
    label: 'Listing Refresh',
    schedule: 'Daily, 4:00 AM',
    description:
      'Ends and relists listings with no sale in the set number of days (when switched on), and writes the new eBay IDs to Salsify.',
    manual: true,
    usesEbay: true,
  },
  competitorPrices: {
    name: 'competitor-prices',
    cron: '30 1 * * *',
    label: 'Competitor prices',
    schedule: 'Daily, 1:30 AM',
    description:
      'Checks every listing with a UPC not checked in the last week against other sellers on eBay.',
    manual: true,
    usesEbay: true,
  },
  returns: {
    name: 'returns',
    cron: '25 */4 * * *',
    label: 'Returns and cases',
    schedule: 'Every 4 hours',
    description: 'Reads returns and cases from the last 120 days and alerts on the ones to answer.',
    manual: true,
    usesEbay: true,
  },
  offers: {
    name: 'offers',
    cron: '3 * * * *',
    label: 'Send Offers schedule',
    schedule: 'Hourly (sends at the hour set in Send Offers)',
    description: 'Sends the preset offer once a day when automatic sending is on.',
    manual: false,
  },
  offerResults: {
    name: 'offer-results',
    cron: '40 6 * * *',
    label: 'Offer results',
    schedule: 'Daily, 6:40 AM',
    description: 'Matches the last two weeks of orders to the offers sent before them.',
    manual: true,
    usesEbay: true,
  },
  weeklyEmail: {
    name: 'weekly-email',
    cron: '7 * * * *',
    label: 'Weekly report email',
    schedule: 'Hourly (sends on the day and hour set in Alerts → Email settings)',
    description: 'Emails last week’s sales, traffic, returns, offers and alerts once a week.',
    manual: false,
    usesEbay: true,
  },
  alertsEmail: {
    name: 'alerts-email',
    cron: '*/10 * * * *',
    label: 'Alert emails',
    schedule: 'Every 10 minutes (digest once a day)',
    description: 'Emails new critical alerts at once and a daily digest of the rest.',
    manual: false,
  },
} as const satisfies Record<string, JobDef>;

export type JobName = (typeof JOBS)[keyof typeof JOBS]['name'];

export const jobDefs = (): JobDef[] => Object.values(JOBS);
export const jobDef = (name: string): JobDef | undefined => jobDefs().find((j) => j.name === name);

/** Start recording a run; returns its id. */
export async function startJobRun(
  db: Db,
  job: string,
  by: { trigger: 'schedule' | 'manual'; userId?: number | null } = { trigger: 'schedule' },
): Promise<number> {
  const [row] = await db
    .insert(jobRun)
    .values({ job, trigger: by.trigger, userId: by.userId ?? null })
    .returning({ id: jobRun.id });
  return row!.id;
}

/** A short line for the dashboard from whatever a job returned. */
export function summarize(result: unknown): string | null {
  if (result === undefined || result === null) return null;
  if (typeof result === 'string') return result.slice(0, 500);
  try {
    return JSON.stringify(result).slice(0, 500);
  } catch {
    return null;
  }
}

export async function finishJobRun(
  db: Db,
  id: number,
  outcome: { ok: true; result?: unknown } | { ok: false; error: unknown },
): Promise<void> {
  await db
    .update(jobRun)
    .set(
      outcome.ok
        ? { status: 'ok', summary: summarize(outcome.result), finishedAt: new Date() }
        : {
            status: 'failed',
            error: (outcome.error instanceof Error
              ? outcome.error.message
              : String(outcome.error)
            ).slice(0, 2000),
            finishedAt: new Date(),
          },
    )
    .where(eq(jobRun.id, id));
}

export interface JobStatus {
  def: JobDef;
  last: typeof jobRun.$inferSelect | null;
  lastOk: Date | null;
  /** Failed runs in a row, counting back from the newest. */
  failuresInARow: number;
  pendingRequest: boolean;
}

/** The newest runs of each job, and whether a "Run now" is waiting. */
export async function jobStatuses(db: Db): Promise<JobStatus[]> {
  const recent = await db.execute<{
    id: number;
    job: string;
    trigger: string;
    user_id: number | null;
    status: string;
    summary: string | null;
    error: string | null;
    started_at: string;
    finished_at: string | null;
    rn: number;
  }>(sql`
    select * from (
      select r.*, row_number() over (partition by job order by started_at desc, id desc) as rn
      from job_run r
    ) x where rn <= 20`);
  const lastOk = await db
    .select({ job: jobRun.job, at: sql<string>`max(${jobRun.finishedAt})` })
    .from(jobRun)
    .where(eq(jobRun.status, 'ok'))
    .groupBy(jobRun.job);
  const pending = await db
    .select({ job: jobRequest.job })
    .from(jobRequest)
    .where(isNull(jobRequest.pickedAt));
  const okBy = new Map(lastOk.map((r) => [r.job, r.at ? new Date(r.at) : null]));
  const pendingJobs = new Set(pending.map((p) => p.job));
  return jobDefs().map((def) => {
    const runs = [...recent].filter((r) => r.job === def.name);
    const first = runs[0];
    let failures = 0;
    for (const r of runs) {
      if (r.status === 'running' && failures === 0 && r === first) continue;
      if (r.status !== 'failed') break;
      failures++;
    }
    return {
      def,
      last: first
        ? {
            id: first.id,
            job: first.job,
            trigger: first.trigger,
            userId: first.user_id,
            status: first.status,
            summary: first.summary,
            error: first.error,
            startedAt: new Date(first.started_at),
            finishedAt: first.finished_at ? new Date(first.finished_at) : null,
          }
        : null,
      lastOk: okBy.get(def.name) ?? null,
      failuresInARow: failures,
      pendingRequest: pendingJobs.has(def.name),
    };
  });
}

export async function jobHistory(db: Db, job: string, limit = 50) {
  return db
    .select()
    .from(jobRun)
    .where(eq(jobRun.job, job))
    .orderBy(desc(jobRun.startedAt), desc(jobRun.id))
    .limit(limit);
}

/** Ask the worker to run a job now. Returns false if one is already waiting. */
export async function requestJobRun(db: Db, job: string, userId: number | null): Promise<boolean> {
  const def = jobDef(job);
  if (!def?.manual) throw new Error('This job can only run on its schedule.');
  const waiting = await db
    .select({ id: jobRequest.id })
    .from(jobRequest)
    .where(and(eq(jobRequest.job, job), isNull(jobRequest.pickedAt)));
  if (waiting.length) return false;
  await db.insert(jobRequest).values({ job, userId });
  return true;
}

/** The worker claims waiting requests (each once). */
export async function claimJobRequests(db: Db): Promise<{ job: string; userId: number | null }[]> {
  const rows = await db
    .update(jobRequest)
    .set({ pickedAt: new Date() })
    .where(isNull(jobRequest.pickedAt))
    .returning({ job: jobRequest.job, userId: jobRequest.userId });
  const known = new Set(jobDefs().map((j) => j.name));
  return rows.filter((r) => known.has(r.job));
}

/** Runs left "running" by a worker that stopped mid-job are marked failed at start-up. */
export async function closeAbandonedRuns(db: Db): Promise<number> {
  const rows = await db
    .update(jobRun)
    .set({ status: 'failed', error: 'The worker stopped during this run.', finishedAt: new Date() })
    .where(eq(jobRun.status, 'running'))
    .returning({ id: jobRun.id });
  return rows.length;
}

/** Keep run history for 90 days. */
export async function pruneJobRuns(db: Db, now = new Date()): Promise<void> {
  await db.delete(jobRun).where(lt(jobRun.startedAt, new Date(now.getTime() - 90 * 86_400_000)));
  await db
    .delete(jobRequest)
    .where(
      and(
        isNotNull(jobRequest.pickedAt),
        lt(jobRequest.pickedAt, new Date(now.getTime() - 7 * 86_400_000)),
      ),
    );
}
