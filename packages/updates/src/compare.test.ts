import { describe, expect, it } from 'vitest';
import type { ListingContent } from '@emp/ebay';
import { DEFAULT_ONBOARDING_SETTINGS } from '@emp/onboarding';
import {
  compareSingle,
  compareVariationPrices,
  DEFAULT_MAPPING,
  DEFAULT_UPDATE_SETTINGS,
  hashOf,
  htmlText,
  normalizeUpdateSettings,
  packageLabel,
  salsifyImages,
  salsifyPackage,
  salsifyPrice,
  samePackage,
} from './compare';

const PICS = ['https://images.salsify.com/a.jpg', 'https://images.salsify.com/b.jpg'];
const raw = (over: Record<string, unknown> = {}) => ({
  'salsify:id': '00028-S',
  'Part Number': '00028-S',
  Brand: 'STEELMAN',
  UPC: '099198000282',
  'Item Name': { 'en-US': 'Tire Inner Liner Scraper' },
  'Product Description': { 'en-US': 'Scrapes tires.' },
  'eBay Item Title': 'Steelman Tire Inner Liner Scraper 00028-S',
  'eBay Price': '9.99',
  'eBay: Price Ready': 'Yes',
  'eBay Category Number': '63699',
  'Country of Origin': 'China',
  'Shipping Weight (Pounds)': '0.30',
  'Shipping Length (Inches)': '9.00',
  'Shipping Width (Inches)': '7.00',
  'Shipping Height (Inches)': '1.60',
  'Marketplace Image URLs': PICS,
  ...over,
});
const ctx = (imageBaseline: string | null = null, settings = DEFAULT_UPDATE_SETTINGS) => ({
  settings,
  map: { settings: DEFAULT_ONBOARDING_SETTINGS },
  imageBaseline,
});
const inStep = (): ListingContent => {
  const first = compareSingle(
    {
      itemId: '111',
      sku: '00028-S',
      title: '',
      descriptionHtml: '',
      price: null,
      currency: 'USD',
      pictureUrls: [],
      package: null,
      specifics: {},
      variations: [],
    },
    raw(),
    ctx(),
  );
  const desc = first.diffs.find((d) => d.field === 'description')!.proposed as { html: string };
  return {
    itemId: '111',
    sku: '00028-S',
    title: 'Steelman Tire Inner Liner Scraper 00028-S',
    descriptionHtml: desc.html,
    price: 9.99,
    currency: 'USD',
    pictureUrls: ['https://i.ebayimg.com/1.jpg', 'https://i.ebayimg.com/2.jpg'],
    package: { lbs: 0, oz: 5, length: 9, width: 7, depth: 2 },
    specifics: { 'Country/Region of Manufacture': ['China'] },
    variations: [],
  };
};

describe('helpers', () => {
  it('reads words from a description', () => {
    expect(htmlText('<style>p{}</style><p>A &amp; B&nbsp;<b>c</b>&#39;s &#x41;</p>')).toBe(
      "A & B c's A",
    );
  });
  it('only uses a price that is ready', () => {
    expect(salsifyPrice(raw())).toBe(9.99);
    expect(salsifyPrice(raw({ 'eBay: Price Ready': 'No' }))).toBeNull();
    expect(salsifyPrice(raw({ 'eBay Price': '' }))).toBeNull();
  });
  it('rounds the package up to ounces and whole inches', () => {
    expect(salsifyPackage(raw(), DEFAULT_MAPPING)).toEqual({
      lbs: 0,
      oz: 5,
      length: 9,
      width: 7,
      depth: 2,
    });
    expect(
      salsifyPackage(raw({ 'Shipping Weight (Pounds)': '2.0' }), DEFAULT_MAPPING),
    ).toMatchObject({
      lbs: 2,
      oz: 0,
    });
    expect(
      salsifyPackage(raw(), { ...DEFAULT_MAPPING, weight: 'Calculated Shipping Weight (Pounds)' }),
    ).toBeNull();
    expect(packageLabel({ lbs: 1, oz: 2, length: 9, width: 7, depth: 2 })).toBe(
      '9 × 7 × 2 in, 1 lb 2 oz',
    );
  });
  it('fills in settings, and reads the old package choice', () => {
    const n = normalizeUpdateSettings({
      fields: { price: false },
      mapping: { title: '  ', priceReady: '', weightUnit: 'stone' },
    });
    expect(n.fields).toEqual({ ...DEFAULT_UPDATE_SETTINGS.fields, price: false });
    expect(n.mapping).toEqual({ ...DEFAULT_MAPPING, priceReady: '' });
    expect(normalizeUpdateSettings({ packageSource: 'Calculated Shipping' }).mapping).toMatchObject(
      {
        weight: 'Calculated Shipping Weight (Pounds)',
        height: 'Calculated Shipping Height (Inches)',
      },
    );
  });
  it('converts metric packages', () => {
    const m = {
      ...DEFAULT_MAPPING,
      weight: 'Kg',
      weightUnit: 'kg' as const,
      length: 'L',
      width: 'W',
      height: 'H',
      sizeUnit: 'cm' as const,
    };
    expect(salsifyPackage(raw({ Kg: '1', L: '30', W: '20', H: '2.54' }), m)).toEqual({
      lbs: 2,
      oz: 4,
      length: 12,
      width: 8,
      depth: 1,
    });
  });
  it('reads a price without a ready check, and photos from another property', () => {
    const m = { ...DEFAULT_MAPPING, price: 'MSRP', priceReady: '', images: 'Pics' };
    expect(salsifyPrice(raw({ MSRP: '$1,299.50', 'eBay: Price Ready': 'No' }), m)).toBe(1299.5);
    expect(
      salsifyImages(raw({ Pics: ['http://x.com/1.jpg', 'not a url', 'https://x.com/1.jpg'] }), m),
    ).toEqual(['https://x.com/1.jpg']);
  });
});

describe('compareSingle', () => {
  it('finds nothing when eBay matches Salsify, and reports the photos as in step', () => {
    const r = compareSingle(inStep(), raw(), ctx());
    expect(r.diffs).toEqual([]);
    expect(r.imagesInStep).toBe(hashOf(PICS));
  });

  it('finds each field that differs', () => {
    const live = {
      ...inStep(),
      title: 'Old title',
      descriptionHtml: '<p>Old words</p>',
      price: 12.5,
      package: null,
      specifics: { 'Country of Origin': ['Taiwan'] },
    };
    const r = compareSingle(live, raw(), ctx(hashOf(['https://images.salsify.com/old.jpg'])));
    expect(r.diffs.map((d) => d.field)).toEqual([
      'title',
      'description',
      'price',
      'package',
      'country',
      'images',
    ]);
    expect(r.diffs.find((d) => d.field === 'price')!.proposed).toEqual({
      prices: { '00028-S': 9.99 },
      variation: false,
    });
    // Keeps the specific the listing already uses.
    expect(r.diffs.find((d) => d.field === 'country')!.proposed).toEqual({
      name: 'Country of Origin',
      value: 'China',
    });
    expect(r.diffs.find((d) => d.field === 'images')!.proposed).toEqual({ urls: PICS });
  });

  it('uses the mapped title and country properties', () => {
    const settings = normalizeUpdateSettings({
      mapping: { title: 'Short Title', country: 'Made In', countrySpecific: 'Country of Origin' },
    });
    const live = { ...inStep(), specifics: {} };
    const r = compareSingle(live, raw({ 'Short Title': 'Scraper', 'Made In': 'Taiwan' }), {
      ...ctx(),
      settings,
    });
    expect(r.diffs.find((d) => d.field === 'title')!.proposed).toBe('Scraper');
    expect(r.diffs.find((d) => d.field === 'country')!.proposed).toEqual({
      name: 'Country of Origin',
      value: 'Taiwan',
    });
  });

  it('leaves alone what Salsify lacks, prices not ready, and fields turned off', () => {
    const live = { ...inStep(), price: 12.5, title: 'Old' };
    const off = normalizeUpdateSettings({ fields: { title: false } });
    const r = compareSingle(
      live,
      raw({ 'eBay: Price Ready': 'No', 'Shipping Height (Inches)': '', 'Country of Origin': '' }),
      ctx(null, off),
    );
    expect(r.diffs).toEqual([]);
  });

  it('compares photos by count until a baseline is known', () => {
    const live = { ...inStep(), pictureUrls: ['https://i.ebayimg.com/1.jpg'] };
    const r = compareSingle(live, raw(), ctx());
    expect(r.diffs.map((d) => d.field)).toEqual(['images']);
    expect(r.diffs[0]!.current).toEqual({ count: 1 });
  });
});

describe('packages', () => {
  it('match whatever order eBay keeps the sides in', () => {
    const p = { lbs: 1, oz: 6, length: 10, width: 12, depth: 6 };
    expect(samePackage({ lbs: 1, oz: 6, length: 12, width: 10, depth: 6 }, p)).toBe(true);
    expect(samePackage({ lbs: 1, oz: 6, length: 6, width: 10, depth: 12 }, p)).toBe(true);
    expect(samePackage({ lbs: 1, oz: 7, length: 12, width: 10, depth: 6 }, p)).toBe(false);
    expect(samePackage({ lbs: 1, oz: 6, length: 12, width: 10, depth: 7 }, p)).toBe(false);
    // 22 x 10 x 25 from Salsify, stored by eBay as 25 x 10 x 22: no change.
    const live = { ...inStep(), package: { lbs: 0, oz: 5, length: 2, width: 7, depth: 9 } };
    expect(compareSingle(live, raw(), ctx()).diffs).toEqual([]);
  });
});

describe('compareVariationPrices', () => {
  it('proposes only the variations whose ready price differs', () => {
    const live = {
      ...inStep(),
      sku: null,
      variations: [
        { sku: 'G-M', price: 19.99 },
        { sku: 'G-L', price: 19.99 },
        { sku: 'G-XL', price: 19.99 },
      ],
    };
    const raws: Record<string, Record<string, unknown>> = {
      'G-M': raw({ 'eBay Price': '19.99' }),
      'G-L': raw({ 'eBay Price': '21.99' }),
      'G-XL': raw({ 'eBay Price': '24.99', 'eBay: Price Ready': 'No' }),
    };
    const diffs = compareVariationPrices(live, (s) => raws[s], DEFAULT_UPDATE_SETTINGS);
    expect(diffs).toEqual([
      {
        field: 'price',
        current: { prices: { 'G-L': 19.99 }, variation: true },
        proposed: { prices: { 'G-L': 21.99 }, variation: true },
      },
    ]);
  });
});
