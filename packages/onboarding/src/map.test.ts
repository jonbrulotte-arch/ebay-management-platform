import { describe, expect, it } from 'vitest';
import type { CategoryAspect } from '@emp/ebay';
import {
  categoryFor,
  composeTitle,
  detectAxes,
  mapSingle,
  mapVariation,
  skipReason,
  withInheritance,
  type Raw,
} from './map';
import {
  DEFAULT_ONBOARDING_SETTINGS,
  normalizeOnboardingSettings,
  type OnboardingSettings,
} from './settings';
import { renderTemplate, templateFields, TemplateError } from './template';
import { pickShipFrom } from './inventory';
import { descriptionValues, padded2000, splitBullet } from './map';
import { PLACEHOLDER_DESCRIPTION_TEMPLATE } from './template';

const settings: OnboardingSettings = {
  ...DEFAULT_ONBOARDING_SETTINGS,
  postalCode: '53186',
  returnPolicyId: 'R1',
  paymentPolicyId: 'P1',
  defaultShippingPolicyId: 'S-default',
  shippingPolicyByShipMethod: { 'UPS Ground': 'S-ups' },
  categoryByJspCategory: { 'Automotive Tools|Tire Shop': '179466' },
};

const crayons: Raw = {
  'salsify:id': '00063-CASE-10',
  'Part Number': '00063-CASE-10',
  Brand: 'STEELMAN',
  UPC: '099198000630',
  'Item Name': { 'en-US': 'White Tire Marking Crayons, Box of 12 (10-Pack)' },
  'Product Description': { 'en-US': 'Long-lasting <b>markers</b> & more.' },
  'Feature Bullets': { 'en-US': ['MULTI-USE - Ideal', 'NO LEAD'] },
  Color: { 'en-US': 'White' },
  Material: { 'en-US': 'Wax' },
  'Country of Origin': 'China',
  'Inventory Status': 'Case Pack Program',
  'JSP Category': 'Automotive Tools|Tire Shop|Tire Repair',
  'eBay Price': '49.99',
  'eBay: Price Ready': 'Yes',
  'Available Inventory': '21',
  'Ship Method': 'UPS Ground',
  'Marketplace Image URLs': [
    'https://images.salsify.com/a.jpg',
    'https://images.salsify.com/b.jpg',
  ],
  'Needs Prop 65 Warning?': true,
  'Prop 65 Text': 'WARNING: Cancer',
};

describe('mapSingle', () => {
  it('maps a ready product with no errors', () => {
    const { draft, problems, categorySource, shipMethod } = mapSingle(crayons, { settings });
    expect(problems.filter((p) => p.severity === 'error')).toEqual([]);
    expect(draft.title).toBe(
      'Steelman White Tire Marking Crayons, Box of 12 (10-Pack) 00063-CASE-10',
    );
    expect(draft).toMatchObject({
      sku: '00063-CASE-10',
      categoryId: '179466',
      price: 49.99,
      quantity: 21,
      upc: '099198000630',
      sellerProfiles: { shippingProfileId: 'S-ups', returnProfileId: 'R1', paymentProfileId: 'P1' },
      pictureUrls: ['https://images.salsify.com/a.jpg', 'https://images.salsify.com/b.jpg'],
    });
    expect(draft.itemSpecifics).toMatchObject({
      Brand: ['Steelman'],
      MPN: ['00063-CASE-10'],
      Color: ['White'],
      'Country/Region of Manufacture': ['China'],
    });
    expect(categorySource).toBe('jsp-category');
    expect(shipMethod).toBe('UPS Ground');
    // The store template: bullets split at " - ", Product Description as HTML, Prop 65 image.
    expect(draft.descriptionHtml).toContain('<LI><b>MULTI-USE</b> - Ideal</LI><LI>NO LEAD</LI>');
    expect(draft.descriptionHtml).toContain('Long-lasting <b>markers</b> & more.');
    expect(draft.descriptionHtml).toContain('Prop65Warning.jpg');
    expect(draft.descriptionHtml).toContain('<span class="price">$49.99</span>');
    expect(draft.descriptionHtml).toContain('LOGO_Steelman_logo_TM_Black_750x140.png');
    expect(draft.descriptionHtml).not.toMatch(/http:\/\/|\n|\s{2}/);
  });

  it('prefers the eBay Item Title and Salsify category when present', () => {
    const { draft } = mapSingle(
      { ...crayons, 'eBay Item Title': 'Custom title', 'eBay Category Number': '12345' },
      { settings },
    );
    expect(draft.title).toBe('Custom title');
    expect(draft.categoryId).toBe('12345');
  });

  it('names each blocking problem', () => {
    const { problems } = mapSingle(
      {
        ...crayons,
        'eBay: Price Ready': 'No',
        'Available Inventory': '0',
        'JSP Category': 'Hand Tools',
        'Ship Method': 'Freight',
        'Marketplace Image URLs': [],
      },
      { settings: { ...settings, defaultShippingPolicyId: '' } },
    );
    const errors = problems.filter((p) => p.severity === 'error').map((p) => p.field);
    expect(errors.sort()).toEqual([
      'categoryId',
      'pictures',
      'price',
      'quantity',
      'shippingPolicy',
    ]);
    expect(problems.find((p) => p.field === 'shippingPolicy')!.message).toContain('"Freight"');
  });

  it('checks required eBay aspects and fills them from Salsify properties of the same name', () => {
    const aspects: CategoryAspect[] = [
      {
        name: 'Type',
        required: true,
        recommended: false,
        selectionOnly: false,
        multiValued: false,
        variationAllowed: false,
        values: [],
      },
      {
        name: 'Number of Pieces',
        required: true,
        recommended: false,
        selectionOnly: false,
        multiValued: false,
        variationAllowed: false,
        values: [],
      },
    ];
    const { draft, problems } = mapSingle(
      { ...crayons, 'Number of Pieces': '12' },
      { settings, aspects },
    );
    expect(draft.itemSpecifics['Number of Pieces']).toEqual(['12']);
    expect(problems).toContainEqual({
      field: 'itemSpecifics.Type',
      message: 'eBay requires the item specific "Type" for this category',
      severity: 'error',
    });
    const fixed = mapSingle(
      crayons,
      { settings, aspects },
      { itemSpecifics: { Type: ['Crayon'], 'Number of Pieces': ['12'] } },
    );
    expect(fixed.problems.filter((p) => p.severity === 'error')).toEqual([]);
  });

  it('reports a broken description template instead of throwing', () => {
    const { problems } = mapSingle(crayons, {
      settings: { ...settings, descriptionTemplate: '{{#if Color}}x' },
    });
    expect(problems.find((p) => p.field === 'description')!.message).toContain('not closed');
  });
});

describe('titles', () => {
  it('shortens the name at a word break and keeps the part number', () => {
    const t = composeTitle(
      'Steelman',
      'Heavy Duty Wall Mount Tire Repair Supply Storage Cabinet with Magnetic Closure and Lock',
      '4000-CB',
    );
    expect(t.length).toBeLessThanOrEqual(80);
    expect(t.startsWith('Steelman Heavy Duty')).toBe(true);
    expect(t.endsWith(' 4000-CB')).toBe(true);
  });
  it('does not end on a connecting word', () => {
    const t = composeTitle(
      'Steelman',
      'Extra Long Reach Magnetic Pickup Tool with Telescoping Handle and LED Light for Engine Bays',
      '97201',
    );
    expect(t).toBe('Steelman Extra Long Reach Magnetic Pickup Tool with Telescoping Handle 97201');
  });
  it('does not repeat the brand or part number', () => {
    expect(composeTitle('Steelman', 'Steelman Crayons 00063', '00063')).toBe(
      'Steelman Crayons 00063',
    );
  });
});

describe('inheritance, skipping and categories', () => {
  const parent: Raw = {
    'salsify:id': 'FROGSA-05',
    Brand: '212 PERFORMANCE',
    'Item Name': { 'en-US': 'Leather Gloves' },
  };
  const child: Raw = {
    'salsify:id': 'FROGSA-05-008',
    'salsify:parent_id': 'FROGSA-05',
    'Item Name': { 'en-US': 'Leather Gloves, Small' },
    Brand: '',
  };

  it('fills a variant from its parent; the variant wins where it has a value', () => {
    const merged = withInheritance(child, (id) => (id === 'FROGSA-05' ? parent : undefined));
    expect(merged.Brand).toBe('212 PERFORMANCE');
    expect(merged['Item Name']).toEqual({ 'en-US': 'Leather Gloves, Small' });
    expect(merged['salsify:id']).toBe('FROGSA-05-008');
  });

  it('skips discontinued, restricted and already-listed products', () => {
    expect(skipReason({ 'Inventory Status': ['Case Pack Program', 'Discontinued'] })).toContain(
      'Discontinued',
    );
    expect(skipReason({ 'Inventory Status': 'Customer Restricted' })).toContain(
      'Customer Restricted',
    );
    expect(skipReason({ 'eBay ID': '1234' })).toBe('Already on eBay (eBay ID 1234)');
    expect(skipReason(crayons)).toBeNull();
  });

  it('uses the most specific JSP Category entry', () => {
    const s = {
      ...settings,
      categoryByJspCategory: {
        'Automotive Tools': '1',
        'Automotive Tools|Tire Shop|Tire Repair': '2',
      },
    };
    expect(categoryFor(crayons, s)).toEqual({ categoryId: '2', source: 'jsp-category' });
    expect(categoryFor(crayons, s, '99')).toEqual({ categoryId: '99', source: 'override' });
  });
});

describe('variation listings', () => {
  const glove = (sku: string, size: string, color = 'Black'): Raw => ({
    ...crayons,
    'salsify:id': sku,
    'Part Number': sku,
    'Item Name': { 'en-US': `Leather Operator Gloves in ${color}, ${size}` },
    Color: { 'en-US': color },
    Size: { 'en-US': size },
    'Glove Size': size,
    'Apparel Size': size,
    'Marketplace Image URLs': [`https://images.salsify.com/${sku}.jpg`],
  });
  const family = [
    glove('F-05-008', 'Small'),
    glove('F-05-009', 'Medium'),
    glove('F-70-008', 'Small', 'Tan'),
  ];

  it('detects the axes that tell products apart, without duplicate size axes', () => {
    expect(detectAxes(family)).toEqual(['Color', 'Glove Size']);
    expect(detectAxes(family.slice(0, 2))).toEqual(['Glove Size']);
  });

  it('builds one listing across parents with per-color pictures', () => {
    const { draft, problems } = mapVariation(family, {
      settings,
      familyName: 'Leather Operator Gloves',
    });
    expect(problems.filter((p) => p.severity === 'error')).toEqual([]);
    expect(draft.title).toBe('Steelman Leather Operator Gloves');
    expect(draft.variations!.axes).toEqual([
      { name: 'Color', values: ['Black', 'Tan'] },
      { name: 'Glove Size', values: ['Small', 'Medium'] },
    ]);
    expect(draft.variations!.items.map((i) => i.sku)).toEqual(['F-05-008', 'F-05-009', 'F-70-008']);
    expect(draft.variations!.pictures!.byValue.Tan).toEqual([
      'https://images.salsify.com/F-70-008.jpg',
    ]);
    expect(draft.itemSpecifics.Color).toBeUndefined();
    expect(draft.itemSpecifics.Size).toBeUndefined(); // differs between products
    expect(draft.itemSpecifics.Material).toEqual(['Wax']); // the same for all
    expect(draft.itemSpecifics.MPN).toBeUndefined();
  });

  it('flags a missing axis value until the board supplies one', () => {
    const noColor = { ...family[2]!, Color: null };
    const bad = mapVariation(
      [family[0]!, noColor],
      { settings },
      { axes: ['Color', 'Glove Size'] },
    );
    expect(bad.problems.some((p) => p.message === 'F-70-008: no Color value')).toBe(true);
    const fixed = mapVariation(
      [family[0]!, noColor],
      { settings },
      {
        axes: ['Color', 'Glove Size'],
        axisValues: { 'F-70-008': { Color: 'Tan' } },
      },
    );
    expect(fixed.problems.filter((p) => p.severity === 'error')).toEqual([]);
  });
});

describe('template', () => {
  const values = (m: Record<string, unknown>) => (name: string) => m[name];
  it('supports variables, raw, if/else and each', () => {
    expect(
      renderTemplate(
        '{{A}}|{{{A}}}|{{#if B}}y{{else}}n{{/if}}|{{#each C}}[{{this}}]{{/each}}',
        values({ A: '<i>', C: ['1', '2'] }),
      ),
    ).toBe('&lt;i&gt;|<i>|n|[1][2]');
  });
  it('lists the fields it uses and rejects bad nesting', () => {
    expect(templateFields('{{#each Feature Bullets}}{{this}}{{/each}} {{Item Name}}')).toEqual([
      'Feature Bullets',
      'Item Name',
    ]);
    expect(() => renderTemplate('{{/if}}', values({}))).toThrow(TemplateError);
    expect(() => renderTemplate('{{else}}', values({}))).toThrow(TemplateError);
  });
});

describe('settings', () => {
  it('normalizes stored values', () => {
    const s = normalizeOnboardingSettings({
      autoPublish: true,
      autoPublishPerRun: 9999,
      shippingPolicyByShipMethod: { ' UPS ': ' 1 ', bad: 3 },
    });
    expect(s.autoPublish).toBe(true);
    expect(s.autoPublishPerRun).toBe(200);
    expect(s.shippingPolicyByShipMethod).toEqual({ UPS: '1' });
    expect(s.brandNames.STEELMAN).toBe('Steelman');
  });
});

describe('description fields', () => {
  const assets = [
    { 'salsify:id': 'vid1', 'salsify:url': 'https://images.salsify.com/video/upload/s--x--/v.mp4' },
    {
      'salsify:id': 'chart1',
      'salsify:url': 'https://images.salsify.com/image/upload/s--AbC--/chart.jpg',
    },
  ];
  const product: Raw = {
    ...crayons,
    Brand: 'dewalt',
    Video: ['vid1', 'missing'],
    'Sizing Chart': 'chart1',
    'Related Items': ['R1', 'R2', 'R3'],
    'Needs Prop 65 Warning?': false,
    'Marketplace Image URLs': ['http://images.salsify.com/a.jpg'],
    'salsify:digital_assets': assets,
  };
  const related = new Map([
    ['R1', { title: 'Rack', url: 'https://www.ebay.com/itm/1' }],
    ['R3', { title: 'Straps', url: 'https://www.ebay.com/itm/3' }],
  ]);

  it('works out the values the Salsify formulas computed', () => {
    const v = descriptionValues(product, { settings, related }, { title: 'T', price: 12.5 });
    expect(v).toMatchObject({
      title: 'T',
      price: '$12.50',
      brandLogo: expect.stringContaining('DeWalt_fullcolor'),
      image1: 'https://images.salsify.com/a.jpg',
      image2: '',
      sizingChart:
        'https://images.salsify.com/image/upload/s--AbC--/c_pad%2Cw_2000%2Ch_2000/chart.jpg',
      prop65: false,
      videos: ['https://images.salsify.com/video/upload/s--x--/v.mp4'],
      relatedProducts: [
        { title: 'Rack', url: 'https://www.ebay.com/itm/1' },
        { title: 'Straps', url: 'https://www.ebay.com/itm/3' },
      ],
    });
  });

  it('shows a price range for variations', () => {
    const v = descriptionValues(
      product,
      { settings },
      {
        title: 'T',
        variations: {
          axes: [],
          items: [
            { sku: 'a', price: 9, quantity: 1, specifics: {} },
            { sku: 'b', price: 14.99, quantity: 1, specifics: {} },
          ],
        },
      },
    );
    expect(v.price).toBe('$9.00 - $14.99');
  });

  it('splits bullets and pads images like the formulas', () => {
    expect(splitBullet('A - b - c')).toEqual({ label: 'A', text: 'b - c' });
    expect(splitBullet('No label')).toEqual({ label: '', text: 'No label' });
    expect(padded2000('https://images.salsify.com/image/upload/x.jpg')).toBe(
      'https://images.salsify.com/image/upload/c_pad%2Cw_2000%2Ch_2000/x.jpg',
    );
  });

  it('renders videos, sizing chart and related products, and warns about a missing logo', () => {
    const { draft, problems } = mapSingle(
      { ...product, Brand: 'NO SUCH BRAND' },
      { settings, related },
    );
    expect(draft.descriptionHtml).toContain('<source src="https://images.salsify.com/video/');
    expect(draft.descriptionHtml).toContain('c_pad%2Cw_2000%2Ch_2000/chart.jpg');
    expect(draft.descriptionHtml).toContain(
      '<LI><a href="https://www.ebay.com/itm/1">Rack</a></LI><LI><a href="https://www.ebay.com/itm/3">Straps</a></LI>',
    );
    expect(draft.descriptionHtml).not.toContain('Prop65Warning');
    expect(draft.descriptionHtml).not.toContain('headlogo');
    expect(problems).toContainEqual(
      expect.objectContaining({ field: 'description', severity: 'warning' }),
    );
  });

  it("keeps a parent's assets when a child has its own", () => {
    const parent: Raw = { 'salsify:id': 'P', 'salsify:digital_assets': assets, Video: 'vid1' };
    const child: Raw = {
      'salsify:id': 'C',
      'salsify:parent_id': 'P',
      'salsify:digital_assets': [{ 'salsify:id': 'own', 'salsify:url': 'https://x/own.jpg' }],
    };
    const merged = withInheritance(child, (id) => (id === 'P' ? parent : undefined));
    const v = descriptionValues(merged, { settings }, { title: 'T', price: 1 });
    expect(v.videos).toEqual(['https://images.salsify.com/video/upload/s--x--/v.mp4']);
  });

  it('uses the ship-from site for the item location', () => {
    const { draft } = mapSingle(crayons, {
      settings,
      shipFrom: { postalCode: '89115', location: 'Las Vegas, NV' },
    });
    expect(draft.location).toEqual({
      postalCode: '89115',
      country: 'US',
      location: 'Las Vegas, NV',
    });
  });
});

describe('template additions', () => {
  it('limits loops and reads fields of the current item', () => {
    const out = renderTemplate(
      '{{#each xs limit=2}}[{{#if this.a}}{{this.a}}{{else}}-{{/if}}]{{/each}}',
      (n) => (n === 'xs' ? [{ a: 'x' }, { a: '' }, { a: 'z' }] : undefined),
    );
    expect(out).toBe('[x][-]');
    expect(templateFields('{{#each xs limit=2}}{{this.a}}{{/each}}')).toEqual(['xs']);
  });

  it('replaces the old placeholder template with the store template', () => {
    expect(
      normalizeOnboardingSettings({ descriptionTemplate: PLACEHOLDER_DESCRIPTION_TEMPLATE })
        .descriptionTemplate,
    ).toBe(DEFAULT_ONBOARDING_SETTINGS.descriptionTemplate);
    expect(normalizeOnboardingSettings({ descriptionTemplate: 'mine' }).descriptionTemplate).toBe(
      'mine',
    );
  });
});

describe('ship-from site', () => {
  const sites = {
    '0': { postalCode: '89113', location: 'Las Vegas, NV' },
    '1': { postalCode: '89113', location: 'Las Vegas, NV' },
    '3': { postalCode: '43125', location: 'Groveport, OH' },
  };
  it('adds up sites that share a ZIP code and the listing products', () => {
    // Las Vegas: 5 + 4 (site 0) + 3 (site 1) = 12 beats Groveport's 10.
    expect(
      pickShipFrom(
        [
          [
            { site: '0', available: 5 },
            { site: '1', available: 3 },
            { site: '3', available: 10 },
          ],
          [
            { site: '0', available: 4 },
            { site: '1', available: -2 },
            { site: '9', available: 99 },
          ],
        ],
        sites,
      ),
    ).toEqual({ sites: ['0', '1'], available: 12, postalCode: '89113', location: 'Las Vegas, NV' });
    expect(pickShipFrom([[{ site: '3', available: 13 }]], sites)?.postalCode).toBe('43125');
  });
  it('breaks ties toward the lowest site and returns null with no stock', () => {
    expect(
      pickShipFrom(
        [
          [
            { site: '3', available: 4 },
            { site: '1', available: 4 },
          ],
        ],
        sites,
      )?.postalCode,
    ).toBe('89113');
    expect(pickShipFrom([[{ site: '0', available: 0 }]], sites)).toBeNull();
    expect(pickShipFrom([], sites)).toBeNull();
  });
  it('defaults to the three warehouse sites', () => {
    expect(normalizeOnboardingSettings({}).shipFromSites).toEqual(sites);
    expect(normalizeOnboardingSettings({ shipFromSites: {} }).shipFromSites).toEqual({});
  });
});

describe('starting quantity from the inventory database', () => {
  const quantities = new Map([['00063-CASE-10', 7]]);
  it('uses free stock instead of Available Inventory', () => {
    const { draft, problems } = mapSingle(crayons, { settings, quantities });
    expect(draft.quantity).toBe(7);
    expect(problems.filter((p) => p.field === 'quantity')).toEqual([]);
  });
  it('blocks a product that is missing or has no free stock', () => {
    const missing = mapSingle(crayons, { settings, quantities: new Map() });
    expect(missing.problems).toContainEqual(
      expect.objectContaining({
        field: 'quantity',
        severity: 'error',
        message: expect.stringContaining('Not in the inventory database'),
      }),
    );
    const none = mapSingle(crayons, { settings, quantities: new Map([['00063-CASE-10', 0]]) });
    expect(none.problems).toContainEqual(
      expect.objectContaining({ message: 'No free stock in the inventory database' }),
    );
  });
  it('sets each variation from its own free stock', () => {
    const a = { ...crayons, 'Part Number': 'A', Color: 'Red' };
    const b = { ...crayons, 'Part Number': 'B', Color: 'Blue' };
    const { draft, problems } = mapVariation([a, b], {
      settings,
      quantities: new Map([
        ['A', 3],
        ['B', 0],
      ]),
    });
    expect(draft.variations!.items.map((i) => i.quantity)).toEqual([3, 0]);
    expect(problems.filter((p) => p.field === 'quantity')).toEqual([]);
    const gone = mapVariation([a, b], { settings, quantities: new Map([['A', 3]]) });
    expect(gone.problems).toContainEqual(
      expect.objectContaining({ message: 'Not in the inventory database (current_inventory): B' }),
    );
  });
});

describe('item specifics defaults per eBay category', () => {
  const aspects: CategoryAspect[] = [
    {
      name: 'Type',
      required: true,
      recommended: false,
      selectionOnly: false,
      multiValued: false,
      variationAllowed: false,
      values: ['Tire Marker'],
    },
  ];
  const withDefaults = {
    ...settings,
    itemSpecificsByCategory: { '179466': { Type: ['Tire Marker'], Material: ['Plastic'] } },
  };
  it('fills gaps from the category defaults; Salsify and the page still win', () => {
    const { draft, problems } = mapSingle(crayons, { settings: withDefaults, aspects });
    expect(draft.itemSpecifics.Type).toEqual(['Tire Marker']);
    expect(draft.itemSpecifics.Material).toEqual(['Wax']); // Salsify value kept
    expect(problems.filter((p) => p.field === 'itemSpecifics.Type')).toEqual([]);
    const own = mapSingle(
      crayons,
      { settings: withDefaults, aspects },
      { itemSpecifics: { Type: ['Crayon'] } },
    );
    expect(own.draft.itemSpecifics.Type).toEqual(['Crayon']);
  });
  it('only applies to its own category', () => {
    const other = { ...withDefaults, categoryByJspCategory: { 'Automotive Tools': '42230' } };
    const { problems } = mapSingle(crayons, { settings: other, aspects });
    expect(problems).toContainEqual(expect.objectContaining({ field: 'itemSpecifics.Type' }));
  });
  it('takes an item specific from the Salsify property chosen for it, before other sources', () => {
    const mapped = {
      ...withDefaults,
      salsifyPropertyBySpecific: { Type: 'Marker Type', Material: 'Base Material', Size: 'Nope' },
    };
    const raw = { ...crayons, 'Marker Type': 'Paint Marker', 'Base Material': 'Paraffin' };
    const aspectsWithMaterial = [...aspects, { ...aspects[0]!, name: 'Material', required: false }];
    const { draft } = mapSingle(raw, { settings: mapped, aspects: aspectsWithMaterial });
    expect(draft.itemSpecifics.Type).toEqual(['Paint Marker']); // over the category default
    expect(draft.itemSpecifics.Material).toEqual(['Paraffin']); // over the built-in Material
    expect(draft.itemSpecifics.Size).toBeUndefined(); // not in this category
    const empty = mapSingle(crayons, { settings: mapped, aspects: aspectsWithMaterial });
    expect(empty.draft.itemSpecifics.Type).toEqual(['Tire Marker']); // falls back when empty
    expect(
      normalizeOnboardingSettings({ salsifyPropertyBySpecific: { Type: ' Marker Type ', X: '' } })
        .salsifyPropertyBySpecific,
    ).toEqual({ Type: 'Marker Type' });
  });
  it('keeps only well-formed defaults', () => {
    expect(
      normalizeOnboardingSettings({
        itemSpecificsByCategory: { '1': { Type: ['A', ''] }, x: { Type: ['B'] }, '2': {} },
      }).itemSpecificsByCategory,
    ).toEqual({ '1': { Type: ['A'] } });
  });
});

describe('shipping policy per listing', () => {
  it("uses the listing's own shipping policy over the ship-method mapping", () => {
    expect(mapSingle(crayons, { settings }).draft.sellerProfiles.shippingProfileId).toBe('S-ups');
    const own = mapSingle(crayons, { settings }, { shippingPolicyId: '6200000001' });
    expect(own.draft.sellerProfiles.shippingProfileId).toBe('6200000001');
    expect(own.problems.filter((p) => p.field === 'shippingPolicy')).toEqual([]);
  });
  it('fixes a missing mapping for that listing', () => {
    const none = { ...settings, shippingPolicyByShipMethod: {}, defaultShippingPolicyId: '' };
    expect(mapSingle(crayons, { settings: none }).problems).toContainEqual(
      expect.objectContaining({ field: 'shippingPolicy' }),
    );
    const own = mapSingle(crayons, { settings: none }, { shippingPolicyId: '6200000001' });
    expect(own.problems.filter((p) => p.field === 'shippingPolicy')).toEqual([]);
  });
});

describe('item location fallback', () => {
  it('uses the first warehouse site when Settings has no ZIP code', () => {
    const { draft, problems } = mapSingle(crayons, {
      settings: { ...settings, postalCode: '', location: '' },
    });
    expect(draft.location).toMatchObject({ postalCode: '89113', location: 'Las Vegas, NV' });
    expect(problems.filter((p) => p.field === 'location')).toEqual([]);
  });
  it('uses the warehouse with the most stock when there is one, with or without a Settings ZIP', () => {
    for (const postalCode of ['', '53186']) {
      const { draft } = mapSingle(crayons, {
        settings: { ...settings, postalCode },
        shipFrom: { postalCode: '43125', location: 'Groveport, OH' },
      });
      expect(draft.location).toMatchObject({ postalCode: '43125', location: 'Groveport, OH' });
    }
  });
});
