'use server';

import { redirect } from 'next/navigation';
import { parseRecipients } from '@emp/mail';
import { getPayoutReportSettings, savePayoutReportSettings, sendPayoutReports } from '@emp/payouts';
import { db, mailer, payoutDeps } from '@/lib/server';

const back = (kind: 'ok' | 'error', message: string): never =>
  redirect(`/settings?${kind}=${encodeURIComponent(message)}`);

export async function saveSettings(form: FormData) {
  const { valid, invalid } = parseRecipients(String(form.get('recipients') ?? ''));
  if (invalid.length) back('error', `Not valid email addresses: ${invalid.join(', ')}`);
  await savePayoutReportSettings(db(), {
    enabled: form.get('enabled') === 'on',
    recipients: valid,
  });
  back('ok', 'Settings saved.');
}

export async function sendTestEmail() {
  const m = mailer();
  if (!m)
    back(
      'error',
      'Email is not configured: set the MS_GRAPH_* and MAIL_FROM variables in deploy/.env.',
    );
  const { recipients } = await getPayoutReportSettings(db());
  if (!recipients.length) back('error', 'Add at least one recipient first.');
  let message: string;
  try {
    await m!.send({
      to: recipients,
      subject: 'eBay Management Platform: test email',
      html: '<p>This is a test from the eBay Management Platform. Payout reports will arrive from this address.</p>',
    });
    message = `Test email sent from ${m!.sender} to ${recipients.join(', ')}.`;
  } catch (err) {
    back('error', err instanceof Error ? err.message : String(err));
  }
  back('ok', message!);
}

export async function sendLatestPayout() {
  const m = mailer();
  if (!m)
    back(
      'error',
      'Email is not configured: set the MS_GRAPH_* and MAIL_FROM variables in deploy/.env.',
    );
  let message: string;
  try {
    const deps = payoutDeps();
    const now = new Date();
    const payouts = await deps.finances.getPayouts(new Date(now.getTime() - 45 * 86_400_000), now);
    const latest = payouts
      .filter((p) => p.payoutStatus === 'SUCCEEDED')
      .sort((a, b) => Date.parse(b.payoutDate) - Date.parse(a.payoutDate))[0];
    if (!latest) back('error', 'No completed payouts in the last 45 days.');
    const r = await sendPayoutReports(
      { ...deps, mailer: m! },
      { trigger: 'manual', payoutIds: [latest!.payoutId] },
    );
    message =
      r.status === 'sent'
        ? `Sent ${r.reports.map((x) => x.fileName).join(', ')} to ${r.recipients.join(', ')}.`
        : r.status === 'no-recipients'
          ? 'Add at least one recipient first.'
          : `Nothing sent (${r.status}).`;
  } catch (err) {
    if (err && typeof err === 'object' && 'digest' in err) throw err; // redirect() from above
    back('error', err instanceof Error ? err.message : String(err));
  }
  back('ok', message!);
}
