import { pruneAlerts, pruneJobRuns, sendAlertEmails } from '@emp/ops';
import type { Context } from '../context';
import { log } from '../log';

/** Every 10 minutes: email new critical alerts, and the daily digest at its hour. */
export async function alertsEmailJob(ctx: Context) {
  const mailOk = !!(ctx.env.MS_GRAPH_CLIENT_ID && ctx.env.MAIL_FROM);
  const mailer = mailOk ? ctx.mailer() : null;
  const r = await sendAlertEmails({
    db: ctx.db,
    send: mailer ? (m) => mailer.send(m) : null,
    baseUrl: ctx.env.APP_BASE_URL,
  });
  if (r.status === 'done' && (r.critical || r.digest)) log('info', 'alert emails sent', r);
  await pruneAlerts(ctx.db);
  await pruneJobRuns(ctx.db);
  return r;
}
