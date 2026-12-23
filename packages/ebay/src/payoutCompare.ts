/**
 * Compare a generated payout report with eBay's own export, cell by cell. Used to prove (and fix)
 * the rebuilt report against a real Seller Hub download. Buyer-identifying columns are compared
 * but their values are never printed.
 */
import { PAYOUT_REPORT_COLUMNS } from './payoutReport';

/** RFC 4180 parser (quoted fields, doubled quotes, LF or CRLF); strips a UTF-8 BOM. */
export function parseCsv(text: string): string[][] {
  const s = text.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (quoted) {
      if (ch === '"') {
        if (s[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  if (cell !== '' || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

/** Data rows of a payout report CSV (everything after the column header line). */
export function reportDataRows(text: string): string[][] {
  const rows = parseCsv(text);
  const h = rows.findIndex((r) => r[0] === PAYOUT_REPORT_COLUMNS[0] && r[1] === 'Type');
  if (h < 0) throw new Error('Not a payout transaction report: column header row not found');
  return rows.slice(h + 1).filter((r) => r.length > 1);
}

const PRIVATE = new Set(['Buyer username', 'Buyer name', 'Ship to city', 'Ship to zip']);
const col = (name: (typeof PAYOUT_REPORT_COLUMNS)[number]) => PAYOUT_REPORT_COLUMNS.indexOf(name);
const KEY_COLS = [
  col('Type'),
  col('Order number'),
  col('Item ID'),
  col('Transaction ID'),
  col('Net amount'),
];
const rowKey = (r: string[]) => KEY_COLS.map((i) => r[i] ?? '').join('|');
const describe = (r: string[]) =>
  [
    r[col('Transaction creation date')],
    r[col('Type')],
    `order ${r[col('Order number')]}`,
    `item ${r[col('Item ID')]}`,
    `net ${r[col('Net amount')]}`,
    `ref ${r[col('Reference ID')]}`,
    `desc ${JSON.stringify(r[col('Description')])}`,
  ].join(' · ');

export interface CompareResult {
  expectedRows: number;
  actualRows: number;
  matchedRows: number;
  identicalRows: number;
  /** In eBay's file but not in ours. */
  missing: string[];
  /** In ours but not in eBay's file. */
  extra: string[];
  columnDiffs: { column: string; count: number; examples: string[] }[];
  orderMatches: boolean;
  /** For each eBay data row, the index of the matched row in ours (-1 if none). */
  matchIndex: number[];
  /** First position where the row sequence differs (eBay row vs ours), if any. */
  firstOrderDifference?: { index: number; ebay: string; ours: string };
}

/** Match rows on type/order/item/transaction/net (order-insensitive), then diff every column. */
export function comparePayoutReports(
  expectedCsv: string,
  actualCsv: string,
  maxExamples = 3,
): CompareResult {
  const expected = reportDataRows(expectedCsv);
  const actual = reportDataRows(actualCsv);

  const pool = new Map<string, string[][]>();
  for (const r of actual) {
    const k = rowKey(r);
    pool.set(k, [...(pool.get(k) ?? []), r]);
  }
  const pairs: [string[], string[]][] = [];
  const missing: string[] = [];
  const actualIndex = new Map(actual.map((r, i) => [r, i]));
  const matchIndex: number[] = [];
  for (const e of expected) {
    const candidates = pool.get(rowKey(e));
    if (candidates?.length) {
      // Prefer the candidate with the most identical cells (duplicate fees share a key).
      let best = 0;
      let bestScore = -1;
      candidates.forEach((c, i) => {
        const score = c.filter((v, j) => v === e[j]).length;
        if (score > bestScore) [best, bestScore] = [i, score];
      });
      const a = candidates.splice(best, 1)[0]!;
      pairs.push([e, a]);
      matchIndex.push(actualIndex.get(a)!);
    } else {
      missing.push(describe(e));
      matchIndex.push(-1);
    }
  }
  const extra = [...pool.values()].flat().map(describe);

  const diffs = new Map<string, { count: number; examples: string[] }>();
  let identical = 0;
  for (const [e, a] of pairs) {
    let same = true;
    PAYOUT_REPORT_COLUMNS.forEach((name, j) => {
      if ((e[j] ?? '') === (a[j] ?? '')) return;
      same = false;
      const d = diffs.get(name) ?? { count: 0, examples: [] };
      d.count++;
      if (d.examples.length < maxExamples) {
        d.examples.push(
          PRIVATE.has(name)
            ? `(${e[col('Type')]}, ${e[j] === '--' ? 'eBay empty' : 'eBay set'}, ${a[j] === '--' ? 'ours empty' : 'ours set'})`
            : `${e[col('Type')]} order ${e[col('Order number')]}: eBay ${JSON.stringify(e[j])} vs ours ${JSON.stringify(a[j])}`,
        );
      }
      diffs.set(name, d);
    });
    if (same) identical++;
  }

  return {
    expectedRows: expected.length,
    actualRows: actual.length,
    matchedRows: pairs.length,
    identicalRows: identical,
    missing,
    extra,
    columnDiffs: [...diffs]
      .map(([column, d]) => ({ column, ...d }))
      .sort((a, b) => b.count - a.count),
    orderMatches:
      expected.length === actual.length &&
      expected.every((e, i) => rowKey(e) === rowKey(actual[i]!)),
    firstOrderDifference: firstOrderDifference(expected, actual),
    matchIndex,
  };
}

function firstOrderDifference(expected: string[][], actual: string[][]) {
  const i = expected.findIndex((e, j) => !actual[j] || rowKey(e) !== rowKey(actual[j]));
  if (i < 0) return undefined;
  return {
    index: i + 1,
    ebay: describe(expected[i]!),
    ours: actual[i] ? describe(actual[i]) : '(none)',
  };
}

export function formatCompareResult(r: CompareResult, maxRows = 15): string {
  const lines = [
    `Rows: eBay ${r.expectedRows}, ours ${r.actualRows}, matched ${r.matchedRows}, identical ${r.identicalRows}`,
    `Row order identical: ${r.orderMatches ? 'yes' : 'no'}`,
  ];
  if (r.firstOrderDifference) {
    const d = r.firstOrderDifference;
    lines.push(
      `  first difference at data row ${d.index}:`,
      `    eBay: ${d.ebay}`,
      `    ours: ${d.ours}`,
    );
  }
  const list = (title: string, items: string[]) => {
    if (!items.length) return;
    lines.push('', `${title} (${items.length}):`, ...items.slice(0, maxRows).map((s) => `  ${s}`));
    if (items.length > maxRows) lines.push(`  … ${items.length - maxRows} more`);
  };
  list('Only in eBay report', r.missing);
  list('Only in ours', r.extra);
  if (r.columnDiffs.length) {
    lines.push('', 'Column differences in matched rows:');
    for (const d of r.columnDiffs) {
      lines.push(`  ${d.column}: ${d.count}`, ...d.examples.map((e) => `      ${e}`));
    }
  }
  return lines.join('\n');
}
