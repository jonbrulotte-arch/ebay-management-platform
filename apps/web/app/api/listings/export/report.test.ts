import ExcelJS from 'exceljs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  contentChange,
  createDb,
  discontinuedListing,
  ebayListing,
  listingCheck,
  listingRefresh,
  refreshCandidate,
  type Db,
} from '@emp/db';
import { freshTestDatabase } from '@emp/db/testing';
import { listingsWorkbook, updateValueText } from '../../../../lib/listings-report';

const base = process.env.TEST_DATABASE_URL;

describe('listings report values', () => {
  it('writes update values as text', () => {
    expect(updateValueText('price', { prices: { A: 12.5 }, variation: false })).toBe('$12.50');
    expect(updateValueText('specifics', { Brand: ['Spyder'], Size: ['1', '2'] })).toBe(
      'Brand: Spyder\nSize: 1, 2',
    );
    expect(updateValueText('images', { urls: ['u1', 'u2'] })).toBe('2 photos\nu1\nu2');
    expect(updateValueText('title', null)).toBe('Not set');
  });
});

describe.skipIf(!base)('listings report workbook (integration)', () => {
  let db: Db;
  let close: () => Promise<void>;
  beforeAll(async () => {
    const c = createDb(await freshTestDatabase(base!, 'listings_report'), { max: 2 });
    db = c.db;
    close = () => c.sql.end();
  });
  afterAll(async () => close?.());

  it('has a summary and a tab per view, with the data', async () => {
    await db.insert(ebayListing).values([
      { itemId: '111', sku: 'A1', title: 'Blade A', price: '10.00', quantityAvailable: 3 },
      { itemId: '222', sku: 'B2', title: 'Blade B', price: '20.00', quantityAvailable: 0 },
    ]);
    await db
      .insert(listingCheck)
      .values({ itemId: '111', check: 'no-photos', severity: 'warning', detail: 'No pictures.' });
    await db
      .insert(discontinuedListing)
      .values({ itemId: '222', sku: 'B2', title: 'Blade B', status: 'ready', partNumbers: ['B2'] });
    await db.insert(contentChange).values({
      itemId: '111',
      field: 'price',
      sku: 'A1',
      listingTitle: 'Blade A',
      current: { prices: { A1: 10 } },
      proposed: { prices: { A1: 12 } },
      proposedHash: 'h',
    });
    await db.insert(refreshCandidate).values({
      itemId: '111',
      sku: 'A1',
      title: 'Blade A',
      status: 'due',
      startedAt: new Date('2026-01-01T00:00:00Z'),
    });
    await db
      .insert(listingRefresh)
      .values({ oldItemId: '9', newItemId: '10', title: 'Old', status: 'relisted' });

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(
      (await listingsWorkbook(db, new Date('2026-12-23T12:00:00Z'))) as unknown as ArrayBuffer,
    );
    expect(wb.worksheets.map((w) => w.name)).toEqual([
      'Summary',
      'Problems',
      'Performance',
      'Discontinued',
      'Updates',
      'Updates sent',
      'Refresh due',
      'Refresh history',
    ]);
    const row2 = (name: string) => wb.getWorksheet(name)!.getRow(2);
    expect(row2('Problems').getCell(2).value).toBe('No photos');
    expect(row2('Problems').getCell(3).value).toMatchObject({ text: '111' });
    expect(row2('Discontinued').getCell(1).value).toBe('Ready to end');
    expect(row2('Updates').getCell(1).value).toBe('To review');
    expect(row2('Updates').getCell(7).value).toBe('$12.00');
    expect(row2('Refresh due').getCell(1).value).toBe('Due');
    expect(row2('Refresh history').getCell(4).value).toMatchObject({ text: '10' });
    expect(wb.getWorksheet('Updates sent')!.getRow(2).getCell(1).value).toBe('Nothing sent yet.');
    // The summary counts each tab's rows.
    const summary = wb.getWorksheet('Summary')!;
    const counts = Object.fromEntries(
      [5, 6, 7, 8, 9, 10, 11].map((r) => [
        (summary.getRow(r).getCell(1).value as { text: string }).text,
        summary.getRow(r).getCell(2).value,
      ]),
    );
    expect(counts).toMatchObject({
      Problems: 1,
      Discontinued: 1,
      Updates: 1,
      'Refresh history': 1,
    });
  });
});
