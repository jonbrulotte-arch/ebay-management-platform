import {
  listingChecksJob,
  refreshCompetitorPrices,
  refreshDiscontinued,
  refreshListingTraffic,
  refreshReturns,
  refreshStanding,
  runWeeklyEmail,
} from '@emp/insights';
import type { Context } from '../context';
import { log } from '../log';

/** Daily: eBay's seller level and customer service rates, with standing alerts. */
export async function sellerStandingJob(ctx: Context) {
  const r = await refreshStanding(ctx.standingDeps());
  log('info', 'seller standing read', r);
  return r;
}

/** Daily: listings eBay ended, the next batch of listing details, then the listing checks. */
export async function listingChecksWorkerJob(ctx: Context) {
  const r = await listingChecksJob(ctx.listingCheckDeps());
  log('info', 'listing checks done', r);
  return r;
}

/** Daily: impressions, views and sales per listing for the last 30 days and the 30 before. */
export async function listingPerformanceJob(ctx: Context) {
  const r = await refreshListingTraffic(ctx.performanceDeps());
  log('info', 'listing traffic read', r);
  return r;
}

/** Daily, after the Salsify ↔ eBay check: the discontinued listings approval list. */
export async function discontinuedJob(ctx: Context) {
  const r = await refreshDiscontinued(ctx.discontinuedDeps());
  log('info', 'discontinued listings checked', r);
  return r;
}

/** Every 4 hours: returns and cases, with alerts for the ones that need a response. */
export async function returnsJob(ctx: Context) {
  const r = await refreshReturns(ctx.returnsDeps());
  log('info', 'returns read', r);
  return r;
}

/** Nightly: the listings with a UPC that are due, against other sellers' prices. */
export async function competitorPricesJob(ctx: Context) {
  const r = await refreshCompetitorPrices(ctx.competitorDeps());
  log(r.stopped ? 'warn' : 'info', 'competitor prices checked', { ...r });
  return r;
}

/** Hourly: the weekly report email, once a week on the set day and hour. */
export async function weeklyEmailJob(ctx: Context) {
  const r = await runWeeklyEmail(ctx.weeklyDeps());
  if (r.status === 'sent')
    log('info', 'weekly report sent', { recipients: r.recipients, week: r.week });
  return r.status;
}
