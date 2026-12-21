import { listingChecksJob, refreshStanding } from '@emp/insights';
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
