import { refreshOfferResults, runAutoOffers } from '@emp/offers';
import type { Context } from '../context';
import { log } from '../log';

/** Hourly: when automatic sending is on and it is the set hour, send the preset offer once a day. */
export async function offersJob(ctx: Context) {
  const r = await runAutoOffers(ctx.offerDeps());
  if (!r.ran) return r.reason;
  log(r.failed ? 'warn' : 'info', 'offers sent', {
    eligible: r.eligible,
    chosen: r.chosen,
    sent: r.sent,
    failed: r.failed,
    notSent: r.notSent,
    buyers: r.buyers,
  });
  return r;
}

/** Daily: match recent orders to the offers sent before them. */
export async function offerResultsJob(ctx: Context) {
  const r = await refreshOfferResults(ctx.offerResultsDeps());
  log('info', 'offer results matched', r);
  return r;
}
