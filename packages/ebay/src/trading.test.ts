import { describe, expect, it, vi } from 'vitest';
import {
  TradingApiError,
  TradingClient,
  xmlEscape,
  SITE_ID_MOTORS,
  siteIdForCode,
} from './trading';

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
  <QuantityAvailable>20</QuantityAvailable>
  <ListingDetails><StartTime>2026-09-01T14:02:11.000Z</StartTime></ListingDetails></Item>`;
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
      startTime: '2026-09-01T14:02:11.000Z',
    });
    expect(listings[1]!.startTime).toBeNull();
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

const wrap = (call: string, body: string, ack = 'Success') =>
  `<?xml version="1.0" encoding="UTF-8"?><${call}Response xmlns="urn:ebay:apis:eBLBaseComponents"><Ack>${ack}</Ack>${body}</${call}Response>`;

const clientFor = (...xml: string[]) => {
  const fetchMock = vi.fn<typeof fetch>();
  for (const x of xml) fetchMock.mockResolvedValueOnce(new Response(x));
  return {
    fetchMock,
    client: new TradingClient({
      env: 'production',
      getAccessToken: async () => 't',
      fetch: fetchMock,
    }),
  };
};

describe('TradingClient.getItemDetail', () => {
  it('parses item specifics, photos, watchers and product IDs', async () => {
    const { client, fetchMock } = clientFor(
      wrap(
        'GetItem',
        `<Item><ItemID>111</ItemID><SKU>A-1</SKU><Title>Wrench</Title>
        <PrimaryCategory><CategoryID>42</CategoryID></PrimaryCategory>
        <ItemSpecifics>
          <NameValueList><Name>Brand</Name><Value>Steelman</Value></NameValueList>
          <NameValueList><Name>Type</Name><Value>Socket</Value><Value>Wrench</Value></NameValueList>
        </ItemSpecifics>
        <Variations><VariationSpecificsSet><NameValueList><Name>Size</Name><Value>M</Value><Value>L</Value></NameValueList></VariationSpecificsSet></Variations>
        <PictureDetails><PictureURL>https://i/1.jpg</PictureURL></PictureDetails>
        <WatchCount>7</WatchCount>
        <ProductListingDetails><UPC>Does not apply</UPC><BrandMPN><MPN>00028</MPN></BrandMPN></ProductListingDetails>
        <SellingStatus><ListingStatus>Active</ListingStatus></SellingStatus></Item>`,
      ),
    );
    const d = await client.getItemDetail('111');
    expect(d).toMatchObject({
      itemId: '111',
      sku: 'A-1',
      categoryId: '42',
      specifics: { Brand: ['Steelman'], Type: ['Socket', 'Wrench'], Size: ['M', 'L'] },
      pictureCount: 1,
      watchCount: 7,
      upc: null,
      mpn: '00028',
      brand: 'Steelman',
      listingStatus: 'Active',
    });
    expect(String(fetchMock.mock.calls[0]![1]!.body)).toContain(
      '<IncludeItemSpecifics>true</IncludeItemSpecifics>',
    );
  });
});

describe('TradingClient.getAdminEndedListings', () => {
  it('pages and reads the policy violation', async () => {
    const pageXml = (n: number, items: string) =>
      wrap(
        'GetSellerList',
        `<ItemArray>${items}</ItemArray><PaginationResult><TotalNumberOfPages>2</TotalNumberOfPages></PaginationResult>`,
      );
    const { client } = clientFor(
      pageXml(
        1,
        `<Item><ItemID>9</ItemID><SKU>X</SKU><Title>T</Title><ListingDetails><EndTime>2026-12-01T00:00:00Z</EndTime></ListingDetails>
         <ItemPolicyViolation><PolicyID>123</PolicyID><PolicyText>Prohibited item</PolicyText></ItemPolicyViolation></Item>`,
      ),
      pageXml(2, `<Item><ItemID>10</ItemID><Title>U</Title></Item>`),
    );
    const rows = await client.getAdminEndedListings(new Date('2026-11-01'), new Date('2026-12-21'));
    expect(rows).toEqual([
      {
        itemId: '9',
        sku: 'X',
        title: 'T',
        endTime: '2026-12-01T00:00:00Z',
        policyId: '123',
        policyText: 'Prohibited item',
      },
      { itemId: '10', sku: null, title: 'U', endTime: null, policyId: null, policyText: null },
    ]);
  });
});

describe('TradingClient.endItems', () => {
  it('matches results by correlation ID and keeps going on partial failure', async () => {
    const { client, fetchMock } = clientFor(
      wrap(
        'EndItems',
        `<EndItemResponseContainer><EndTime>2026-12-21T10:00:00Z</EndTime><CorrelationID>0</CorrelationID></EndItemResponseContainer>
         <EndItemResponseContainer><CorrelationID>1</CorrelationID><Errors><ErrorCode>17</ErrorCode><SeverityCode>Error</SeverityCode><LongMessage>Not yours</LongMessage></Errors></EndItemResponseContainer>
         <EndItemResponseContainer><CorrelationID>2</CorrelationID><Errors><ErrorCode>1047</ErrorCode><SeverityCode>Error</SeverityCode><LongMessage>Already ended</LongMessage></Errors></EndItemResponseContainer>`,
        'PartialFailure',
      ),
    );
    const r = await client.endItems([
      { itemId: '1', reason: 'NotAvailable' },
      { itemId: '2', reason: 'NotAvailable' },
      { itemId: '3', reason: 'NotAvailable' },
    ]);
    expect(r).toEqual([
      { itemId: '1', ended: true, endTime: '2026-12-21T10:00:00Z', error: null },
      { itemId: '2', ended: false, endTime: null, error: '[17] Not yours' },
      { itemId: '3', ended: true, endTime: null, error: null },
    ]);
    expect(String(fetchMock.mock.calls[0]![1]!.body)).toContain(
      '<EndingReason>NotAvailable</EndingReason>',
    );
    await expect(
      client.endItems(
        Array.from({ length: 11 }, (_, i) => ({
          itemId: String(i),
          reason: 'NotAvailable' as const,
        })),
      ),
    ).rejects.toThrow();
  });
});

describe('TradingClient.getListingContent', () => {
  const sellerList = (items: string, total = 1) =>
    `<GetSellerListResponse xmlns="urn:ebay:apis:eBLBaseComponents"><Ack>Success</Ack>` +
    `<PaginationResult><TotalNumberOfPages>${total}</TotalNumberOfPages></PaginationResult>` +
    `<ItemArray>${items}</ItemArray></GetSellerListResponse>`;

  it('reads content, package and specifics, and skips ended listings', async () => {
    const { client, fetchMock } = clientFor(
      sellerList(
        `<Item><ItemID>111</ItemID><SKU>00028-S</SKU><Title>Scraper &amp; Tool</Title>` +
          `<Description>&lt;p&gt;Hello&lt;/p&gt;</Description>` +
          `<StartPrice currencyID="USD">9.99</StartPrice><Currency>USD</Currency>` +
          `<SellingStatus><ListingStatus>Active</ListingStatus></SellingStatus>` +
          `<PictureDetails><PictureURL>https://i.ebayimg.com/a.jpg</PictureURL></PictureDetails>` +
          `<ShippingPackageDetails><PackageDepth unit="in">2</PackageDepth><PackageLength unit="in">9</PackageLength>` +
          `<PackageWidth unit="in">7</PackageWidth><WeightMajor unit="lbs">0</WeightMajor><WeightMinor unit="oz">5</WeightMinor></ShippingPackageDetails>` +
          `<ItemSpecifics><NameValueList><Name>Country/Region of Manufacture</Name><Value>China</Value></NameValueList></ItemSpecifics>` +
          `</Item>` +
          `<Item><ItemID>222</ItemID><Title>Gloves</Title><SellingStatus><ListingStatus>Active</ListingStatus></SellingStatus>` +
          `<Variations><Variation><SKU>G-M</SKU><StartPrice>19.99</StartPrice></Variation><Variation><SKU>G-L</SKU><StartPrice>21.99</StartPrice></Variation></Variations></Item>` +
          `<Item><ItemID>333</ItemID><Title>Old</Title><SellingStatus><ListingStatus>Completed</ListingStatus></SellingStatus></Item>`,
      ),
    );
    const rows = await client.getListingContent(new Date('2026-12-01T00:00:00Z'));
    expect(rows.map((r) => r.itemId)).toEqual(['111', '222']);
    expect(rows[0]).toMatchObject({
      sku: '00028-S',
      title: 'Scraper & Tool',
      descriptionHtml: '<p>Hello</p>',
      price: 9.99,
      pictureUrls: ['https://i.ebayimg.com/a.jpg'],
      package: { lbs: 0, oz: 5, length: 9, width: 7, depth: 2 },
      specifics: { 'Country/Region of Manufacture': ['China'] },
      variations: [],
    });
    expect(rows[1]!.variations).toEqual([
      { sku: 'G-M', price: 19.99 },
      { sku: 'G-L', price: 21.99 },
    ]);
    const body = String(fetchMock.mock.calls[0]![1]!.body);
    expect(body).toContain('<EndTimeTo>2027-03-30T00:00:00.000Z</EndTimeTo>');
  });
});

describe('TradingClient.reviseContent and revisePrices', () => {
  const ok = (call: string) =>
    `<${call}Response xmlns="urn:ebay:apis:eBLBaseComponents"><Ack>Warning</Ack>` +
    `<Errors><SeverityCode>Warning</SeverityCode><LongMessage>Heads up</LongMessage></Errors></${call}Response>`;

  it('sends only the fields given, escaped', async () => {
    const { client, fetchMock } = clientFor(ok('ReviseFixedPriceItem'));
    const warnings = await client.reviseContent({
      itemId: '111',
      title: 'A & B',
      package: { lbs: 1, oz: 3, length: 9, width: 7, depth: 2 },
      itemSpecifics: { Brand: ['STEELMAN'], Empty: [] },
    });
    expect(warnings).toEqual(['Heads up']);
    const body = String(fetchMock.mock.calls[0]![1]!.body);
    expect(body).toContain('<ItemID>111</ItemID><Title>A &amp; B</Title>');
    expect(body).toContain(
      '<WeightMajor unit="lbs">1</WeightMajor><WeightMinor unit="oz">3</WeightMinor>',
    );
    expect(body).toContain(
      '<NameValueList><Name>Brand</Name><Value>STEELMAN</Value></NameValueList>',
    );
    expect(body).not.toContain('Empty');
    expect(body).not.toContain('<Description>');
    expect(body).not.toContain('<StartPrice>');
  });

  it('sends prices four at a time', async () => {
    const { client, fetchMock } = clientFor(
      ok('ReviseInventoryStatus'),
      ok('ReviseInventoryStatus'),
    );
    await client.revisePrices(
      ['A', 'B', 'C', 'D', 'E'].map((sku, i) => ({ itemId: '222', sku, price: 10 + i })),
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const second = String(fetchMock.mock.calls[1]![1]!.body);
    expect(second).toContain('<ItemID>222</ItemID><SKU>E</SKU><StartPrice>14.00</StartPrice>');
  });
});

describe('TradingClient.relistFixedPriceItem', () => {
  it('relists an ended listing and returns the new item ID', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(`<?xml version="1.0" encoding="UTF-8"?>
<RelistFixedPriceItemResponse xmlns="urn:ebay:apis:eBLBaseComponents"><Ack>Success</Ack>
<ItemID>170000000777</ItemID><Fees><Fee><Name>ListingFee</Name><Fee currencyID="USD">0.0</Fee></Fee></Fees>
</RelistFixedPriceItemResponse>`),
    );
    const client = new TradingClient({
      env: 'production',
      getAccessToken: async () => 'tok',
      fetch: fetchMock,
    });
    expect(await client.relistFixedPriceItem('168843133914')).toMatchObject({
      itemId: '170000000777',
    });
    const init = fetchMock.mock.calls[0]![1]!;
    expect((init.headers as Record<string, string>)['X-EBAY-API-CALL-NAME']).toBe(
      'RelistFixedPriceItem',
    );
    expect(String(init.body)).toContain('<Item><ItemID>168843133914</ItemID></Item>');
  });
  it('relists through the site it is given (eBay Motors = 100)', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(
      async () =>
        new Response(`<?xml version="1.0" encoding="UTF-8"?>
<RelistFixedPriceItemResponse xmlns="urn:ebay:apis:eBLBaseComponents"><Ack>Success</Ack>
<ItemID>170000000778</ItemID></RelistFixedPriceItemResponse>`),
    );
    const client = new TradingClient({
      env: 'production',
      getAccessToken: async () => 'tok',
      fetch: fetchMock,
    });
    await client.relistFixedPriceItem('1', { siteId: SITE_ID_MOTORS });
    await client.relistFixedPriceItem('2');
    const site = (i: number) =>
      (fetchMock.mock.calls[i]![1]!.headers as Record<string, string>)['X-EBAY-API-SITEID'];
    expect([site(0), site(1)]).toEqual(['100', '0']);
  });

  it('reads the site a listing is on', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(`<?xml version="1.0" encoding="UTF-8"?>
<GetItemResponse xmlns="urn:ebay:apis:eBLBaseComponents"><Ack>Success</Ack>
<Item><ItemID>1</ItemID><Site>eBayMotors</Site><PrimaryCategory><CategoryID>34998</CategoryID></PrimaryCategory></Item>
</GetItemResponse>`),
    );
    const client = new TradingClient({
      env: 'production',
      getAccessToken: async () => 'tok',
      fetch: fetchMock,
    });
    expect(await client.getItemSite('1')).toEqual({ site: 'eBayMotors', categoryId: '34998' });
    expect(siteIdForCode('eBayMotors')).toBe('100');
    expect(siteIdForCode('US')).toBe('0');
  });
});
