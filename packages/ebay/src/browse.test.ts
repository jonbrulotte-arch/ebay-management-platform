import { describe, expect, it, vi } from 'vitest';
import { BrowseClient, cachedApplicationToken, parseItemSummaries } from './browse';
import { EbayRestClient } from './rest';

describe('BrowseClient', () => {
  it('searches by GTIN and reads price, cheapest shipping and seller', async () => {
    const f = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          itemSummaries: [
            {
              itemId: 'v1|123|0',
              legacyItemId: '123',
              title: 'Wrench',
              price: { value: '19.99', currency: 'USD' },
              shippingOptions: [
                { shippingCost: { value: '4.00' } },
                { shippingCost: { value: '0.00' } },
              ],
              seller: { username: 'toolshop' },
              condition: 'New',
              itemWebUrl: 'https://www.ebay.com/itm/123',
            },
            { itemId: 'v1|456|0', title: 'No price' },
            { itemId: 'v1|789|0', title: 'Calc', price: { value: '18', currency: 'USD' } },
          ],
        }),
      ),
    );
    const rest = new EbayRestClient({
      env: 'production',
      getAccessToken: async () => 'app',
      fetch: f,
    });
    const r = await new BrowseClient(rest).searchByGtin('012345678905');
    expect(r).toEqual([
      {
        itemId: '123',
        title: 'Wrench',
        price: 19.99,
        shipping: 0,
        currency: 'USD',
        seller: 'toolshop',
        condition: 'New',
        url: 'https://www.ebay.com/itm/123',
      },
      {
        itemId: '789',
        title: 'Calc',
        price: 18,
        shipping: null,
        currency: 'USD',
        seller: null,
        condition: null,
        url: null,
      },
    ]);
    const url = new URL(String(f.mock.calls[0]![0]));
    expect(url.searchParams.get('gtin')).toBe('012345678905');
    expect(url.searchParams.get('filter')).toContain('conditions:{NEW}');
    expect(parseItemSummaries(null)).toEqual([]);
  });

  it('reuses the application token until it nearly expires', async () => {
    const applicationToken = vi
      .fn()
      .mockResolvedValue({ accessToken: 'a', expiresAt: new Date(Date.now() + 3600_000) });
    const get = cachedApplicationToken({ applicationToken });
    await get();
    await get();
    expect(applicationToken).toHaveBeenCalledTimes(1);
  });
});
