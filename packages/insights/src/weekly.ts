/**
 * The weekly management email: last Monday–Sunday (US Eastern) at a glance, sent on the day and
 * hour set in Alerts → Email settings (Monday 7 AM by default).
 */
import { and, count, eq, gte, isNull, lt, sql } from 'drizzle-orm';
import { alert, appSetting, ebayReturn, offerSale, offerSent, type Db } from '@emp/db';
import type { AnalyticsClient, FulfillmentOrder, StandardsProfile } from '@emp/ebay';
import type { MailMessage } from '@emp/mail';
import { easternClock, getAlertSettings, JOB_TIME_ZONE } from '@emp/ops';
import { competitorRows, isUndercut } from './competitors';
import { discontinuedCounts } from './discontinued';
import { checkSummary, CHECKS, checkNames } from './listingChecks';
import { latestStanding, levelLabel, mainProfile } from './standing';
import { returnsSummary } from './returns';

const SETTINGS_KEY = 'weekly';
const STATE_KEY = 'weekly.state';
export const WEEKDAYS = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
];

export interface WeeklySettings {
  enabled: boolean;
  /** Empty: the alert email recipients. */
  recipients: string[];
  /** 0 = Sunday … 6 = Saturday, Eastern. */
  day: number;
  hour: number;
}
export const DEFAULT_WEEKLY: WeeklySettings = { enabled: true, recipients: [], day: 1, hour: 7 };

export function normalizeWeeklySettings(raw: unknown): WeeklySettings {
  const r = (raw ?? {}) as Partial<WeeklySettings>;
  const int = (v: unknown, lo: number, hi: number, d: number) =>
    Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi ? (v as number) : d;
  return {
    enabled: typeof r.enabled === 'boolean' ? r.enabled : DEFAULT_WEEKLY.enabled,
    recipients: Array.isArray(r.recipients)
      ? r.recipients.filter((x): x is string => typeof x === 'string' && x.includes('@'))
      : [],
    day: int(r.day, 0, 6, DEFAULT_WEEKLY.day),
    hour: int(r.hour, 0, 23, DEFAULT_WEEKLY.hour),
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
export const getWeeklySettings = async (db: Db) =>
  normalizeWeeklySettings(await readSetting(db, SETTINGS_KEY));
export async function saveWeeklySettings(db: Db, s: WeeklySettings) {
  const n = normalizeWeeklySettings(s);
  await writeSetting(db, SETTINGS_KEY, n);
  return n;
}

/** Minutes the time zone is ahead of UTC at `at` (Eastern: -300 or -240). */
function tzOffset(at: Date, tz = JOB_TIME_ZONE) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
      .formatToParts(at)
      .map((x) => [x.type, x.value]),
  );
  const asUtc = Date.UTC(+p.year!, +p.month! - 1, +p.day!, +p.hour!, +p.minute!, +p.second!);
  return Math.round((asUtc - at.getTime()) / 60_000);
}
/** Midnight Eastern at the start of YYYY-MM-DD, as an instant. */
export function easternMidnight(ymd: string): Date {
  const [y, m, d] = ymd.split('-').map(Number);
  const guess = Date.UTC(y!, m! - 1, d!);
  // Two passes, so a day that starts or ends daylight saving time comes out right.
  const first = guess - tzOffset(new Date(guess)) * 60_000;
  return new Date(guess - tzOffset(new Date(first)) * 60_000);
}
const addDays = (ymd: string, n: number) =>
  new Date(Date.parse(`${ymd}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const weekday = (ymd: string) => new Date(`${ymd}T12:00:00Z`).getUTCDay();

/** Last Monday–Sunday (Eastern) before `now`, and the week before it. */
export function lastWeek(now: Date) {
  const today = easternClock(now).date;
  const monday = addDays(today, -((weekday(today) + 6) % 7));
  const start = addDays(monday, -7);
  const end = addDays(monday, -1);
  const prevStart = addDays(start, -7);
  return {
    start,
    end,
    from: easternMidnight(start),
    to: easternMidnight(monday),
    prevStart,
    prevEnd: addDays(start, -1),
    prevFrom: easternMidnight(prevStart),
  };
}

export interface SalesTotals {
  orders: number;
  units: number;
  revenue: number;
}

/** Order totals in [from, to), cancelled orders left out. Exported for tests. */
export function salesTotals(orders: FulfillmentOrder[], from: Date, to: Date) {
  const totals: SalesTotals = { orders: 0, units: 0, revenue: 0 };
  const items = new Map<
    string,
    { itemId: string; sku: string | null; title: string; units: number; revenue: number }
  >();
  for (const o of orders) {
    const at = o.creationDate ? new Date(o.creationDate) : null;
    if (!at || at < from || at >= to || /CANCEL/i.test(o.cancelStatus?.cancelState ?? '')) continue;
    totals.orders++;
    for (const li of o.lineItems ?? []) {
      const q = li.quantity ?? 1;
      const v = Number(li.lineItemCost?.value) || 0;
      totals.units += q;
      totals.revenue += v;
      const key = li.legacyItemId ?? li.lineItemId;
      const row = items.get(key) ?? {
        itemId: li.legacyItemId ?? '',
        sku: li.sku ?? null,
        title: li.title ?? '',
        units: 0,
        revenue: 0,
      };
      row.units += q;
      row.revenue += v;
      items.set(key, row);
    }
  }
  totals.revenue = Math.round(totals.revenue * 100) / 100;
  const top = [...items.values()].sort((a, b) => b.units - a.units || b.revenue - a.revenue);
  return { totals, top: top.slice(0, 10) };
}

export interface WeeklyDeps {
  db: Db;
  fulfillment: { searchOrders(from: Date, to: Date): Promise<FulfillmentOrder[]> };
  analytics: Pick<AnalyticsClient, 'storeTraffic'>;
  send: ((m: MailMessage) => Promise<void>) | null;
  baseUrl: string;
  now?: () => Date;
}

export type WeeklyReport = Awaited<ReturnType<typeof buildWeeklyReport>>;

/** Everything the email shows. Each part that can't be read is left out rather than failing. */
export async function buildWeeklyReport(deps: WeeklyDeps) {
  const now = deps.now?.() ?? new Date();
  const w = lastWeek(now);
  const safe = async <T>(fn: () => Promise<T>): Promise<T | null> => {
    try {
      return await fn();
    } catch {
      return null;
    }
  };
  const orders = await safe(() => deps.fulfillment.searchOrders(w.prevFrom, w.to));
  const sales = orders ? salesTotals(orders, w.from, w.to) : null;
  const prevSales = orders ? salesTotals(orders, w.prevFrom, w.from).totals : null;
  const traffic = await safe(() => deps.analytics.storeTraffic(w.start, w.end));
  const prevTraffic = await safe(() => deps.analytics.storeTraffic(w.prevStart, w.prevEnd));
  const standing = await latestStanding(deps.db);
  const profiles = (standing?.profiles ?? []) as StandardsProfile[];
  const returns = await returnsSummary(deps.db, now);
  const [weekReturns] = await deps.db
    .select({
      n: count(),
      refunds: sql<string | null>`sum(${ebayReturn.refund})`,
    })
    .from(ebayReturn)
    .where(and(gte(ebayReturn.createdAt, w.from), lt(ebayReturn.createdAt, w.to)));
  const [offers] = await deps.db
    .select({
      sent: count(),
      buyers: sql<number>`coalesce(sum(${offerSent.buyers}), 0)::int`,
    })
    .from(offerSent)
    .where(
      and(eq(offerSent.status, 'sent'), gte(offerSent.sentAt, w.from), lt(offerSent.sentAt, w.to)),
    );
  const [offerSales] = await deps.db
    .select({
      sales: count(),
      revenue: sql<string>`coalesce(sum(${offerSale.quantity} * ${offerSale.unitPrice}), 0)`,
    })
    .from(offerSale)
    .where(
      and(eq(offerSale.match, 'offer'), gte(offerSale.soldAt, w.from), lt(offerSale.soldAt, w.to)),
    );
  const checks = await checkSummary(deps.db);
  const discontinued = await discontinuedCounts(deps.db);
  const undercut = (await competitorRows(deps.db)).filter(isUndercut).length;
  const openAlerts = await deps.db
    .select({ severity: alert.severity, title: alert.title, link: alert.link })
    .from(alert)
    .where(isNull(alert.resolvedAt));
  return {
    week: w,
    sales,
    prevSales,
    traffic,
    prevTraffic,
    standing: standing
      ? {
          level: mainProfile(profiles, 'CURRENT')?.standardsLevel ?? null,
          projected: mainProfile(profiles, 'PROJECTED')?.standardsLevel ?? null,
        }
      : null,
    returns: {
      ...returns,
      week: weekReturns?.n ?? 0,
      weekRefunds: Number(weekReturns?.refunds ?? 0),
    },
    offers: {
      sent: offers?.sent ?? 0,
      buyers: offers?.buyers ?? 0,
      sales: offerSales?.sales ?? 0,
      revenue: Number(offerSales?.revenue ?? 0),
    },
    listings: {
      problems: checkNames
        .filter((c) => CHECKS[c].severity !== 'info' && checks.counts[c])
        .map((c) => ({ label: CHECKS[c].label, count: checks.counts[c] })),
      discontinuedReady: discontinued.ready,
      undercut,
    },
    alerts: {
      critical: openAlerts.filter((a) => a.severity === 'critical'),
      warnings: openAlerts.filter((a) => a.severity === 'warning').length,
    },
  };
}

const esc = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );
const usd = (n: number) => n.toLocaleString('en-US', { style: 'currency', currency: 'USD' });
const int = (n: number) => n.toLocaleString('en-US');
const day = (ymd: string) =>
  new Date(`${ymd}T12:00:00Z`).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });

function change(now: number, before: number | null | undefined) {
  if (before === null || before === undefined || before === 0) return '';
  const c = (100 * (now - before)) / before;
  const color = c >= 0 ? '#15803d' : '#b91c1c';
  return ` <span style="color:${color};font-size:12px">${c >= 0 ? '+' : ''}${c.toFixed(0)}%</span>`;
}

export function weeklyEmailHtml(r: WeeklyReport, baseUrl: string): string {
  const td = 'padding:6px 8px;border-top:1px solid #e5e7eb';
  const row = (label: string, value: string, link?: string) =>
    `<tr><td style="${td};color:#6b7280">${esc(label)}</td><td style="${td};color:#111827;font-weight:600">${value}${
      link
        ? ` <a href="${esc(baseUrl + link)}" style="color:#2563eb;font-weight:400;font-size:12px">Open</a>`
        : ''
    }</td></tr>`;
  const section = (title: string, rows: string) =>
    `<h3 style="color:#111827;font-size:15px;margin:20px 0 6px">${esc(title)}</h3><table style="border-collapse:collapse;width:100%;max-width:640px">${rows}</table>`;
  const t = r.traffic;
  const pt = r.prevTraffic;
  const parts: string[] = [];
  if (r.sales) {
    const p = r.prevSales;
    parts.push(
      section(
        'Sales',
        row('Orders', `${int(r.sales.totals.orders)}${change(r.sales.totals.orders, p?.orders)}`) +
          row('Units', `${int(r.sales.totals.units)}${change(r.sales.totals.units, p?.units)}`) +
          row(
            'Item sales',
            `${usd(r.sales.totals.revenue)}${change(r.sales.totals.revenue, p?.revenue)}`,
          ),
      ),
    );
  } else parts.push(section('Sales', row('Orders', 'Could not be read from eBay this time')));
  if (t)
    parts.push(
      section(
        'Traffic',
        row(
          'Impressions',
          `${int(t.LISTING_IMPRESSION_TOTAL ?? 0)}${change(t.LISTING_IMPRESSION_TOTAL ?? 0, pt?.LISTING_IMPRESSION_TOTAL)}`,
        ) +
          row(
            'Listing views',
            `${int(t.LISTING_VIEWS_TOTAL ?? 0)}${change(t.LISTING_VIEWS_TOTAL ?? 0, pt?.LISTING_VIEWS_TOTAL)}`,
            '/listings/performance',
          ),
      ),
    );
  if (r.sales?.top.length)
    parts.push(
      section(
        'Best sellers',
        r.sales.top
          .map((x) =>
            row(`${x.title}${x.sku ? ` (${x.sku})` : ''}`, `${int(x.units)} · ${usd(x.revenue)}`),
          )
          .join(''),
      ),
    );
  parts.push(
    section(
      'Account health',
      row(
        'Seller level',
        r.standing ? esc(levelLabel(r.standing.level)) : 'Not read yet',
        '/health',
      ) + (r.standing ? row('Projected', esc(levelLabel(r.standing.projected))) : ''),
    ),
  );
  parts.push(
    section(
      'Returns',
      row('Opened this week', `${int(r.returns.week)} · ${usd(r.returns.weekRefunds)} refunds`) +
        row('Waiting on you now', int(r.returns.needsResponse), '/returns') +
        row('Open cases', int(r.returns.openCases), '/returns?view=cases'),
    ),
  );
  parts.push(
    section(
      'Send Offers',
      row('Offers sent', `${int(r.offers.sent)} to ${int(r.offers.buyers)} buyers`) +
        row(
          'Offer sales',
          `${int(r.offers.sales)} · ${usd(r.offers.revenue)}`,
          '/offers?view=results',
        ),
    ),
  );
  parts.push(
    section(
      'Listings',
      r.listings.problems.map((p) => row(p.label, int(p.count), '/listings')).join('') +
        row(
          'Discontinued, ready to end',
          int(r.listings.discontinuedReady),
          '/listings/discontinued',
        ) +
        row('Undercut by other sellers', int(r.listings.undercut), '/competitors'),
    ),
  );
  parts.push(
    section(
      'Open alerts',
      row('Critical', int(r.alerts.critical.length), '/alerts') +
        r.alerts.critical
          .slice(0, 10)
          .map((a) => `<tr><td colspan="2" style="${td};color:#b91c1c">${esc(a.title)}</td></tr>`)
          .join('') +
        row('Warnings', int(r.alerts.warnings)),
    ),
  );
  return `<div style="font-family:Arial,sans-serif;font-size:14px;color:#374151">
<h2 style="color:#111827;font-size:18px">eBay weekly report: ${day(r.week.start)} – ${day(r.week.end)}</h2>
<p style="color:#6b7280">Monday to Sunday, US Eastern. Changes are against the week before.</p>
${parts.join('\n')}
<p style="color:#9ca3af;font-size:12px;margin-top:20px">Sent by the eBay Management Platform. Change who gets it, and when, in Alerts → Email settings.</p>
</div>`;
}

export async function weeklyRecipients(db: Db) {
  const s = await getWeeklySettings(db);
  return s.recipients.length ? s.recipients : (await getAlertSettings(db)).recipients;
}

/** Build and send the report now, to `to` or the usual recipients. */
export async function sendWeeklyEmail(deps: WeeklyDeps, to?: string[]) {
  if (!deps.send) throw new Error('Email is not configured on the server.');
  const recipients = to ?? (await weeklyRecipients(deps.db));
  if (!recipients.length) throw new Error('No recipients: add some in Alerts → Email settings.');
  const report = await buildWeeklyReport(deps);
  await deps.send({
    to: recipients,
    subject: `eBay weekly report: ${day(report.week.start)} – ${day(report.week.end)}`,
    html: weeklyEmailHtml(report, deps.baseUrl),
  });
  return { recipients: recipients.length, week: report.week.start };
}

/** Hourly: send once a week, on the set day, at or after the set hour (Eastern). */
export async function runWeeklyEmail(deps: WeeklyDeps) {
  const now = deps.now?.() ?? new Date();
  const s = await getWeeklySettings(deps.db);
  if (!s.enabled) return { status: 'off' as const };
  const clock = easternClock(now);
  if (weekday(clock.date) !== s.day || clock.hour < s.hour) return { status: 'not-due' as const };
  const week = lastWeek(now).start;
  const state = ((await readSetting(deps.db, STATE_KEY)) ?? {}) as { lastWeek?: string };
  if (state.lastWeek === week) return { status: 'already-sent' as const };
  if (!deps.send || !(await weeklyRecipients(deps.db)).length)
    return { status: 'no-recipients' as const };
  const r = await sendWeeklyEmail(deps);
  await writeSetting(deps.db, STATE_KEY, { lastWeek: week, sentAt: now.toISOString() });
  return { status: 'sent' as const, ...r };
}
