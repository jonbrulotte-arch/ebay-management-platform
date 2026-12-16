import { describe, expect, it, vi } from 'vitest';
import { TradingApiError, TradingClient, xmlEscape } from './trading';

const page = (n: number, total: number, items: string) => `<?xml version="1.0" encoding="UTF-8"?>
<GetMyeBaySellingResponse xmlns="urn:ebay:apis:eBLBaseComponents">
  <Ack>Success</Ack>
  <ActiveList>
    <ItemArray>${items}</ItemArray>
    <PaginationResult><TotalNumberOfPages>${total}</TotalNumberOfPages><TotalNumberOfEntries>3</TotalNumberOfEntries></PaginationResult>
  </ActiveList>
</GetMyeBaySellingResponse>`;

const ITEM_1 = `<Item><ItemID>168843133914</ItemID><SKU>00028-S-KH</SKU>
  <Title>Steelman Professional Tire Inner Liner Scraper &amp; Repair Tool 00028-S-KH</Title>
  <SellingStatus><CurrentPrice currencyID="USD">15.99</CurrentPrice></SellingStatus>
  <QuantityAvailable>20</QuantityAvailable></Item>`;
const ITEM_2 = `<Item><ItemID>166544356771</ItemID><SKU>00040N</SKU><Title>Valve Stem Puller</Title>
  <SellingStatus><CurrentPrice currencyID="USD">11.99</CurrentPrice></SellingStatus>
  <QuantityAvailable>4</QuantityAvailable></Item>`;
const GLOVES = `<Item><ItemID>170000000001</ItemID><Title>Mechanic Gloves</Title>
  <SellingStatus><CurrentPrice currencyID="USD">19.99</CurrentPrice></SellingStatus>
  <Variations><Variation><SKU>GLV-M</SKU></Variation><Variation><SKU>GLV-L</SKU></Variation></Variations></Item>`;

describe('TradingClient.getActiveListings', () => {
  it('pages through GetMyeBaySelling and parses items, prices and variations', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(page(1, 2, ITEM_1 + ITEM_2)))
      .mockResolvedValueOnce(new Response(page(2, 2, GLOVES)));
    const client = new TradingClient({
      env: 'production',
      getAccessToken: async () => 'tok',
      fetch: fetchMock,
    });

    const listings = await client.getActiveListings();

    expect(listings).toHaveLength(3);
    expect(listings[0]).toEqual({
      itemId: '168843133914',
      sku: '00028-S-KH',
      variationSkus: [],
      title: 'Steelman Professional Tire Inner Liner Scraper & Repair Tool 00028-S-KH',
      price: 15.99,
      currency: 'USD',
      quantityAvailable: 20,
      categoryId: null,
    });
    expect(listings[2]!.variationSkus).toEqual(['GLV-M', 'GLV-L']);
    expect(listings[2]!.sku).toBeNull();

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe('https://api.ebay.com/ws/api.dll');
    const headers = init!.headers as Record<string, string>;
    expect(headers['X-EBAY-API-CALL-NAME']).toBe('GetMyeBaySelling');
    expect(headers['X-EBAY-API-IAF-TOKEN']).toBe('tok');
    expect(String(init!.body)).toContain('<PageNumber>1</PageNumber>');
    expect(String(fetchMock.mock.calls[1]![1]!.body)).toContain('<PageNumber>2</PageNumber>');
  });

  it('throws TradingApiError with eBay error details on Failure', async () => {
    const xml = `<GetMyeBaySellingResponse><Ack>Failure</Ack><Errors><ShortMessage>Auth</ShortMessage>
      <LongMessage>Invalid IAF token.</LongMessage><ErrorCode>21916984</ErrorCode><SeverityCode>Error</SeverityCode></Errors>
      </GetMyeBaySellingResponse>`;
    const client = new TradingClient({
      env: 'sandbox',
      getAccessToken: async () => 'bad',
      fetch: vi.fn<typeof fetch>().mockResolvedValue(new Response(xml)),
    });
    const err = await client.getActiveListings().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TradingApiError);
    expect((err as TradingApiError).errors[0]).toEqual({
      code: '21916984',
      message: 'Invalid IAF token.',
      severity: 'Error',
    });
  });
});

describe('xmlEscape', () => {
  it('escapes XML special characters', () => {
    expect(xmlEscape(`1/2" & <3>'`)).toBe('1/2&quot; &amp; &lt;3&gt;&apos;');
  });
});
