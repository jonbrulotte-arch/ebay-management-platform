'use server';

import { audit } from '@emp/auth';
import { parseRecipients } from '@emp/mail';
import {
  getPayoutReportSettings,
  MAX_RETENTION_WEEKS,
  MIN_RETENTION_WEEKS,
  savePayoutReportSettings,
} from '@emp/payouts';
import { back, errorMessage, isNextSignal } from '@/lib/actions';
import { assertPermission } from '@/lib/auth';
import { db, mailer } from '@/lib/server';

const PATH = '/settings';

export async function saveSettings(form: FormData) {
  try {
    const user = await assertPermission('payouts.settings');
    const { valid, invalid } = parseRecipients(String(form.get('recipients') ?? ''));
    if (invalid.length) back(PATH, 'error', `Not valid email addresses: ${invalid.join(', ')}`);
    const weeks = Number(form.get('retentionWeeks'));
    if (!Number.isInteger(weeks) || weeks < MIN_RETENTION_WEEKS || weeks > MAX_RETENTION_WEEKS) {
      back(
        PATH,
        'error',
        `Keep payouts for ${MIN_RETENTION_WEEKS} to ${MAX_RETENTION_WEEKS} weeks.`,
      );
    }
    const saved = await savePayoutReportSettings(db(), {
      enabled: form.get('enabled') === 'on',
      recipients: valid,
      retentionWeeks: weeks,
    });
    await audit(db(), { userId: user.id, action: 'settings.payout-report', details: saved });
  } catch (err) {
    if (isNextSignal(err)) throw err;
    back(PATH, 'error', errorMessage(err));
  }
  back(PATH, 'ok', 'Settings saved.');
}

export async function sendTestEmail() {
  let message: string;
  try {
    await assertPermission('payouts.settings');
    const m = mailer();
    if (!m) {
      back(
        PATH,
        'error',
        'Email is not configured: set the MS_GRAPH_* and MAIL_FROM variables in deploy/.env.',
      );
    }
    const { recipients } = await getPayoutReportSettings(db());
    if (!recipients.length) back(PATH, 'error', 'Add at least one recipient first.');
    await m!.send({
      to: recipients,
      subject: 'eBay Management Platform: test email',
      html: '<p>This is a test from the eBay Management Platform. Payout reports will arrive from this address.</p>',
    });
    message = `Test email sent from ${m!.sender} to ${recipients.join(', ')}.`;
  } catch (err) {
    if (isNextSignal(err)) throw err;
    back(PATH, 'error', errorMessage(err));
  }
  back(PATH, 'ok', message!);
}
