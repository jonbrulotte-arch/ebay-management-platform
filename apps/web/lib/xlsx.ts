import ExcelJS from 'exceljs';

/** Sympl UI colours (Tailwind), as ARGB. */
export const XL = {
  blue600: 'FF2563EB',
  blue50: 'FFEFF6FF',
  blue800: 'FF1E40AF',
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
  purple50: 'FFFAF5FF',
  purple700: 'FF7E22CE',
};

export type Tone = 'red' | 'yellow' | 'green' | 'gray' | 'blue' | 'purple';
const TONES: Record<Tone, { fill: string; font: string }> = {
  red: { fill: XL.red50, font: XL.red700 },
  yellow: { fill: XL.yellow50, font: XL.yellow800 },
  green: { fill: XL.green50, font: XL.green700 },
  gray: { fill: XL.gray50, font: XL.gray500 },
  blue: { fill: XL.blue50, font: XL.blue800 },
  purple: { fill: XL.purple50, font: XL.purple700 },
};

const thin = { style: 'thin' as const, color: { argb: XL.gray200 } };
export const BORDER = { top: thin, left: thin, bottom: thin, right: thin };

/** The store's time zone: dates in the workbook are shown in it. */
export const REPORT_TIME_ZONE = 'America/New_York';

/** Excel has no time zones: give it the date as the wall-clock time in the report's zone. */
export function localDate(d: Date | string | null | undefined): Date | null {
  if (!d) return null;
  const date = new Date(d);
  if (Number.isNaN(date.getTime()) || date.getTime() <= 0) return null;
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: REPORT_TIME_ZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(date)
      .map((p) => [p.type, p.value]),
  );
  return new Date(
    Date.UTC(
      +parts.year!,
      +parts.month! - 1,
      +parts.day!,
      +parts.hour!,
      +parts.minute!,
      +parts.second!,
    ),
  );
}

export const ebayLink = (itemId: string | null | undefined) =>
  itemId ? { text: itemId, hyperlink: `https://www.ebay.com/itm/${itemId}` } : null;

export type Format = 'text' | 'wrap' | 'money' | 'int' | 'percent' | 'date' | 'datetime' | 'link';

export interface Col<T> {
  header: string;
  width: number;
  value: (r: T) => ExcelJS.CellValue | undefined;
  format?: Format;
  /** Colour this cell by the row (a status, a gap). */
  tone?: (r: T) => Tone | null | undefined;
}

const NUM_FMT: Partial<Record<Format, string>> = {
  money: '$#,##0.00',
  int: '#,##0',
  percent: '0.0%',
  date: 'mmm d, yyyy',
  datetime: 'mmm d, yyyy h:mm AM/PM',
};

export function styleHeader(row: ExcelJS.Row) {
  row.height = 32;
  row.eachCell((cell) => {
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: XL.blue600 } };
    cell.font = { bold: true, color: { argb: XL.white } };
    cell.alignment = { vertical: 'middle', wrapText: true };
    cell.border = BORDER;
  });
}

export function toneCell(cell: ExcelJS.Cell, tone: Tone, bold = true) {
  cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: TONES[tone].fill } };
  cell.font = { bold, color: { argb: TONES[tone].font } };
}

/** A data tab: blue header, frozen and filterable, formatted and coloured cells. */
export function addTable<T>(
  wb: ExcelJS.Workbook,
  name: string,
  cols: Col<T>[],
  rows: T[],
  opts: { freezeColumns?: number; empty?: string; tabColor?: string } = {},
) {
  const ws = wb.addWorksheet(name, {
    views: [{ state: 'frozen', xSplit: opts.freezeColumns ?? 0, ySplit: 1 }],
    properties: { tabColor: { argb: opts.tabColor ?? XL.blue600 } },
    pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
  });
  ws.columns = cols.map((c) => ({ header: c.header, width: c.width }));
  styleHeader(ws.getRow(1));
  for (const r of rows) {
    const row = ws.addRow(cols.map((c) => c.value(r) ?? null));
    cols.forEach((c, i) => {
      const cell = row.getCell(i + 1);
      cell.border = BORDER;
      cell.alignment = { vertical: 'top', wrapText: c.format === 'wrap' };
      const fmt = c.format && NUM_FMT[c.format];
      if (fmt && typeof cell.value !== 'string') cell.numFmt = fmt;
      if (typeof cell.value === 'string' && ['money', 'int', 'percent'].includes(c.format ?? ''))
        cell.alignment = { vertical: 'top', horizontal: 'right' };
      if (c.format === 'link' && cell.value)
        cell.font = { color: { argb: XL.blue600 }, underline: true };
      const tone = c.tone?.(r);
      if (tone) toneCell(cell, tone);
    });
  }
  if (rows.length)
    ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: cols.length } };
  else {
    const cell = ws.addRow([opts.empty ?? 'Nothing here.']).getCell(1);
    cell.font = { italic: true, color: { argb: XL.gray500 } };
  }
  return ws;
}

/** Link to a tab from another (e.g. the summary). */
export const tabLink = (name: string) => ({
  text: name,
  hyperlink: `#'${name.replace(/'/g, "''")}'!A1`,
});

export async function toBuffer(wb: ExcelJS.Workbook) {
  return Buffer.from(await wb.xlsx.writeBuffer());
}
