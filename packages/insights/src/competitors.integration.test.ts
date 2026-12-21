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

  it('checks a seventh of the UPC listings per run and alerts on undercuts', async () => {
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
    const deps = {
      db,
      browse: {
        searchByGtin: async (gtin: string) => {
          asked.push(gtin);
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
    expect(await refreshCompetitorPrices(deps)).toEqual({ watched: 14, checked: 1, failed: 1 });
    expect(asked).toEqual(['00000001005', '00000001015']);
    const rows = await competitorRows(db);
    const r100 = rows.find((r) => r.itemId === '100')!;
    expect(r100).toMatchObject({ competitors: 1, lowestTotal: 16, lowestSeller: 'tools', gap: 20 });
    expect(rows.find((r) => r.itemId === '101')!.error).toContain('bad gtin');
    expect((await db.select().from(alert)).map((a) => a.title)).toEqual([
      '1 listing is undercut by more than 5%',
    ]);
    expect(await competitorCoverage(db)).toEqual({ withGtin: 14, checked: 2 });
    // The next run takes the next two.
    asked.length = 0;
    await refreshCompetitorPrices(deps);
    expect(asked).toEqual(['00000001025', '00000001035']);
  });
});
