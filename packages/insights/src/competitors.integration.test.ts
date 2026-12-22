/** Competitor price watch against a database (TEST_DATABASE_URL). */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { alert, createDb, ebayListing, listingDetail, type Db } from '@emp/db';
import { freshTestDatabase } from '@emp/db/testing';
import { EbayApiError } from '@emp/ebay';
import { competitorCoverage, competitorRows, refreshCompetitorPrices } from './competitors';

const base = process.env.TEST_DATABASE_URL;

describe.skipIf(!base)('competitor prices (integration)', () => {
  let db: Db;
  let close: () => Promise<void>;
  beforeAll(async () => {
    const c = createDb(await freshTestDatabase(base!, 'competitors'), { max: 2 });
    db = c.db;
    close = () => c.sql.end();
  });
  afterAll(async () => close?.());

  it('checks every listing due, keeps going past failures, and re-checks weekly', async () => {
    const ids = Array.from({ length: 14 }, (_, i) => String(100 + i));
    await db
      .insert(ebayListing)
      .values(ids.map((id) => ({ itemId: id, sku: `S${id}`, title: `T${id}`, price: '20.00' })));
    await db
      .insert(ebayListing)
      .values({ itemId: '999', sku: 'N', title: 'No UPC', price: '5.00' });
    await db
      .insert(listingDetail)
      .values([
        ...ids.map((id) => ({ itemId: id, upc: `0000000${id}5` })),
        { itemId: '999', upc: null },
      ]);
    const asked: string[] = [];
    /** Set to make every search fail with this HTTP status. */
    let failWith: number | null = null;
    /** Searches allowed before eBay answers 429. */
    let quota = Infinity;
    let now = new Date('2026-12-01T06:30:00Z');
    const day = 86_400_000;
    const deps = {
      db,
      now: () => now,
      pauseMs: 0,
      browse: {
        searchByGtin: async (gtin: string) => {
          if (quota-- <= 0) throw new EbayApiError('rate limited', 429, '{}');
          asked.push(gtin);
          if (failWith) throw new EbayApiError('eBay is down', failWith, '{}');
          if (gtin === '00000001015') throw new EbayApiError('bad gtin', 400, '{}');
          const cheap = gtin === '00000001005' ? 15 : 25;
          return [
            {
              itemId: gtin.slice(7, 10),
              title: 'ours',
              price: 1,
              shipping: 0,
              currency: 'USD',
              seller: null,
              condition: null,
              url: null,
            },
            {
              itemId: 'x' + gtin,
              title: 'Other',
              price: cheap,
              shipping: 1,
              currency: 'USD',
              seller: 'tools',
              condition: 'New',
              url: null,
            },
          ];
        },
      },
    };

    // The first run checks them all; a bad UPC is recorded and doesn't stop the run.
    expect(await refreshCompetitorPrices(deps)).toEqual({
      watched: 14,
      due: 14,
      checked: 13,
      failed: 1,
    });
    expect(asked).toHaveLength(14);
    const rows = await competitorRows(db);
    const r100 = rows.find((r) => r.itemId === '100')!;
    expect(r100).toMatchObject({ competitors: 1, lowestTotal: 16, lowestSeller: 'tools', gap: 20 });
    expect(rows.find((r) => r.itemId === '101')!.error).toContain('bad gtin');
    expect((await db.select().from(alert)).map((a) => a.title)).toEqual([
      '1 listing is undercut by more than 5%',
    ]);
    expect(await competitorCoverage(db, now)).toEqual({ withGtin: 14, checked: 13 });

    // The next night only the failed one is due.
    asked.length = 0;
    now = new Date(now.getTime() + day);
    expect(await refreshCompetitorPrices(deps)).toMatchObject({ due: 1, failed: 1 });
    expect(asked).toEqual(['00000001015']);

    // A week on, all are due again. eBay's limit stops the run, keeping what was done...
    asked.length = 0;
    now = new Date(now.getTime() + 6 * day + 3_600_000);
    quota = 5;
    const limited = await refreshCompetitorPrices(deps);
    expect(limited).toMatchObject({ due: 14, checked: 4, failed: 1 });
    expect(limited.stopped).toContain('limit');
    expect(await competitorCoverage(db, now)).toEqual({ withGtin: 14, checked: 4 });
    // ...and the next run carries on with the rest.
    quota = Infinity;
    asked.length = 0;
    expect(await refreshCompetitorPrices(deps)).toMatchObject({ due: 10, checked: 9, failed: 1 });
    expect(asked).not.toContain('00000001005');

    // If every search fails, the run stops after ten, and the listings keep their last result.
    now = new Date(now.getTime() + 7 * day);
    failWith = 500;
    const down = await refreshCompetitorPrices(deps);
    expect(down).toMatchObject({ due: 14, checked: 0, failed: 10 });
    expect(down.stopped).toContain('10 searches in a row failed');
    expect((await competitorRows(db)).find((r) => r.itemId === '100')!.lowestTotal).toBe(16);

    // A refused token stops the run with an error.
    failWith = 401;
    await expect(refreshCompetitorPrices(deps)).rejects.toThrow('eBay is down');
  });
});
