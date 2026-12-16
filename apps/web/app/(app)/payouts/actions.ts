'use server';

import { archivePayoutReports, sendPayoutReports } from '@emp/payouts';
import { assertPermission } from '@/lib/auth';
import { back, errorMessage, isNextSignal } from '@/lib/actions';
import { mailer, payoutDeps } from '@/lib/server';

const PATH = '/payouts';
const NO_MAIL =
  'Email is not configured: set the MS_GRAPH_* and MAIL_FROM variables in deploy/.env.';

/** Fetch any completed payouts the log is missing (normally done daily by the worker). */
export async function refreshLog() {
  let message: string;
  try {
    await assertPermission('payouts.send');
    const r = await archivePayoutReports(payoutDeps());
    message =
      (r.archived.length
        ? `Added ${r.archived.length} payout${r.archived.length === 1 ? '' : 's'} to the log.`
        : 'The log is up to date.') +
      (r.pruned ? ` Removed ${r.pruned} older than ${r.retentionWeeks} weeks.` : '') +
      (r.failed.length ? ` ${r.failed.length} failed: ${r.failed[0]!.error}` : '');
  } catch (err) {
    if (isNextSignal(err)) throw err;
    back(PATH, 'error', errorMessage(err));
  }
  back(PATH, 'ok', message!);
}

/** Email one payout's report (or the latest one) to the saved recipients. */
export async function emailPayout(form: FormData) {
  let message: string;
  try {
    const user = await assertPermission('payouts.send');
    const m = mailer();
    if (!m) back(PATH, 'error', NO_MAIL);
    const deps = payoutDeps();
    let payoutId = String(form.get('payoutId') ?? '');
    if (!payoutId) {
      const now = new Date();
      const latest = (
        await deps.finances.getPayouts(new Date(now.getTime() - 45 * 86_400_000), now)
      )
        .filter((p) => p.payoutStatus === 'SUCCEEDED')
        .sort((a, b) => Date.parse(b.payoutDate) - Date.parse(a.payoutDate))[0];
      if (!latest) back(PATH, 'error', 'No completed payouts in the last 45 days.');
      payoutId = latest!.payoutId;
    }
    const r = await sendPayoutReports(
      { ...deps, mailer: m! },
      { trigger: 'manual', payoutIds: [payoutId], userId: user.id },
    );
    message =
      r.status === 'sent'
        ? `Sent ${r.reports.map((x) => x.fileName).join(', ')} to ${r.recipients.join(', ')}.`
        : r.status === 'no-recipients'
          ? 'Add at least one recipient in Settings first.'
          : `Nothing sent (${r.status}).`;
  } catch (err) {
    if (isNextSignal(err)) throw err;
    back(PATH, 'error', errorMessage(err));
  }
  back(PATH, 'ok', message!);
}
