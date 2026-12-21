import { archivePayoutReports } from '@emp/payouts';
import type { Context } from '../context';
import { log } from '../log';

/** Daily: store the CSV of each new completed payout in the payout log and prune old entries. */
export async function archivePayoutReportsJob(ctx: Context) {
  const r = await archivePayoutReports(ctx.payoutDeps());
  log(r.failed.length ? 'warn' : 'info', 'payout log', { ...r });
  if (r.failed.length && !r.archived.length) {
    throw new Error(`payout log: ${r.failed.length} payout(s) failed to generate`);
  }
  return { archived: r.archived.length, failed: r.failed.length };
}
