import ExcelJS from 'exceljs';
import { appUser, type Db } from '@emp/db';
import {
  CHECKS,
  checkSummary,
  DISCONTINUED_STATUSES,
  listChecks,
  listDiscontinued,
  listingPerformance,
  type CheckName,
  type DiscontinuedStatus,
} from '@emp/insights';
import type { PackageDetails } from '@emp/ebay';
import {
  CHANGE_STATUSES,
  FIELD_LABELS,
  getRefreshSettings,
  listChanges,
  packageLabel,
  recentUpdates,
  refreshCandidates,
  refreshHistory,
  type UpdateField,
} from '@emp/updates';
import {
  addTable,
  BORDER,
  ebayLink,
  localDate,
  REPORT_TIME_ZONE,
  styleHeader,
  tabLink,
  toBuffer,
  toneCell,
  XL,
  type Col,
  type Tone,
} from './xlsx';

const ALL = 1_000_000;

const SEVERITY: Record<string, { label: string; tone: Tone }> = {
  critical: { label: 'Critical', tone: 'red' },
  warning: { label: 'Warning', tone: 'yellow' },
  info: { label: 'Info', tone: 'blue' },
};

const DISCONTINUED: Record<DiscontinuedStatus, { label: string; tone: Tone }> = {
  ready: { label: 'Ready to end', tone: 'red' },
  'in-stock': { label: 'Selling through', tone: 'yellow' },
  'cannot-end': { label: 'Can’t end here', tone: 'purple' },
  ended: { label: 'Ended', tone: 'gray' },
};

const CHANGE: Record<string, { label: string; tone: Tone }> = {
  pending: { label: 'To review', tone: 'blue' },
  failed: { label: 'Refused', tone: 'red' },
  queued: { label: 'Sending', tone: 'yellow' },
  skipped: { label: 'Skipped', tone: 'gray' },
};

const REFRESH: Record<string, { label: string; tone: Tone }> = {
  relisted: { label: 'Relisted', tone: 'green' },
  'not-relisted': { label: 'Ended, not relisted', tone: 'red' },
  'not-ended': { label: 'Not ended', tone: 'gray' },
  dismissed: { label: 'Left ended', tone: 'gray' },
};

const fieldLabel = (f: string) =>
  f === 'specifics' ? 'Item specific' : (FIELD_LABELS[f as UpdateField] ?? f);

const money = (n: number) => n.toLocaleString('en-US', { style: 'currency', currency: 'USD' });

/** An update's value as text, as the Updates tab shows it. */
export function updateValueText(field: string, value: unknown): string {
  if (value === null || value === undefined) return 'Not set';
  const v = value as Record<string, unknown>;
  if (field === 'specifics')
    return Object.entries(v as Record<string, string[]>)
      .map(([name, values]) => `${name}: ${values.join(', ')}`)
      .join('\n');
  switch (field as UpdateField) {
    case 'title':
      return String(value);
    case 'description':
      return String(v.text ?? '').slice(0, 2000) || 'Empty';
    case 'price': {
      const prices = Object.entries((v.prices ?? {}) as Record<string, number>);
      if (!prices.length) return 'Not set';
      if (!v.variation) return money(prices[0]![1]);
      return prices.map(([sku, p]) => `${sku}: ${money(p)}`).join('\n');
    }
    case 'package':
      return packageLabel(value as PackageDetails);
    case 'country':
      return String(v.value ?? '');
    case 'images': {
      if (typeof v.count === 'number') return v.count === 1 ? '1 photo' : `${v.count} photos`;
      const urls = (v.urls ?? []) as string[];
      return [urls.length === 1 ? '1 photo' : `${urls.length} photos`, ...urls].join('\n');
    }
  }
  return JSON.stringify(value);
}

const pct = (n: number | null | undefined) => (n === null || n === undefined ? null : n / 100);

/** Everything in the Listings section, one tab per view. */
export async function listingsWorkbook(db: Db, now = new Date()): Promise<Buffer> {
  const [
    summary,
    problems,
    perf,
    discontinued,
    changes,
    sent,
    candidates,
    history,
    refresh,
    users,
  ] = await Promise.all([
    checkSummary(db),
    listChecks(db, { limit: ALL }),
    listingPerformance(db),
    Promise.all(DISCONTINUED_STATUSES.map((s) => listDiscontinued(db, s))).then((x) => x.flat()),
    listChanges(db, { statuses: [...CHANGE_STATUSES], limit: ALL }),
    recentUpdates(db, ALL),
    refreshCandidates(db),
    refreshHistory(db, { limit: ALL }),
    getRefreshSettings(db),
    db.select({ id: appUser.id, name: appUser.name }).from(appUser),
  ]);
  const who = new Map(users.map((u) => [u.id, u.name]));
  const userName = (id: number | null | undefined) =>
    id === null || id === undefined ? 'Automatic' : (who.get(id) ?? `User ${id}`);

  const wb = new ExcelJS.Workbook();
  wb.creator = 'eBay Management Platform';
  wb.created = now;

  const item = <T extends { itemId: string }>(): Col<T> => ({
    header: 'Item ID',
    width: 15,
    format: 'link',
    value: (r) => ebayLink(r.itemId),
  });

  // --- Problems
  const problemCols: Col<(typeof problems)[number]>[] = [
    {
      header: 'Severity',
      width: 11,
      value: (r) => SEVERITY[r.severity]?.label ?? r.severity,
      tone: (r) => SEVERITY[r.severity]?.tone,
    },
    {
      header: 'Problem',
      width: 34,
      value: (r) => CHECKS[r.check as CheckName]?.label ?? r.check,
    },
    item(),
    { header: 'SKU', width: 16, value: (r) => r.sku },
    { header: 'Listing', width: 50, format: 'wrap', value: (r) => r.title },
    { header: 'Detail', width: 50, format: 'wrap', value: (r) => r.detail },
    { header: 'Found', width: 13, format: 'date', value: (r) => localDate(r.foundAt) },
  ];

  // --- Performance
  type P = (typeof perf.rows)[number];
  const perfCols: Col<P>[] = [
    item(),
    { header: 'SKU', width: 16, value: (r) => r.sku },
    { header: 'Listing', width: 50, format: 'wrap', value: (r) => r.title },
    { header: 'Price', width: 11, format: 'money', value: (r) => r.price },
    { header: 'Quantity', width: 10, format: 'int', value: (r) => r.quantity },
    { header: 'Impressions', width: 13, format: 'int', value: (r) => r.impressions },
    { header: 'Search impressions', width: 13, format: 'int', value: (r) => r.searchImpressions },
    { header: 'Views', width: 10, format: 'int', value: (r) => r.views },
    { header: 'Search views', width: 10, format: 'int', value: (r) => r.searchViews },
    {
      header: 'Sold',
      width: 8,
      format: 'int',
      value: (r) => r.sold,
      tone: (r) => (r.sold > 0 ? 'green' : null),
    },
    { header: 'Search click-through', width: 12, format: 'percent', value: (r) => pct(r.ctr) },
    { header: 'Conversion', width: 12, format: 'percent', value: (r) => pct(r.conversion) },
    {
      header: 'Views, previous 30 days',
      width: 13,
      format: 'int',
      value: (r) => r.previous?.views,
    },
    {
      header: 'Views change',
      width: 12,
      format: 'percent',
      value: (r) => pct(r.viewsChange),
      tone: (r) =>
        r.viewsChange === null
          ? null
          : r.viewsChange >= 10
            ? 'green'
            : r.viewsChange <= -10
              ? 'red'
              : null,
    },
  ];

  // --- Discontinued
  type D = (typeof discontinued)[number];
  const discCols: Col<D>[] = [
    {
      header: 'Status',
      width: 16,
      value: (r) => DISCONTINUED[r.status as DiscontinuedStatus]?.label ?? r.status,
      tone: (r) => DISCONTINUED[r.status as DiscontinuedStatus]?.tone,
    },
    item(),
    { header: 'SKU', width: 16, value: (r) => r.sku },
    { header: 'Listing', width: 50, format: 'wrap', value: (r) => r.title },
    {
      header: 'Discontinued part numbers',
      width: 24,
      format: 'wrap',
      value: (r) => r.partNumbers.join(', '),
    },
    { header: 'eBay quantity', width: 11, format: 'int', value: (r) => r.ebayQuantity },
    { header: 'Free stock', width: 10, format: 'int', value: (r) => r.freeStock },
    { header: 'Note', width: 40, format: 'wrap', value: (r) => r.note },
    { header: 'First seen', width: 13, format: 'date', value: (r) => localDate(r.firstSeenAt) },
    { header: 'Ended', width: 19, format: 'datetime', value: (r) => localDate(r.endedAt) },
    { header: 'Ended by', width: 16, value: (r) => (r.endedAt ? userName(r.endedBy) : null) },
  ];

  // --- Updates waiting / refused / skipped
  type U = (typeof changes.rows)[number];
  const changeCols: Col<U>[] = [
    {
      header: 'Status',
      width: 12,
      value: (r) => CHANGE[r.status]?.label ?? r.status,
      tone: (r) => CHANGE[r.status]?.tone,
    },
    { header: 'What', width: 16, value: (r) => fieldLabel(r.field) },
    item(),
    { header: 'SKU', width: 16, value: (r) => r.sku },
    { header: 'Listing', width: 44, format: 'wrap', value: (r) => r.listingTitle },
    {
      header: 'On eBay now',
      width: 44,
      format: 'wrap',
      value: (r) => updateValueText(r.field, r.current),
    },
    {
      header: 'From Salsify',
      width: 44,
      format: 'wrap',
      value: (r) => updateValueText(r.field, r.proposed),
    },
    {
      header: 'eBay’s error',
      width: 36,
      format: 'wrap',
      value: (r) => r.error,
      tone: (r) => (r.error ? 'red' : null),
    },
    { header: 'Found', width: 13, format: 'date', value: (r) => localDate(r.detectedAt) },
    { header: 'Sent by', width: 16, value: (r) => (r.queuedAt ? userName(r.queuedBy) : null) },
  ];

  // --- Updates sent
  type S = (typeof sent)[number];
  const sentCols: Col<S>[] = [
    { header: 'Sent', width: 19, format: 'datetime', value: (r) => localDate(r.sentAt) },
    {
      header: 'Result',
      width: 10,
      value: (r) => (r.ok ? 'Updated' : 'Refused'),
      tone: (r) => (r.ok ? 'green' : 'red'),
    },
    { header: 'What', width: 16, value: (r) => fieldLabel(r.field) },
    item(),
    { header: 'SKU', width: 16, value: (r) => r.sku },
    { header: 'Listing', width: 44, format: 'wrap', value: (r) => r.listingTitle },
    {
      header: 'Before',
      width: 44,
      format: 'wrap',
      value: (r) => updateValueText(r.field, r.before),
    },
    { header: 'After', width: 44, format: 'wrap', value: (r) => updateValueText(r.field, r.after) },
    { header: 'eBay’s error', width: 36, format: 'wrap', value: (r) => r.error },
    { header: 'By', width: 16, value: (r) => userName(r.userId) },
  ];

  // --- Refresh
  type RC = (typeof candidates)[number];
  const candCols: Col<RC>[] = [
    {
      header: 'Status',
      width: 12,
      value: (r) => (r.requestedAt ? 'Picked' : r.status === 'due' ? 'Due' : 'Skipped'),
      tone: (r) => (r.requestedAt ? 'purple' : r.status === 'due' ? 'blue' : 'gray'),
    },
    item(),
    { header: 'SKU', width: 16, value: (r) => r.sku },
    { header: 'Listing', width: 50, format: 'wrap', value: (r) => r.title },
    { header: 'Live since', width: 13, format: 'date', value: (r) => localDate(r.startedAt) },
    {
      header: 'Days live',
      width: 10,
      format: 'int',
      value: (r) =>
        r.startedAt ? Math.floor((now.getTime() - r.startedAt.getTime()) / 86_400_000) : null,
    },
    { header: 'Quantity', width: 10, format: 'int', value: (r) => r.quantity },
    { header: 'Why skipped', width: 50, format: 'wrap', value: (r) => r.reason },
  ];
  type RH = (typeof history)[number];
  const histCols: Col<RH>[] = [
    {
      header: 'When',
      width: 19,
      format: 'datetime',
      value: (r) => localDate(r.relistedAt ?? r.endedAt ?? r.createdAt),
    },
    {
      header: 'eBay',
      width: 18,
      value: (r) => REFRESH[r.status]?.label ?? r.status,
      tone: (r) => REFRESH[r.status]?.tone,
    },
    {
      header: 'Old item ID',
      width: 15,
      value: (r) => r.oldItemId,
    },
    { header: 'New item ID', width: 15, format: 'link', value: (r) => ebayLink(r.newItemId) },
    { header: 'SKU', width: 16, value: (r) => r.sku },
    { header: 'Listing', width: 50, format: 'wrap', value: (r) => r.title },
    {
      header: 'Salsify',
      width: 14,
      value: (r) =>
        r.status !== 'relisted' ? null : r.salsifyWrittenAt ? 'eBay ID saved' : 'Not saved',
      tone: (r) => (r.status !== 'relisted' ? null : r.salsifyWrittenAt ? 'green' : 'yellow'),
    },
    {
      header: 'Error',
      width: 44,
      format: 'wrap',
      value: (r) => [r.error, r.salsifyError].filter(Boolean).join('\n') || null,
    },
    { header: 'By', width: 16, value: (r) => userName(r.userId) },
  ];

  const tabs: { name: string; help: string; count: number; build: () => void }[] = [
    {
      name: 'Problems',
      help: 'Listing checks: ended by eBay, missing item specifics, photos, SKUs.',
      count: problems.length,
      build: () =>
        addTable(wb, 'Problems', problemCols, problems, {
          freezeColumns: 3,
          empty: 'No problems found.',
        }),
    },
    {
      name: 'Performance',
      help: `Traffic and sales for each live listing, last 30 days${perf.from && perf.to ? ` (${perf.from} to ${perf.to})` : ''}.`,
      count: perf.rows.length,
      build: () =>
        addTable(
          wb,
          'Performance',
          perfCols,
          [...perf.rows].sort((a, b) => b.views - a.views),
          { freezeColumns: 3, empty: 'No traffic read yet.' },
        ),
    },
    {
      name: 'Discontinued',
      help: 'Live listings of products discontinued in Salsify, and the ones ended.',
      count: discontinued.length,
      build: () =>
        addTable(wb, 'Discontinued', discCols, discontinued, { freezeColumns: 2, empty: 'None.' }),
    },
    {
      name: 'Updates',
      help: 'Salsify content that differs from eBay: to review, sending, refused or skipped.',
      count: changes.rows.length,
      build: () =>
        addTable(wb, 'Updates', changeCols, changes.rows, {
          freezeColumns: 3,
          empty: 'Nothing to update.',
        }),
    },
    {
      name: 'Updates sent',
      help: 'Every update sent to eBay, newest first.',
      count: sent.length,
      build: () =>
        addTable(wb, 'Updates sent', sentCols, sent, {
          freezeColumns: 1,
          empty: 'Nothing sent yet.',
        }),
    },
    {
      name: 'Refresh due',
      help: `Listing Refresh: live ${refresh.noSaleDays}+ days with no sale, due or skipped (with why).`,
      count: candidates.length,
      build: () =>
        addTable(wb, 'Refresh due', candCols, candidates, {
          freezeColumns: 2,
          empty: 'Not scanned yet.',
        }),
    },
    {
      name: 'Refresh history',
      help: 'Listings ended and relisted by Listing Refresh, with the new eBay IDs.',
      count: history.length,
      build: () =>
        addTable(wb, 'Refresh history', histCols, history, {
          freezeColumns: 1,
          empty: 'Nothing refreshed yet.',
        }),
    },
  ];

  // --- Summary
  const ws = wb.addWorksheet('Summary', {
    properties: { tabColor: { argb: XL.gray900 } },
    views: [{ showGridLines: false }],
    pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
  });
  ws.columns = [{ width: 38 }, { width: 14 }, { width: 80 }];
  ws.addRow(['Listings report']).font = { bold: true, size: 16, color: { argb: XL.gray900 } };
  ws.addRow([
    `Exported ${now.toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone: REPORT_TIME_ZONE })} (Eastern). Dates in this workbook are Eastern time.`,
  ]).font = { color: { argb: XL.gray500 } };
  ws.addRow([]);
  styleHeader(ws.addRow(['Tab', 'Rows', 'What it shows']));
  for (const t of tabs) {
    const row = ws.addRow([tabLink(t.name), t.count, t.help]);
    row.eachCell((c) => (c.border = BORDER));
    row.getCell(1).font = { color: { argb: XL.blue600 }, underline: true };
    row.getCell(2).numFmt = '#,##0';
    row.getCell(3).alignment = { wrapText: true };
  }
  ws.addRow([]);
  styleHeader(ws.addRow(['Problems by check', 'Listings', '']));
  for (const [name, c] of Object.entries(CHECKS)) {
    const n = summary.counts[name as CheckName] ?? 0;
    const row = ws.addRow([c.label, n, SEVERITY[c.severity]?.label ?? c.severity]);
    row.eachCell((cell) => (cell.border = BORDER));
    row.getCell(2).numFmt = '#,##0';
    if (n) toneCell(row.getCell(2), SEVERITY[c.severity]?.tone ?? 'gray');
  }
  ws.addRow([]);
  styleHeader(ws.addRow(['Store traffic, last 30 days', 'This period', 'Previous 30 days']));
  for (const [label, key] of [
    ['Impressions', 'impressions'],
    ['Search impressions', 'searchImpressions'],
    ['Views', 'views'],
    ['Search views', 'searchViews'],
    ['Sold', 'sold'],
  ] as const) {
    const row = ws.addRow([label, perf.totals[key], perf.previousTotals[key]]);
    row.eachCell((c) => (c.border = BORDER));
    row.getCell(2).numFmt = '#,##0';
    row.getCell(3).numFmt = '#,##0';
    row.getCell(3).alignment = { horizontal: 'left' };
  }
  ws.addRow([]);
  styleHeader(ws.addRow(['Status', 'Listings', '']));
  const statusRows: [string, number, Tone][] = [
    ...DISCONTINUED_STATUSES.map(
      (s) =>
        [
          `Discontinued: ${DISCONTINUED[s].label}`,
          discontinued.filter((d) => d.status === s).length,
          DISCONTINUED[s].tone,
        ] as [string, number, Tone],
    ),
    ...CHANGE_STATUSES.map(
      (s) =>
        [
          `Updates: ${CHANGE[s]!.label}`,
          changes.rows.filter((c) => c.status === s).length,
          CHANGE[s]!.tone,
        ] as [string, number, Tone],
    ),
    ['Refresh: due', candidates.filter((c) => c.status === 'due').length, 'blue'],
    ['Refresh: skipped', candidates.filter((c) => c.status === 'skipped').length, 'gray'],
    ['Refresh: relisted', history.filter((h) => h.status === 'relisted').length, 'green'],
    [
      'Refresh: ended, not relisted',
      history.filter((h) => h.status === 'not-relisted').length,
      'red',
    ],
  ];
  for (const [label, n, tone] of statusRows) {
    const row = ws.addRow([label, n]);
    row.eachCell((c) => (c.border = BORDER));
    row.getCell(2).numFmt = '#,##0';
    if (n) toneCell(row.getCell(2), tone);
  }

  for (const t of tabs) t.build();
  return toBuffer(wb);
}
