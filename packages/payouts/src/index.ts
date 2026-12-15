/**
 * Weekly eBay payout report: rebuild eBay's per-payout transaction CSV for every payout not yet
 * sent, and email them (one attachment per payout) to the recipients set on the Settings page.
 */
import { desc, eq, getTableColumns, inArray, lt } from 'drizzle-orm';
import {
  appSetting,
  auditEvent,
  ebayConnection,
  payoutReportFile,
  payoutReportSent,
  type Db,
} from '@emp/db';
import {
  type AccountClient,
  buildPayoutReport,
  type FinancesClient,
  type FulfillmentClient,
  type Payout,
  payoutReportFileName,
  transactionOrderId,
} from '@emp/ebay';
import type { GraphMailer } from '@emp/mail';

// ---------------------------------------------------------------------------------------------
// Settings

export interface PayoutReportSettings {
  enabled: boolean;
  recipients: string[];
  /** How many weeks of payout CSVs the payout log keeps. */
  retentionWeeks: number;
}

export const MIN_RETENTION_WEEKS = 1;
export const MAX_RETENTION_WEEKS = 104;

const SETTINGS_KEY = 'payoutReport';
export const DEFAULT_PAYOUT_REPORT_SETTINGS: PayoutReportSettings = {
  enabled: true,
  recipients: [],
  retentionWeeks: 12,
};

export async function getPayoutReportSettings(db: Db): Promise<PayoutReportSettings> {
  const [row] = await db.select().from(appSetting).where(eq(appSetting.key, SETTINGS_KEY));
  const s = {
    ...DEFAULT_PAYOUT_REPORT_SETTINGS,
    ...((row?.value as Partial<PayoutReportSettings>) ?? {}),
  };
  return { ...s, retentionWeeks: clampWeeks(s.retentionWeeks) };
}

/** Save settings; fields left out keep their current value. */
export async function savePayoutReportSettings(
  db: Db,
  changes: Partial<PayoutReportSettings>,
): Promise<PayoutReportSettings> {
  const current = await getPayoutReportSettings(db);
  const settings = { ...current, ...changes };
  settings.retentionWeeks = clampWeeks(settings.retentionWeeks);
  await db
    .insert(appSetting)
    .values({ key: SETTINGS_KEY, value: settings })
    .onConflictDoUpdate({
      target: appSetting.key,
      set: { value: settings, updatedAt: new Date() },
    });
  return settings;
}

function clampWeeks(n: unknown): number {
  const w = Math.round(Number(n));
  if (!Number.isFinite(w)) return DEFAULT_PAYOUT_REPORT_SETTINGS.retentionWeeks;
  return Math.min(MAX_RETENTION_WEEKS, Math.max(MIN_RETENTION_WEEKS, w));
}

// ---------------------------------------------------------------------------------------------
// Building one report

export interface PayoutDeps {
  db: Db;
  finances: FinancesClient;
  fulfillment: FulfillmentClient;
  /** For the Store level in the subscription fee description; optional. */
  account?: AccountClient;
  /** Time zone for dates inside the report. */
  timeZone: string;
  /** Time zone used to date the file name (the business's local date). */
  fileTimeZone?: string;
  now?: () => Date;
}

export interface GeneratedPayoutReport {
  payout: Payout;
  fileName: string;
  csv: string;
  rowCount: number;
  transactionCount: number;
  unmappedFeeTypes: string[];
}

export async function sellerUsername(db: Db): Promise<string> {
  const [c] = await db
    .select({ username: ebayConnection.ebayUsername })
    .from(ebayConnection)
    .where(eq(ebayConnection.id, 1));
  if (!c) throw new Error('eBay is not connected');
  return c.username ?? '--';
}

export async function generatePayoutReport(
  deps: PayoutDeps,
  payoutOrId: Payout | string,
  opts: { order?: 'date' | 'api' } = {},
): Promise<GeneratedPayoutReport> {
  const payout =
    typeof payoutOrId === 'string' ? await deps.finances.getPayout(payoutOrId) : payoutOrId;
  const transactions = await deps.finances.getPayoutTransactions(payout.payoutId);
  const orderIds = transactions.map(transactionOrderId).filter((id): id is string => !!id);
  const orders = orderIds.length ? await deps.fulfillment.getOrders(orderIds) : [];
  const storeLevel = transactions.some((t) => t.transactionId.startsWith('INVOICE-'))
    ? await deps.account?.storeLevel().catch(() => undefined)
    : undefined;
  const report = buildPayoutReport({
    payout,
    sellerUsername: await sellerUsername(deps.db),
    transactions,
    orders,
    timeZone: deps.timeZone,
    storeLevel,
    order: opts.order,
  });
  return {
    payout,
    fileName: payoutReportFileName(
      payout.payoutId,
      (deps.now ?? (() => new Date()))(),
      deps.fileTimeZone ?? 'America/New_York',
    ),
    csv: report.csv,
    rowCount: report.rows.length,
    transactionCount: transactions.length,
    unmappedFeeTypes: report.unmappedFeeTypes,
  };
}

// ---------------------------------------------------------------------------------------------
// Choosing and sending

const DAY = 86_400_000;
/** How far back a scheduled run looks for unsent payouts. */
export const LOOKBACK_DAYS = 35;
/** On the very first run, only payouts this recent are sent (not the whole lookback window). */
export const FIRST_RUN_DAYS = 8;

/** Succeeded payouts in the lookback window that have not been emailed yet, oldest first. */
export async function unsentPayouts(deps: PayoutDeps): Promise<Payout[]> {
  const now = (deps.now ?? (() => new Date()))();
  const anySent = await deps.db
    .select({ id: payoutReportSent.payoutId })
    .from(payoutReportSent)
    .limit(1);
  const from = new Date(now.getTime() - (anySent.length ? LOOKBACK_DAYS : FIRST_RUN_DAYS) * DAY);
  const payouts = (await deps.finances.getPayouts(from, now)).filter(
    (p) => p.payoutStatus === 'SUCCEEDED' && Date.parse(p.payoutDate) >= from.getTime(),
  );
  if (!payouts.length) return [];
  const sent = await deps.db
    .select({ id: payoutReportSent.payoutId })
    .from(payoutReportSent)
    .where(
      inArray(
        payoutReportSent.payoutId,
        payouts.map((p) => p.payoutId),
      ),
    );
  const sentIds = new Set(sent.map((s) => s.id));
  return payouts
    .filter((p) => !sentIds.has(p.payoutId))
    .sort((a, b) => Date.parse(a.payoutDate) - Date.parse(b.payoutDate));
}

export interface SendResult {
  status: 'sent' | 'nothing-new' | 'disabled' | 'no-recipients';
  reports: Omit<GeneratedPayoutReport, 'csv'>[];
  recipients: string[];
}

export interface SendOptions {
  trigger: 'schedule' | 'manual';
  /** Send these payouts (even if sent before) instead of the unsent ones. */
  payoutIds?: string[];
  /** Override the saved recipients (e.g. a one-off test send). */
  recipients?: string[];
  /** The signed-in user who asked for a manual send (for the audit log). */
  userId?: number;
}

export async function sendPayoutReports(
  deps: PayoutDeps & { mailer: GraphMailer },
  opts: SendOptions,
): Promise<SendResult> {
  const settings = await getPayoutReportSettings(deps.db);
  const recipients = opts.recipients ?? settings.recipients;
  if (opts.trigger === 'schedule' && !settings.enabled) {
    return { status: 'disabled', reports: [], recipients };
  }
  if (!recipients.length) return { status: 'no-recipients', reports: [], recipients };

  const payouts = opts.payoutIds
    ? await Promise.all(opts.payoutIds.map((id) => deps.finances.getPayout(id)))
    : await unsentPayouts(deps);

  if (!payouts.length) {
    if (opts.trigger === 'schedule') {
      await deps.mailer.send({
        to: recipients,
        subject: 'eBay payout report: no new payouts',
        html: emailHtml([]),
      });
    }
    return { status: 'nothing-new', reports: [], recipients };
  }

  const reports: GeneratedPayoutReport[] = [];
  for (const p of payouts) {
    const r = await generatePayoutReport(deps, p);
    await storePayoutFile(deps.db, r);
    reports.push(r);
  }

  const total = reports.reduce((n, r) => n + Number(r.payout.amount.value), 0);
  const currency = reports[0]!.payout.amount.currency;
  await deps.mailer.send({
    to: recipients,
    subject:
      reports.length === 1
        ? `eBay payout ${reports[0]!.payout.payoutId}: ${money(total, currency)}`
        : `eBay payouts: ${reports.length} payouts, ${money(total, currency)}`,
    html: emailHtml(reports),
    attachments: reports.map((r) => ({
      name: r.fileName,
      contentType: 'text/csv',
      content: r.csv,
    })),
  });

  for (const r of reports) {
    const row = {
      payoutDate: new Date(r.payout.payoutDate),
      amount: r.payout.amount.value,
      currency: r.payout.amount.currency,
      fileName: r.fileName,
      rowCount: r.rowCount,
      recipients,
      trigger: opts.trigger,
      sentAt: new Date(),
    };
    await deps.db
      .insert(payoutReportSent)
      .values({ payoutId: r.payout.payoutId, ...row })
      .onConflictDoUpdate({ target: payoutReportSent.payoutId, set: row });
  }
  await deps.db.insert(auditEvent).values({
    actor: opts.trigger === 'schedule' ? 'worker' : 'user',
    userId: opts.userId ?? null,
    action: 'payout-report.sent',
    target: reports.map((r) => r.payout.payoutId).join(','),
    details: {
      recipients,
      files: reports.map((r) => r.fileName),
      unmappedFeeTypes: [...new Set(reports.flatMap((r) => r.unmappedFeeTypes))],
    },
  });

  return {
    status: 'sent',
    reports: reports.map(({ csv: _csv, ...rest }) => rest),
    recipients,
  };
}

// ---------------------------------------------------------------------------------------------
// Payout log: every completed payout's CSV, kept for `retentionWeeks`

export async function storePayoutFile(db: Db, r: GeneratedPayoutReport): Promise<void> {
  const row = {
    payoutDate: new Date(r.payout.payoutDate),
    amount: r.payout.amount.value,
    currency: r.payout.amount.currency,
    fileName: r.fileName,
    rowCount: r.rowCount,
    transactionCount: r.transactionCount,
    csv: r.csv,
    generatedAt: new Date(),
  };
  await db
    .insert(payoutReportFile)
    .values({ payoutId: r.payout.payoutId, ...row })
    .onConflictDoUpdate({ target: payoutReportFile.payoutId, set: row });
}

export interface ArchiveResult {
  /** Payouts whose CSV was generated and stored by this run. */
  archived: string[];
  /** Payouts whose CSV failed to generate (left for the next run). */
  failed: { payoutId: string; error: string }[];
  /** Log entries deleted because they are older than the retention period. */
  pruned: number;
  retentionWeeks: number;
}

/**
 * Store the CSV of every completed payout in the retention window that the log does not have yet,
 * then delete entries older than the window. Needs no email setup.
 */
export async function archivePayoutReports(deps: PayoutDeps): Promise<ArchiveResult> {
  const now = (deps.now ?? (() => new Date()))();
  const { retentionWeeks } = await getPayoutReportSettings(deps.db);
  const cutoff = new Date(now.getTime() - retentionWeeks * 7 * DAY);

  const pruned = await deps.db
    .delete(payoutReportFile)
    .where(lt(payoutReportFile.payoutDate, cutoff))
    .returning({ id: payoutReportFile.payoutId });

  const payouts = (await deps.finances.getPayouts(cutoff, now)).filter(
    (p) => p.payoutStatus === 'SUCCEEDED' && Date.parse(p.payoutDate) >= cutoff.getTime(),
  );
  const have = payouts.length
    ? new Set(
        (
          await deps.db
            .select({ id: payoutReportFile.payoutId })
            .from(payoutReportFile)
            .where(
              inArray(
                payoutReportFile.payoutId,
                payouts.map((p) => p.payoutId),
              ),
            )
        ).map((r) => r.id),
      )
    : new Set<string>();

  const archived: string[] = [];
  const failed: ArchiveResult['failed'] = [];
  const todo = payouts
    .filter((p) => !have.has(p.payoutId))
    .sort((a, b) => Date.parse(a.payoutDate) - Date.parse(b.payoutDate));
  for (const p of todo) {
    try {
      await storePayoutFile(deps.db, await generatePayoutReport(deps, p));
      archived.push(p.payoutId);
    } catch (err) {
      failed.push({
        payoutId: p.payoutId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return { archived, failed, pruned: pruned.length, retentionWeeks };
}

/** The payout log, newest first, without the CSV text; `sentAt` is set when it was emailed. */
export async function payoutLog(db: Db) {
  const { csv: _csv, ...cols } = getTableColumns(payoutReportFile);
  return db
    .select({ ...cols, sentAt: payoutReportSent.sentAt, sentTo: payoutReportSent.recipients })
    .from(payoutReportFile)
    .leftJoin(payoutReportSent, eq(payoutReportSent.payoutId, payoutReportFile.payoutId))
    .orderBy(desc(payoutReportFile.payoutDate));
}

export async function payoutFile(db: Db, payoutId: string) {
  const [row] = await db
    .select()
    .from(payoutReportFile)
    .where(eq(payoutReportFile.payoutId, payoutId));
  return row;
}

export async function recentPayoutReports(db: Db, limit = 10) {
  return db.select().from(payoutReportSent).orderBy(desc(payoutReportSent.payoutDate)).limit(limit);
}

// ---------------------------------------------------------------------------------------------
// Email body

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function money(n: number, currency: string): string {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(n);
}

function emailHtml(reports: GeneratedPayoutReport[]): string {
  const style = 'font-family:Segoe UI,Arial,sans-serif;font-size:14px;color:#222';
  if (!reports.length) {
    return `<div style="${style}"><p>No new eBay payouts since the last report.</p></div>`;
  }
  const td = 'padding:4px 12px;border-bottom:1px solid #ddd';
  const rows = reports
    .map((r) => {
      const p = r.payout;
      const date = new Intl.DateTimeFormat('en-US', {
        dateStyle: 'medium',
        timeZone: 'America/Los_Angeles',
      }).format(new Date(p.payoutDate));
      const account = [p.payoutInstrument?.nickname, p.payoutInstrument?.accountLastFourDigits]
        .filter(Boolean)
        .join(' *');
      return `<tr><td style="${td}">${esc(date)}</td><td style="${td}">${esc(p.payoutId)}</td><td style="${td};text-align:right">${esc(
        money(Number(p.amount.value), p.amount.currency),
      )}</td><td style="${td};text-align:right">${r.transactionCount}</td><td style="${td}">${esc(account)}</td><td style="${td}">${esc(r.fileName)}</td></tr>`;
    })
    .join('');
  const th = 'padding:4px 12px;text-align:left;border-bottom:2px solid #999';
  return `<div style="${style}"><p>eBay payout report. Each payout's transaction detail is attached as a CSV in the same layout as eBay's Seller Hub export.</p>
<table style="border-collapse:collapse"><thead><tr><th style="${th}">Payout date</th><th style="${th}">Payout ID</th><th style="${th}">Amount</th><th style="${th}">Transactions</th><th style="${th}">Account</th><th style="${th}">File</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}
