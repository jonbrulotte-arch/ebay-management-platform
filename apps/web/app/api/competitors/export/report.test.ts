import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import type { CompetitorRow } from '@emp/insights';
import { competitorStatus, competitorWorkbook } from '../../../../lib/competitor-report';

const row = (itemId: string, over: Partial<CompetitorRow>): CompetitorRow => ({
  itemId,
  sku: `SKU-${itemId}`,
  title: `Listing ${itemId}`,
  ourPrice: 20,
  gtin: '012345678905',
  competitors: 3,
  lowestItemId: `T${itemId}`,
  lowestTitle: `Theirs ${itemId}`,
  lowestSeller: 'seller1',
  lowestPrice: 15,
  lowestShipping: 0,
  lowestTotal: 15,
  gap: 25,
  error: null,
  checkedAt: new Date('2026-12-20T06:00:00Z'),
  ...over,
});

describe('competitor report workbook', () => {
  const rows = [
    row('1', {}),
    row('2', { gap: 3, lowestShipping: null }),
    row('3', { gap: -10 }),
    row('4', {
      competitors: 0,
      lowestItemId: null,
      lowestTotal: null,
      lowestPrice: null,
      gap: null,
    }),
    row('5', { error: 'Browse API refused the search.', gap: null }),
  ];

  it('sorts each listing into one status', () => {
    expect(rows.map(competitorStatus)).toEqual([
      'undercut',
      'close',
      'cheapest',
      'alone',
      'failed',
    ]);
  });

  it('has a summary and one tab per view, with the right rows', async () => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(
      (await competitorWorkbook(rows, { withGtin: 7, checked: 5 })) as unknown as ArrayBuffer,
    );
    expect(wb.worksheets.map((w) => w.name)).toEqual([
      'Summary',
      'Undercut',
      'Within 5%',
      'You’re cheapest',
      'No other sellers',
      'Check failed',
      'All',
    ]);
    const ids = (name: string) =>
      wb
        .getWorksheet(name)!
        .getColumn(1)
        .values.slice(2)
        .map((v) => (v as { text: string }).text);
    expect(ids('Undercut')).toEqual(['1']);
    expect(ids('Within 5%')).toEqual(['2']);
    expect(ids('All')).toHaveLength(5);
    const under = wb.getWorksheet('Undercut')!.getRow(2);
    expect(under.getCell(7).value).toBe(0.25);
    expect(under.getCell(12).value).toBe('Free');
    expect(wb.getWorksheet('Within 5%')!.getRow(2).getCell(12).value).toBe('Calculated');
    expect(wb.getWorksheet('Check failed')!.getRow(2).getCell(16).value).toContain('refused');
  });
});
