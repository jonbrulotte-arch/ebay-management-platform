import ExcelJS from 'exceljs';
import { isUndercut, ROTATION_DAYS, UNDERCUT_PERCENT, type CompetitorRow } from '@emp/insights';

/** Colours from the Sympl UI palette (Tailwind), as ARGB. */
const C = {
  blue600: 'FF2563EB',
  blue50: 'FFEFF6FF',
  gray900: 'FF111827',
  gray500: 'FF6B7280',
  gray200: 'FFE5E7EB',
  gray50: 'FFF9FAFB',
  white: 'FFFFFFFF',
  red50: 'FFFEF2F2',
  red700: 'FFB91C1C',
  yellow50: 'FFFEFCE8',
  yellow800: 'FF854D0E',
  green50: 'FFF0FDF4',
  green700: 'FF15803D',
};

type Status = { label: string; fill: string; font: string };
const STATUS = {
  undercut: { label: `Undercut > ${UNDERCUT_PERCENT}%`, fill: C.red50, font: C.red700 },
  close: { label: `Within ${UNDERCUT_PERCENT}%`, fill: C.yellow50, font: C.yellow800 },
  cheapest: { label: 'You’re cheapest', fill: C.green50, font: C.green700 },
  alone: { label: 'No other sellers', fill: C.gray50, font: C.gray500 },
  failed: { label: 'Check failed', fill: C.red50, font: C.red700 },
  none: { label: 'No price to compare', fill: C.gray50, font: C.gray500 },
} satisfies Record<string, Status>;
type StatusKey = keyof typeof STATUS;

export function competitorStatus(r: CompetitorRow): StatusKey {
  if (r.error) return 'failed';
  if (isUndercut(r)) return 'undercut';
  if (r.gap !== null && r.gap > 0) return 'close';
  if (r.gap !== null) return 'cheapest';
  if (r.competitors === 0) return 'alone';
  return 'none';
}

const TABS: { name: string; help: string; keys: StatusKey[] | 'all' }[] = [
  {
    name: 'Undercut',
    help: `Another seller is more than ${UNDERCUT_PERCENT}% cheaper (their price + shipping vs your price).`,
    keys: ['undercut'],
  },
  {
    name: `Within ${UNDERCUT_PERCENT}%`,
    help: 'Another seller is slightly cheaper.',
    keys: ['close'],
  },
  { name: 'You’re cheapest', help: 'No other seller is cheaper.', keys: ['cheapest'] },
  {
    name: 'No other sellers',
    help: 'eBay found no other new, fixed-price listing for the UPC.',
    keys: ['alone'],
  },
  { name: 'Check failed', help: 'The last check of these listings failed.', keys: ['failed'] },
  { name: 'All', help: 'Every checked listing.', keys: 'all' },
];

const COLUMNS: Partial<ExcelJS.Column>[] = [
  { header: 'Item ID', key: 'itemId', width: 15 },
  { header: 'SKU', key: 'sku', width: 16 },
  { header: 'Your listing', key: 'title', width: 50 },
  { header: 'UPC / EAN', key: 'gtin', width: 16 },
  { header: 'Your price', key: 'ourPrice', width: 12, style: { numFmt: '$#,##0.00' } },
  { header: 'Status', key: 'status', width: 20 },
  { header: 'Gap', key: 'gap', width: 10, style: { numFmt: '0.0%;-0.0%;0.0%' } },
  { header: 'Cheapest other seller', key: 'seller', width: 22 },
  { header: 'Their item ID', key: 'lowestItemId', width: 15 },
  { header: 'Their listing', key: 'lowestTitle', width: 50 },
  { header: 'Their price', key: 'lowestPrice', width: 12, style: { numFmt: '$#,##0.00' } },
  { header: 'Shipping', key: 'shipping', width: 12, style: { numFmt: '$#,##0.00' } },
  { header: 'Their total', key: 'lowestTotal', width: 12, style: { numFmt: '$#,##0.00' } },
  { header: 'Other sellers', key: 'competitors', width: 13 },
  { header: 'Checked', key: 'checkedAt', width: 13, style: { numFmt: 'mmm d, yyyy' } },
  { header: 'Note', key: 'note', width: 40 },
];

const link = (itemId: string | null) =>
  itemId ? { text: itemId, hyperlink: `https://www.ebay.com/itm/${itemId}` } : null;

function rowValues(r: CompetitorRow, status: StatusKey) {
  return {
    itemId: link(r.itemId),
    sku: r.sku,
    title: r.title,
    gtin: r.gtin,
    ourPrice: r.ourPrice,
    status: STATUS[status].label,
    // The gap is "how much cheaper they are": positive means they're cheaper.
    gap: r.gap === null ? null : r.gap / 100,
    seller: r.lowestSeller,
    lowestItemId: link(r.lowestItemId),
    lowestTitle: r.lowestTitle,
    lowestPrice: r.lowestPrice,
    shipping: r.lowestItemId
      ? r.lowestShipping === null
        ? 'Calculated'
        : r.lowestShipping === 0
          ? 'Free'
          : r.lowestShipping
      : null,
    lowestTotal: r.lowestTotal,
    competitors: r.competitors,
    checkedAt: r.checkedAt.getTime() > 0 ? r.checkedAt : null,
    note: r.error ?? (r.gap !== null && r.gap > 40 ? 'Big gap: check it is the same item.' : null),
  };
}

const thin = { style: 'thin' as const, color: { argb: C.gray200 } };
const border = { top: thin, left: thin, bottom: thin, right: thin };

function styleHeader(row: ExcelJS.Row) {
  row.height = 22;
  row.eachCell((cell) => {
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: C.blue600 } };
    cell.font = { bold: true, color: { argb: C.white } };
    cell.alignment = { vertical: 'middle' };
    cell.border = border;
  });
}

function addDataSheet(
  wb: ExcelJS.Workbook,
  name: string,
  rows: { r: CompetitorRow; status: StatusKey }[],
) {
  const ws = wb.addWorksheet(name, {
    views: [{ state: 'frozen', xSplit: 3, ySplit: 1 }],
    properties: { tabColor: { argb: C.blue600 } },
    pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
  });
  ws.columns = COLUMNS;
  styleHeader(ws.getRow(1));
  for (const { r, status } of rows) {
    const row = ws.addRow(rowValues(r, status));
    const s = STATUS[status];
    row.eachCell({ includeEmpty: true }, (cell, col) => {
      cell.border = border;
      cell.alignment = { vertical: 'top', wrapText: col === 3 || col === 10 || col === 16 };
    });
    for (const key of ['status', 'gap'] as const) {
      const cell = row.getCell(key);
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: s.fill } };
      cell.font = { bold: true, color: { argb: s.font } };
    }
    for (const key of ['itemId', 'lowestItemId'] as const) {
      const cell = row.getCell(key);
      if (cell.value) cell.font = { color: { argb: C.blue600 }, underline: true };
    }
    if (row.getCell('note').value)
      row.getCell('note').font = { color: { argb: r.error ? C.red700 : C.gray500 } };
    for (const key of ['shipping'] as const) {
      const cell = row.getCell(key);
      if (typeof cell.value === 'string') cell.alignment = { horizontal: 'right' };
    }
  }
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: COLUMNS.length } };
  if (!rows.length) {
    const row = ws.addRow({ title: 'No listings here.' });
    row.getCell('title').font = { italic: true, color: { argb: C.gray500 } };
  }
  return ws;
}

/** The Competitor prices report: a summary, then one tab per view, as on the page. */
export async function competitorWorkbook(
  all: CompetitorRow[],
  coverage: { withGtin: number; checked: number },
  now = new Date(),
): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'eBay Management Platform';
  wb.created = now;
  const rows = all
    .map((r) => ({ r, status: competitorStatus(r) }))
    .sort((a, b) => (b.r.gap ?? -1e9) - (a.r.gap ?? -1e9));
  const tabs = TABS.map((t) => ({
    ...t,
    rows: t.keys === 'all' ? rows : rows.filter((x) => (t.keys as StatusKey[]).includes(x.status)),
  }));

  // Summary
  const ws = wb.addWorksheet('Summary', {
    properties: { tabColor: { argb: C.gray900 } },
    pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
    views: [{ showGridLines: false }],
  });
  ws.columns = [{ width: 34 }, { width: 14 }, { width: 80 }];
  ws.addRow(['Competitor prices']).font = { bold: true, size: 16, color: { argb: C.gray900 } };
  ws.addRow([
    `Exported ${now.toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'America/New_York' })} (Eastern)`,
  ]).font = { color: { argb: C.gray500 } };
  ws.addRow([
    'The cheapest other seller on eBay for each live listing with a UPC or EAN: new, fixed-price listings, price + shipping. Your price is the item price only.',
  ]).font = { color: { argb: C.gray500 } };
  ws.mergeCells('A3:C3');
  ws.getRow(3).getCell(1).alignment = { wrapText: true };
  ws.getRow(3).height = 30;
  ws.addRow([]);
  styleHeader(ws.addRow(['Coverage', 'Listings', '']));
  const cov: [string, number][] = [
    ['Live listings with a UPC or EAN', coverage.withGtin],
    [`Checked in the last ${ROTATION_DAYS} days`, coverage.checked],
    ['Not checked yet in that time', Math.max(0, coverage.withGtin - coverage.checked)],
  ];
  for (const [label, n] of cov) {
    const row = ws.addRow([label, n]);
    row.eachCell((c) => (c.border = border));
    row.getCell(2).numFmt = '#,##0';
  }
  ws.addRow([]);
  styleHeader(ws.addRow(['Tab', 'Listings', 'What it shows']));
  for (const t of tabs) {
    const row = ws.addRow([
      { text: t.name, hyperlink: `#'${t.name.replace(/'/g, "''")}'!A1` },
      t.rows.length,
      t.help,
    ]);
    row.eachCell((c) => (c.border = border));
    row.getCell(1).font = { color: { argb: C.blue600 }, underline: true };
    row.getCell(2).numFmt = '#,##0';
    const key = t.keys === 'all' ? null : t.keys[0]!;
    if (key) {
      row.getCell(2).fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: STATUS[key].fill },
      };
      row.getCell(2).font = { bold: true, color: { argb: STATUS[key].font } };
    }
  }
  ws.addRow([]);
  ws.addRow([
    'Gap: how much cheaper the other seller’s total is than your price. Positive (red / yellow) means they are cheaper; negative (green) means you are.',
  ]).font = { italic: true, color: { argb: C.gray500 } };
  ws.mergeCells(`A${ws.rowCount}:C${ws.rowCount}`);
  ws.getRow(ws.rowCount).getCell(1).alignment = { wrapText: true };
  ws.getRow(ws.rowCount).height = 30;

  for (const t of tabs) addDataSheet(wb, t.name, t.rows);
  return Buffer.from(await wb.xlsx.writeBuffer());
}
