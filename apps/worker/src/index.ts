/** Long-running worker: pg-boss queues + cron schedules (stored in Postgres, no Redis). */
import { PgBoss } from 'pg-boss';
import { ensureDefaultRoles } from '@emp/auth';
import { runMigrations } from '@emp/db/migrate';
import {
  claimJobRequests,
  closeAbandonedRuns,
  JOB_TIME_ZONE,
  JOBS,
  jobDef,
  runRecordedJob,
} from '@emp/ops';
import { createContext } from './context';
import { alertsEmailJob } from './jobs/alertsEmail';
import {
  competitorPricesJob,
  discontinuedJob,
  listingChecksWorkerJob,
  listingPerformanceJob,
  returnsJob,
  sellerStandingJob,
  weeklyEmailJob,
} from './jobs/insights';
import { syncEbayListings } from './jobs/syncEbayListings';
import { pullDeletionNotices } from './jobs/pullDeletionNotices';
import { runReconciliation } from './jobs/reconcile';
import { nightlyBackupJob, verifyBackupJob } from './jobs/backup';
import { loadEbayCategoriesIfMissing, refreshEbayCategoriesJob } from './jobs/ebayCategories';
import { offerResultsJob, offersJob } from './jobs/offers';
import { onboardingJob } from './jobs/onboarding';
import { archivePayoutReportsJob } from './jobs/payoutArchive';
import { sendPayoutReportJob } from './jobs/payoutReport';
import { syncSalsifyProducts } from './jobs/syncSalsify';
import { listingRefreshJob, listingUpdatesJob, listingUpdatesSendJob } from './jobs/updates';
import { log } from './log';

const TZ = JOB_TIME_ZONE;

/** The jobs and their schedules live in @emp/ops, so the Scheduled jobs page lists the same ones. */
export { JOBS };

const ctx = createContext();
await runMigrations(ctx.env.DATABASE_URL);
await ensureDefaultRoles(ctx.db); // also grants permissions added by this release

const boss = new PgBoss(ctx.env.DATABASE_URL);
boss.on('error', (err) => log('error', 'pg-boss error', { err: String(err) }));
await boss.start();

const handlers: Record<string, () => Promise<unknown>> = {
  [JOBS.backup.name]: () => nightlyBackupJob(ctx),
  [JOBS.backupVerify.name]: () => verifyBackupJob(ctx),
  [JOBS.salsifySync.name]: () => syncSalsifyProducts(ctx),
  [JOBS.ebayListingsSync.name]: () => syncEbayListings(ctx),
  [JOBS.reconcile.name]: async () => (await runReconciliation(ctx)).summary.issuesByType,
  [JOBS.deletionNotices.name]: () => pullDeletionNotices(ctx),
  [JOBS.payoutReport.name]: () => sendPayoutReportJob(ctx),
  [JOBS.payoutArchive.name]: () => archivePayoutReportsJob(ctx),
  [JOBS.onboarding.name]: () => onboardingJob(ctx),
  [JOBS.ebayCategories.name]: () => refreshEbayCategoriesJob(ctx),
  [JOBS.offers.name]: () => offersJob(ctx),
  [JOBS.alertsEmail.name]: () => alertsEmailJob(ctx),
  [JOBS.offerResults.name]: () => offerResultsJob(ctx),
  [JOBS.weeklyEmail.name]: () => weeklyEmailJob(ctx),
  [JOBS.sellerStanding.name]: () => sellerStandingJob(ctx),
  [JOBS.listingChecks.name]: () => listingChecksWorkerJob(ctx),
  [JOBS.listingPerformance.name]: () => listingPerformanceJob(ctx),
  [JOBS.discontinued.name]: () => discontinuedJob(ctx),
  [JOBS.returns.name]: () => returnsJob(ctx),
  [JOBS.competitorPrices.name]: () => competitorPricesJob(ctx),
  [JOBS.listingUpdates.name]: () => listingUpdatesJob(ctx),
  [JOBS.listingUpdatesSend.name]: () => listingUpdatesSendJob(ctx),
  [JOBS.listingRefresh.name]: () => listingRefreshJob(ctx),
};

const abandoned = await closeAbandonedRuns(ctx.db);
if (abandoned) log('warn', 'marked runs left open by a stopped worker as failed', { abandoned });

for (const job of Object.values(JOBS)) {
  await boss.createQueue(job.name);
  await boss.schedule(job.name, job.cron, {}, { tz: TZ });
  await boss.work<{ trigger?: 'manual'; userId?: number | null }>(job.name, async ([j]) => {
    const by =
      j?.data?.trigger === 'manual'
        ? { trigger: 'manual' as const, userId: j.data.userId ?? null }
        : { trigger: 'schedule' as const };
    log('info', 'job start', { job: job.name, trigger: by.trigger });
    try {
      // Recorded on the Scheduled jobs page; failures raise an alert there.
      const usesEbay = 'usesEbay' in job && job.usesEbay;
      await runRecordedJob(ctx.db, job.name, by, () => handlers[job.name]!(), { usesEbay });
      log('info', 'job done', { job: job.name });
    } catch (err) {
      log('error', 'job failed', { job: job.name, err: String(err) });
      throw err; // let pg-boss record the failure and retry
    }
  });
}

// "Run now" from the Scheduled jobs page.
const pollRequests = async () => {
  try {
    for (const r of await claimJobRequests(ctx.db)) {
      if (!jobDef(r.job)) continue;
      await boss.send(r.job, { trigger: 'manual', userId: r.userId });
      log('info', 'job requested', { job: r.job });
    }
  } catch (err) {
    log('error', 'job request poll failed', { err: String(err) });
  }
};
const requestTimer = setInterval(() => void pollRequests(), 15_000);

void loadEbayCategoriesIfMissing(ctx);

log('info', 'worker started', {
  jobs: Object.values(JOBS).map((j) => `${j.name} @ ${j.cron} ${TZ}`),
});

const shutdown = async () => {
  log('info', 'worker stopping');
  clearInterval(requestTimer);
  await boss.stop({ graceful: true });
  await ctx.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
