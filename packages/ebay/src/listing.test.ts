import { describe, expect, it, vi } from 'vitest';
import { draftProblems, itemXml, type ListingDraft } from './listing';
import { parsePolicies } from './policies';
import { parseAspects } from './taxonomy';
import { publishResult, TradingApiError, TradingClient } from './trading';

const base: ListingDraft = {
  sku: '00040N',
  title: 'Steelman Valve Stem Puller 00040N',
  descriptionHtml: '<p>Pulls stems & cores</p>',
  categoryId: '33733',
  conditionId: 1000,
  currency: 'USD',
  price: 11.99,
  quantity: 4,
  pictureUrls: ['https://images.salsify.com/a.jpg'],
  itemSpecifics: { Brand: ['Steelman'], MPN: ['00040N'] },
  upc: '012345678905',
  sellerProfiles: { shippingProfileId: '1', returnProfileId: '2', paymentProfileId: '3' },
  location: { postalCode: '53186', country: 'US' },
};

const variationDraft: ListingDraft = {
  ...base,
  sku: null,
  price: undefined,
  quantity: undefined,
  upc: null,
  variations: {
    axes: [{ name: 'Glove Size', values: ['S', 'M'] }],
    items: [
      { sku: 'FROGSA-05-008', price: 19.99, quantity: 3, specifics: { 'Glove Size': 'S' } },
      {
        sku: 'FROGSA-05-009',
        price: 19.99,
        quantity: 0,
        specifics: { 'Glove Size': 'M' },
        upc: '1',
      },
    ],
  },
};

describe('itemXml', () => {
  it('builds a single-item listing with escaped values, policies and UPC', () => {
    const xml = itemXml(base);
    expect(xml).toContain('<Description>&lt;p&gt;Pulls stems &amp; cores&lt;/p&gt;</Description>');
    expect(xml).toContain('<SKU>00040N</SKU><StartPrice>11.99</StartPrice><Quantity>4</Quantity>');
    expect(xml).toContain('<ShippingProfileID>1</ShippingProfileID>');
    expect(xml).toContain('<UPC>012345678905</UPC>');
    expect(xml).toContain(
      '<NameValueList><Name>Brand</Name><Value>Steelman</Value></NameValueList>',
    );
    expect(xml).not.toContain('<Variations>');
  });

  it('builds a variation listing; a missing UPC becomes "Does not apply"', () => {
    const xml = itemXml(variationDraft);
    expect(xml).toContain(
      '<VariationSpecificsSet><NameValueList><Name>Glove Size</Name><Value>S</Value><Value>M</Value></NameValueList></VariationSpecificsSet>',
    );
    expect(xml).toContain(
      '<SKU>FROGSA-05-008</SKU><StartPrice>19.99</StartPrice><Quantity>3</Quantity>',
    );
    expect(xml).toContain('<UPC>Does not apply</UPC>');
    expect(xml).not.toContain('<SKU></SKU>');
  });
});

describe('draftProblems', () => {
  it('accepts valid drafts', () => {
    expect(draftProblems(base)).toEqual([]);
    expect(draftProblems(variationDraft)).toEqual([]);
  });

  it('names the field of each problem', () => {
    const fields = draftProblems({
      ...base,
      title: 'x'.repeat(81),
      price: 0,
      pictureUrls: [],
      sellerProfiles: { shippingProfileId: '', returnProfileId: '2', paymentProfileId: '3' },
    }).map((p) => p.field);
    expect(fields).toEqual(['title', 'pictures', 'shippingPolicy', 'price']);
  });

  it('catches duplicate variation combinations and axes used as specifics', () => {
    const v = variationDraft.variations!;
    const problems = draftProblems({
      ...variationDraft,
      itemSpecifics: { ...base.itemSpecifics, 'Glove Size': ['S'] },
      variations: {
        ...v,
        items: [v.items[0]!, { ...v.items[1]!, specifics: { 'Glove Size': 'S' } }],
      },
    }).map((p) => p.message);
    expect(problems).toContain(
      'Glove Size is a variation axis and an item specific; it can only be one',
    );
    expect(problems).toContain('FROGSA-05-009: another variation has the same Glove Size');
  });
});

describe('TradingClient publish', () => {
  const client = (body: string) => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response(body));
    return {
      fetchMock,
      c: new TradingClient({
        env: 'production',
        getAccessToken: async () => 't',
        fetch: fetchMock,
      }),
    };
  };

  it('AddFixedPriceItem returns the item ID, non-zero fees and warnings', async () => {
    const { c, fetchMock } =
      client(`<AddFixedPriceItemResponse xmlns="urn:ebay:apis:eBLBaseComponents">
      <Ack>Warning</Ack><ItemID>167000000001</ItemID>
      <Fees><Fee><Name>ListingFee</Name><Fee currencyID="USD">0.35</Fee></Fee>
            <Fee><Name>BoldFee</Name><Fee currencyID="USD">0.0</Fee></Fee></Fees>
      <Errors><ErrorCode>21919456</ErrorCode><LongMessage>Add UPC</LongMessage><SeverityCode>Warning</SeverityCode></Errors>
    </AddFixedPriceItemResponse>`);
    const res = await c.addFixedPriceItem(base);
    expect(res).toEqual({
      itemId: '167000000001',
      fees: { ListingFee: 0.35 },
      warnings: ['[21919456] Add UPC'],
    });
    const init = fetchMock.mock.calls[0]![1]!;
    expect((init.headers as Record<string, string>)['X-EBAY-API-CALL-NAME']).toBe(
      'AddFixedPriceItem',
    );
    expect(String(init.body)).toContain('<AddFixedPriceItemRequest');
    expect(String(init.body)).toContain('<Item><Title>');
  });

  it('VerifyAddFixedPriceItem throws with eBay errors on failure', async () => {
    const { c } = client(`<VerifyAddFixedPriceItemResponse><Ack>Failure</Ack>
      <Errors><ErrorCode>21919303</ErrorCode><LongMessage>The item specific Type is missing.</LongMessage><SeverityCode>Error</SeverityCode></Errors>
    </VerifyAddFixedPriceItemResponse>`);
    const err = await c.verifyAddFixedPriceItem(base).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TradingApiError);
    expect((err as TradingApiError).errors[0]!.message).toBe('The item specific Type is missing.');
  });

  it('publishResult handles a response with no fees', () => {
    expect(publishResult({ Ack: 'Success' })).toEqual({ itemId: null, fees: {}, warnings: [] });
  });
});

describe('REST parsers', () => {
  it('parses category aspects', () => {
    const [a] = parseAspects({
      aspects: [
        {
          localizedAspectName: 'Type',
          aspectConstraint: {
            aspectRequired: true,
            aspectMode: 'SELECTION_ONLY',
            itemToAspectCardinality: 'SINGLE',
            aspectEnabledForVariations: false,
          },
          aspectValues: [{ localizedValue: 'Puller' }],
        },
      ],
    });
    expect(a).toEqual({
      name: 'Type',
      required: true,
      recommended: false,
      selectionOnly: true,
      multiValued: false,
      variationAllowed: false,
      values: ['Puller'],
    });
  });

  it('parses business policies', () => {
    expect(
      parsePolicies('fulfillment', {
        fulfillmentPolicies: [{ fulfillmentPolicyId: '99', name: 'USPS First Class' }],
      }),
    ).toEqual([{ kind: 'fulfillment', id: '99', name: 'USPS First Class', description: null }]);
  });
});

describe('category tree', () => {
  it('flattens the tree with paths, parents and leaves', async () => {
    const { flattenCategoryTree, parseSuggestions } = await import('./taxonomy');
    const cats = flattenCategoryTree({
      category: { categoryId: '0', categoryName: 'Root' },
      childCategoryTreeNodes: [
        {
          category: { categoryId: '6000', categoryName: 'eBay Motors' },
          categoryTreeNodeLevel: 1,
          childCategoryTreeNodes: [
            {
              category: { categoryId: '179466', categoryName: 'Tire Repair Kits & Tools' },
              categoryTreeNodeLevel: 2,
              leafCategoryTreeNode: true,
            },
          ],
        },
      ],
    });
    expect(cats).toEqual([
      {
        categoryId: '6000',
        name: 'eBay Motors',
        path: 'eBay Motors',
        parentId: null,
        leaf: false,
        level: 1,
      },
      {
        categoryId: '179466',
        name: 'Tire Repair Kits & Tools',
        path: 'eBay Motors > Tire Repair Kits & Tools',
        parentId: '6000',
        leaf: true,
        level: 2,
      },
    ]);
    expect(
      parseSuggestions({
        categorySuggestions: [
          {
            category: { categoryId: '179466', categoryName: 'Tire Repair Kits & Tools' },
            categoryTreeNodeAncestors: [
              { categoryId: '34998', categoryName: 'Tools & Supplies', categoryTreeNodeLevel: 2 },
              { categoryId: '6000', categoryName: 'eBay Motors', categoryTreeNodeLevel: 1 },
            ],
          },
        ],
      }),
    ).toEqual([
      {
        categoryId: '179466',
        name: 'Tire Repair Kits & Tools',
        path: 'eBay Motors > Tools & Supplies > Tire Repair Kits & Tools',
      },
    ]);
  });
});
