/** Long-running worker: pg-boss queues + cron schedules (stored in Postgres, no Redis). */
import { PgBoss } from 'pg-boss';
import { ensureDefaultRoles } from '@emp/auth';
import { runMigrations } from '@emp/db/migrate';
import { createContext } from './context';
import { syncEbayListings } from './jobs/syncEbayListings';
import { pullDeletionNotices } from './jobs/pullDeletionNotices';
import { runReconciliation } from './jobs/reconcile';
import { nightlyBackupJob, verifyBackupJob } from './jobs/backup';
import { loadEbayCategoriesIfMissing, refreshEbayCategoriesJob } from './jobs/ebayCategories';
import { offersJob } from './jobs/offers';
import { onboardingJob } from './jobs/onboarding';
import { archivePayoutReportsJob } from './jobs/payoutArchive';
import { sendPayoutReportJob } from './jobs/payoutReport';
import { syncSalsifyProducts } from './jobs/syncSalsify';
import { log } from './log';

const TZ = 'America/New_York';

export const JOBS = {
  backup: { name: 'backup', cron: '30 1 * * *' }, // nightly, before the syncs
  backupVerify: { name: 'backup-verify', cron: '30 4 1 * *' }, // 1st of the month
  salsifySync: { name: 'salsify-sync', cron: '15 2 * * *' }, // nightly full pull
  ebayListingsSync: { name: 'ebay-listings-sync', cron: '45 2 * * *' },
  reconcile: { name: 'reconcile', cron: '30 3 * * *' }, // after both syncs
  deletionNotices: { name: 'ebay-deletion-notices', cron: '7 * * * *' }, // hourly, from the relay
  payoutReport: { name: 'payout-report', cron: '0 9 * * 2' }, // Tuesdays 9:00
  payoutArchive: { name: 'payout-archive', cron: '20 8 * * *' }, // daily, payout log
  onboarding: { name: 'onboarding', cron: '*/15 * * * *' }, // Salsify list → eBay
  ebayCategories: { name: 'ebay-categories', cron: '10 3 * * 0' }, // Sundays, eBay category tree
  offers: { name: 'offers', cron: '3 * * * *' }, // hourly; sends at the hour set in Send Offers
} as const;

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
  [JOBS.reconcile.name]: () => runReconciliation(ctx),
  [JOBS.deletionNotices.name]: () => pullDeletionNotices(ctx),
  [JOBS.payoutReport.name]: () => sendPayoutReportJob(ctx),
  [JOBS.payoutArchive.name]: () => archivePayoutReportsJob(ctx),
  [JOBS.onboarding.name]: () => onboardingJob(ctx),
  [JOBS.ebayCategories.name]: () => refreshEbayCategoriesJob(ctx),
  [JOBS.offers.name]: () => offersJob(ctx),
};

for (const job of Object.values(JOBS)) {
  await boss.createQueue(job.name);
  await boss.schedule(job.name, job.cron, {}, { tz: TZ });
  await boss.work(job.name, async () => {
    log('info', 'job start', { job: job.name });
    try {
      await handlers[job.name]!();
      log('info', 'job done', { job: job.name });
    } catch (err) {
      log('error', 'job failed', { job: job.name, err: String(err) });
      throw err; // let pg-boss record the failure and retry
    }
  });
}

void loadEbayCategoriesIfMissing(ctx);

log('info', 'worker started', {
  jobs: Object.values(JOBS).map((j) => `${j.name} @ ${j.cron} ${TZ}`),
});

const shutdown = async () => {
  log('info', 'worker stopping');
  await boss.stop({ graceful: true });
  await ctx.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
