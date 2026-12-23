'use server';

import { audit } from '@emp/auth';
import { parseRecipients } from '@emp/mail';
import {
  acknowledgeAlert,
  alertEmailHtml,
  closeAlert,
  getAlertSettings,
  saveAlertSettings,
} from '@emp/ops';
import { back, errorMessage, isNextSignal } from '@/lib/actions';
import { assertPermission } from '@/lib/auth';
import { loadEnv } from '@emp/config';
import { db, mailer, weeklyDeps } from '@/lib/server';
import { getWeeklySettings, saveWeeklySettings, sendWeeklyEmail } from '@emp/insights';

async function run(path: string, fn: () => Promise<string>): Promise<never> {
  let message: string;
  try {
    message = await fn();
  } catch (err) {
    if (isNextSignal(err)) throw err;
    back(path, 'error', errorMessage(err));
  }
  back(path, 'ok', message);
}

const ids = (form: FormData) =>
  form
    .getAll('id')
    .map(Number)
    .filter((n) => Number.isInteger(n) && n > 0);

const backTo = (form: FormData) => {
  const p = String(form.get('back') ?? '/alerts');
  return p.startsWith('/alerts') ? p : '/alerts';
};

export async function acknowledgeAlerts(form: FormData) {
  await run(backTo(form), async () => {
    const user = await assertPermission('alerts.manage');
    const list = ids(form);
    if (!list.length) throw new Error('Tick the alerts first.');
    for (const id of list) await acknowledgeAlert(db(), id, user.id);
    await audit(db(), { userId: user.id, action: 'alerts.acknowledge', details: { ids: list } });
    return `Acknowledged ${list.length} alert${list.length === 1 ? '' : 's'}.`;
  });
}

export async function closeAlerts(form: FormData) {
  await run(backTo(form), async () => {
    const user = await assertPermission('alerts.manage');
    const list = ids(form);
    if (!list.length) throw new Error('Tick the alerts first.');
    for (const id of list) await closeAlert(db(), id, user.id);
    await audit(db(), { userId: user.id, action: 'alerts.close', details: { ids: list } });
    return `Closed ${list.length} alert${list.length === 1 ? '' : 's'}. If the problem is still there, the next check opens it again.`;
  });
}

export async function saveAlertSettingsAction(form: FormData) {
  await run('/alerts/settings', async () => {
    const user = await assertPermission('alerts.manage');
    const { valid, invalid } = parseRecipients(String(form.get('recipients') ?? ''));
    if (invalid.length) throw new Error(`Not email addresses: ${invalid.join(', ')}`);
    const hour = String(form.get('digestHour') ?? 'none');
    const before = await getAlertSettings(db());
    const saved = await saveAlertSettings(db(), {
      recipients: valid,
      emailCritical: form.get('emailCritical') === 'on',
      digestHour: hour === 'none' ? null : Number(hour),
    });
    await audit(db(), {
      userId: user.id,
      action: 'alerts.settings',
      details: { before, after: saved },
    });
    return saved.recipients.length
      ? 'Saved.'
      : 'Saved. With no recipients, alerts show only on the Alerts page.';
  });
}

export async function sendTestAlertEmail() {
  await run('/alerts/settings', async () => {
    await assertPermission('alerts.manage');
    const { recipients } = await getAlertSettings(db());
    if (!recipients.length) throw new Error('Add at least one recipient and save first.');
    const m = mailer();
    if (!m) throw new Error('Email is not configured on the server (see Settings).');
    const base = loadEnv().APP_BASE_URL;
    await m.send({
      to: recipients,
      subject: 'eBay platform: test alert email',
      html: alertEmailHtml(
        'Test alert email',
        'Alert emails will look like this.',
        [
          {
            severity: 'warning',
            category: 'jobs',
            title: 'This is a test',
            detail: 'Nothing needs doing.',
            link: '/alerts',
            firstSeenAt: new Date(),
          },
        ],
        base.replace(/\/$/, ''),
      ),
    });
    return `Test email sent to ${recipients.join(', ')}.`;
  });
}

export async function saveWeeklySettingsAction(form: FormData) {
  await run('/alerts/settings', async () => {
    const user = await assertPermission('alerts.manage');
    const { valid, invalid } = parseRecipients(String(form.get('weeklyRecipients') ?? ''));
    if (invalid.length) throw new Error(`Not email addresses: ${invalid.join(', ')}`);
    const before = await getWeeklySettings(db());
    const saved = await saveWeeklySettings(db(), {
      enabled: form.get('weeklyEnabled') === 'on',
      recipients: valid,
      day: Number(form.get('weeklyDay')),
      hour: Number(form.get('weeklyHour')),
    });
    await audit(db(), {
      userId: user.id,
      action: 'weekly.settings',
      details: { before, after: saved },
    });
    return 'Saved the weekly report settings.';
  });
}

/** Build last week's report now and send it to the person asking. */
export async function sendWeeklyToMe() {
  await run('/alerts/settings', async () => {
    const user = await assertPermission('alerts.manage');
    const r = await sendWeeklyEmail(weeklyDeps(), [user.email]);
    return `Sent the report for the week of ${r.week} to ${user.email}.`;
  });
}
