import { and, desc, eq, isNotNull, isNull, like, lt, notInArray, sql } from 'drizzle-orm';
import { alert, appSetting, type Db } from '@emp/db';
import { parseRecipients, type MailMessage } from '@emp/mail';
import { JOB_TIME_ZONE } from './jobs';

export type AlertSeverity = 'critical' | 'warning' | 'info';
export type AlertRow = typeof alert.$inferSelect;

export interface AlertInput {
  /** Identifies the condition, e.g. "job:onboarding" or "return:5012345678". */
  key: string;
  category: string;
  severity: AlertSeverity;
  title: string;
  detail?: string | null;
  /** A path in the platform, e.g. "/returns". */
  link?: string | null;
}

/** Areas alerts come from, with the names shown on the Alerts page. */
export const ALERT_CATEGORIES: Record<string, string> = {
  jobs: 'Scheduled jobs',
  ebay: 'eBay connection',
  standing: 'Seller standing',
  listings: 'Listing checks',
  discontinued: 'Discontinued listings',
  returns: 'Returns and cases',
  competitors: 'Competitor prices',
  offers: 'Send Offers',
  updates: 'Listing updates',
  refresh: 'Listing Refresh',
};

const RANK: Record<AlertSeverity, number> = { info: 0, warning: 1, critical: 2 };

/**
 * Open an alert, or update the open one with the same key (so a check that keeps finding the same
 * problem doesn't pile up alerts). An alert that becomes critical is emailed again.
 */
export async function raiseAlert(
  db: Db,
  a: AlertInput,
  now = new Date(),
): Promise<{ id: number; created: boolean }> {
  const [open] = await db
    .select()
    .from(alert)
    .where(and(eq(alert.key, a.key), isNull(alert.resolvedAt)))
    .orderBy(desc(alert.id))
    .limit(1);
  if (open) {
    const escalated = RANK[a.severity] > RANK[open.severity as AlertSeverity];
    await db
      .update(alert)
      .set({
        severity: a.severity,
        title: a.title,
        detail: a.detail ?? null,
        link: a.link ?? null,
        category: a.category,
        lastSeenAt: now,
        count: sql`${alert.count} + 1`,
        ...(escalated ? { emailedAt: null, acknowledgedAt: null, acknowledgedBy: null } : {}),
      })
      .where(eq(alert.id, open.id));
    return { id: open.id, created: false };
  }
  // Someone closed this by hand while the condition still held: stay quiet unless it got worse.
  const [closed] = await db
    .select()
    .from(alert)
    .where(and(eq(alert.key, a.key), eq(alert.suppressed, true)))
    .orderBy(desc(alert.id))
    .limit(1);
  if (closed) {
    if (RANK[a.severity] <= RANK[closed.severity as AlertSeverity]) {
      await db.update(alert).set({ lastSeenAt: now }).where(eq(alert.id, closed.id));
      return { id: closed.id, created: false };
    }
    await db.update(alert).set({ suppressed: false }).where(eq(alert.key, a.key));
  }
  const [row] = await db
    .insert(alert)
    .values({
      key: a.key,
      category: a.category,
      severity: a.severity,
      title: a.title,
      detail: a.detail ?? null,
      link: a.link ?? null,
      firstSeenAt: now,
      lastSeenAt: now,
    })
    .returning({ id: alert.id });
  return { id: row!.id, created: true };
}

/** Close the open alert with this key, if any (the condition cleared). */
export async function resolveAlert(db: Db, key: string, now = new Date()): Promise<boolean> {
  const rows = await db
    .update(alert)
    .set({ resolvedAt: now })
    .where(and(eq(alert.key, key), isNull(alert.resolvedAt)))
    .returning({ id: alert.id });
  await db
    .update(alert)
    .set({ suppressed: false })
    .where(and(eq(alert.key, key), eq(alert.suppressed, true)));
  return rows.length > 0;
}

/**
 * For checks that see the whole picture each time: raise every alert in `current`, and resolve
 * the open ones whose key starts with `prefix` but weren't found this time.
 */
export async function syncAlerts(
  db: Db,
  prefix: string,
  current: AlertInput[],
  now = new Date(),
): Promise<{ raised: number; created: number; resolved: number }> {
  let created = 0;
  for (const a of current) {
    if (!a.key.startsWith(prefix)) throw new Error(`Alert key ${a.key} is outside ${prefix}`);
    if ((await raiseAlert(db, a, now)).created) created++;
  }
  const keys = current.map((a) => a.key);
  const resolved = await db
    .update(alert)
    .set({ resolvedAt: now })
    .where(
      and(
        isNull(alert.resolvedAt),
        like(alert.key, `${prefix.replace(/[%_\\]/g, '\\$&')}%`),
        keys.length ? notInArray(alert.key, keys) : undefined,
      ),
    )
    .returning({ id: alert.id });
  // Conditions that cleared lift the hold on alerts closed by hand.
  await db
    .update(alert)
    .set({ suppressed: false })
    .where(
      and(
        eq(alert.suppressed, true),
        like(alert.key, `${prefix.replace(/[%_\\]/g, '\\$&')}%`),
        keys.length ? notInArray(alert.key, keys) : undefined,
      ),
    );
  return { raised: current.length, created, resolved: resolved.length };
}

/** Someone has seen it: it leaves the badge count but stays open until the condition clears. */
export async function acknowledgeAlert(db: Db, id: number, userId: number, now = new Date()) {
  await db
    .update(alert)
    .set({ acknowledgedAt: now, acknowledgedBy: userId })
    .where(and(eq(alert.id, id), isNull(alert.resolvedAt)));
}

/**
 * Close an alert by hand (for ones no check will clear, such as a return that was dealt with).
 * A check that still finds the condition keeps it closed, unless it becomes more serious.
 */
export async function closeAlert(db: Db, id: number, userId: number, now = new Date()) {
  await db
    .update(alert)
    .set({ resolvedAt: now, acknowledgedAt: now, acknowledgedBy: userId, suppressed: true })
    .where(and(eq(alert.id, id), isNull(alert.resolvedAt)));
}

export async function listAlerts(
  db: Db,
  opts: { view: 'open' | 'closed'; category?: string; limit?: number },
): Promise<AlertRow[]> {
  return db
    .select()
    .from(alert)
    .where(
      and(
        opts.view === 'open' ? isNull(alert.resolvedAt) : isNotNull(alert.resolvedAt),
        opts.category ? eq(alert.category, opts.category) : undefined,
      ),
    )
    .orderBy(
      sql`case ${alert.severity} when 'critical' then 0 when 'warning' then 1 else 2 end`,
      desc(alert.lastSeenAt),
    )
    .limit(opts.limit ?? 500);
}

export interface AlertCounts {
  critical: number;
  warning: number;
  info: number;
  /** Open and not yet acknowledged: the sidebar badge. */
  unacknowledged: number;
}

export async function alertCounts(db: Db): Promise<AlertCounts> {
  const rows = await db
    .select({
      severity: alert.severity,
      n: sql<number>`count(*)::int`,
      unack: sql<number>`count(*) filter (where ${alert.acknowledgedAt} is null)::int`,
    })
    .from(alert)
    .where(isNull(alert.resolvedAt))
    .groupBy(alert.severity);
  const c: AlertCounts = { critical: 0, warning: 0, info: 0, unacknowledged: 0 };
  for (const r of rows) {
    if (r.severity in c) c[r.severity as AlertSeverity] = r.n;
    c.unacknowledged += r.unack;
  }
  return c;
}

/** Keep closed alerts for 180 days. */
export async function pruneAlerts(db: Db, now = new Date()) {
  // The query builder sends dates as timestamps; a Date inside raw sql`` fails in postgres-js.
  await db
    .delete(alert)
    .where(
      and(
        isNotNull(alert.resolvedAt),
        lt(alert.resolvedAt, new Date(now.getTime() - 180 * 86_400_000)),
      ),
    );
}

// ---------------------------------------------------------------- settings and email

export interface AlertSettings {
  /** Who gets alert emails. Empty: alerts show only in the platform. */
  recipients: string[];
  /** Email critical alerts as soon as they are raised. */
  emailCritical: boolean;
  /** Hour (US Eastern) for the daily digest of new warnings and notices; null for none. */
  digestHour: number | null;
}

export const DEFAULT_ALERT_SETTINGS: AlertSettings = {
  recipients: [],
  emailCritical: true,
  digestHour: 7,
};

const SETTINGS_KEY = 'alerts';
const STATE_KEY = 'alerts.state';

export function normalizeAlertSettings(raw: unknown): AlertSettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<AlertSettings>;
  const hour =
    r.digestHour === null ? null : Number(r.digestHour ?? DEFAULT_ALERT_SETTINGS.digestHour);
  return {
    recipients: Array.isArray(r.recipients)
      ? parseRecipients(r.recipients.join(',')).valid
      : DEFAULT_ALERT_SETTINGS.recipients,
    emailCritical: r.emailCritical ?? DEFAULT_ALERT_SETTINGS.emailCritical,
    digestHour: hour === null || !Number.isInteger(hour) || hour < 0 || hour > 23 ? null : hour,
  };
}

async function readSetting(db: Db, key: string) {
  const [row] = await db.select().from(appSetting).where(eq(appSetting.key, key));
  return row?.value ?? null;
}
async function writeSetting(db: Db, key: string, value: unknown) {
  await db
    .insert(appSetting)
    .values({ key, value })
    .onConflictDoUpdate({ target: appSetting.key, set: { value, updatedAt: new Date() } });
}

export async function getAlertSettings(db: Db): Promise<AlertSettings> {
  return normalizeAlertSettings(await readSetting(db, SETTINGS_KEY));
}
export async function saveAlertSettings(db: Db, s: AlertSettings): Promise<AlertSettings> {
  const n = normalizeAlertSettings(s);
  await writeSetting(db, SETTINGS_KEY, n);
  return n;
}

/** Date and hour in US Eastern. */
export function easternClock(now: Date): { date: string; hour: number } {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: JOB_TIME_ZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(now)
      .map((x) => [x.type, x.value]),
  );
  return { date: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) };
}

const esc = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );

const COLOR: Record<string, string> = { critical: '#b91c1c', warning: '#a16207', info: '#1d4ed8' };

/** The HTML of an alert email. */
export function alertEmailHtml(
  heading: string,
  intro: string,
  alerts: Pick<AlertRow, 'severity' | 'category' | 'title' | 'detail' | 'link' | 'firstSeenAt'>[],
  baseUrl: string,
): string {
  const rows = alerts
    .map(
      (a) => `<tr>
  <td style="padding:8px;border-top:1px solid #e5e7eb;color:${COLOR[a.severity] ?? '#374151'};font-weight:600;text-transform:capitalize">${esc(a.severity)}</td>
  <td style="padding:8px;border-top:1px solid #e5e7eb;color:#6b7280">${esc(ALERT_CATEGORIES[a.category] ?? a.category)}</td>
  <td style="padding:8px;border-top:1px solid #e5e7eb;color:#111827">${
    a.link
      ? `<a href="${esc(baseUrl + a.link)}" style="color:#2563eb">${esc(a.title)}</a>`
      : esc(a.title)
  }${a.detail ? `<div style="color:#6b7280;font-size:13px">${esc(a.detail)}</div>` : ''}</td>
</tr>`,
    )
    .join('');
  return `<div style="font-family:Arial,sans-serif;font-size:14px;color:#374151">
<h2 style="color:#111827;font-size:18px">${esc(heading)}</h2>
<p>${esc(intro)}</p>
<table style="border-collapse:collapse;width:100%;max-width:760px">${rows}</table>
<p style="margin-top:16px"><a href="${esc(baseUrl)}/alerts" style="color:#2563eb">Open the Alerts page</a></p>
<p style="color:#9ca3af;font-size:12px">Sent by the eBay Management Platform. Change who gets these in Alerts → Settings.</p>
</div>`;
}

export interface AlertMailDeps {
  db: Db;
  /** Null when email isn't configured. */
  send: ((m: MailMessage) => Promise<void>) | null;
  baseUrl: string;
  now?: () => Date;
}

export type AlertMailResult =
  { status: 'skipped'; reason: string } | { status: 'done'; critical: number; digest: number };

/** Email new critical alerts now, and once a day a digest of the other new alerts. */
export async function sendAlertEmails(deps: AlertMailDeps): Promise<AlertMailResult> {
  const { db } = deps;
  const now = deps.now?.() ?? new Date();
  const settings = await getAlertSettings(db);
  if (!settings.recipients.length) return { status: 'skipped', reason: 'no recipients' };
  if (!deps.send) return { status: 'skipped', reason: 'email is not configured' };
  const base = deps.baseUrl.replace(/\/$/, '');
  let critical = 0;
  let digest = 0;

  if (settings.emailCritical) {
    const due = await db
      .select()
      .from(alert)
      .where(and(isNull(alert.resolvedAt), isNull(alert.emailedAt), eq(alert.severity, 'critical')))
      .orderBy(alert.firstSeenAt);
    if (due.length) {
      await deps.send({
        to: settings.recipients,
        subject:
          due.length === 1
            ? `eBay platform alert: ${due[0]!.title}`
            : `eBay platform: ${due.length} critical alerts`,
        html: alertEmailHtml(
          'Needs attention now',
          due.length === 1 ? 'A critical alert was raised:' : 'These critical alerts were raised:',
          due,
          base,
        ),
      });
      await db
        .update(alert)
        .set({ emailedAt: now })
        .where(
          sql`${alert.id} in (${sql.join(
            due.map((d) => sql`${d.id}`),
            sql`, `,
          )})`,
        );
      critical = due.length;
    }
  }

  if (settings.digestHour !== null) {
    const clock = easternClock(now);
    const state = ((await readSetting(db, STATE_KEY)) ?? {}) as { lastDigestDate?: string };
    if (clock.hour >= settings.digestHour && state.lastDigestDate !== clock.date) {
      await writeSetting(db, STATE_KEY, { ...state, lastDigestDate: clock.date });
      const fresh = await db
        .select()
        .from(alert)
        .where(
          and(
            isNull(alert.resolvedAt),
            isNull(alert.emailedAt),
            sql`${alert.severity} <> 'critical'`,
          ),
        )
        .orderBy(sql`case ${alert.severity} when 'warning' then 0 else 1 end`, alert.firstSeenAt);
      if (fresh.length) {
        const counts = await alertCounts(db);
        await deps.send({
          to: settings.recipients,
          subject: `eBay platform: ${fresh.length} new alert${fresh.length === 1 ? '' : 's'}`,
          html: alertEmailHtml(
            'Daily alert digest',
            `New since the last digest. Open now: ${counts.critical} critical, ${counts.warning} warnings, ${counts.info} notices.`,
            fresh,
            base,
          ),
        });
        await db
          .update(alert)
          .set({ emailedAt: now })
          .where(
            sql`${alert.id} in (${sql.join(
              fresh.map((d) => sql`${d.id}`),
              sql`, `,
            )})`,
          );
        digest = fresh.length;
      }
    }
  }
  return { status: 'done', critical, digest };
}
