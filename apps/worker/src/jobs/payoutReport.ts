import { sendPayoutReports } from '@emp/payouts';
import type { Context } from '../context';
import { log } from '../log';

/** Weekly: email every succeeded payout not yet sent (see packages/payouts). */
export async function sendPayoutReportJob(ctx: Context) {
  if (!ctx.env.MS_GRAPH_CLIENT_ID || !ctx.env.MAIL_FROM) {
    log('warn', 'payout report skipped: Microsoft Graph mail is not configured');
    return;
  }
  const result = await sendPayoutReports(
    { ...ctx.payoutDeps(), mailer: ctx.mailer() },
    { trigger: 'schedule' },
  );
  log('info', 'payout report', {
    status: result.status,
    payouts: result.reports.map((r) => r.payout.payoutId),
    recipients: result.recipients.length,
    unmappedFeeTypes: [...new Set(result.reports.flatMap((r) => r.unmappedFeeTypes))],
  });
}
