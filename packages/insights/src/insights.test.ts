import { describe, expect, it } from 'vitest';
import type { CategoryAspect, ServiceMetric, StandardsProfile } from '@emp/ebay';
import { checkListing } from './listingChecks';
import { mainProfile, standingAlerts } from './standing';

const aspect = (name: string, required: boolean, recommended = false): CategoryAspect => ({
  name,
  required,
  recommended,
  selectionOnly: false,
  multiValued: false,
  variationAllowed: false,
  values: [],
});

describe('checkListing', () => {
  const aspects = [aspect('Brand', true), aspect('Type', true), aspect('Material', false, true)];

  it('flags missing specifics, photos, SKU and product IDs', () => {
    const f = checkListing(
      { sku: null, variationSkus: [] },
      { specifics: { brand: ['Steelman'], Type: [' '] }, pictureCount: 1, upc: null, ean: null },
      aspects,
    );
    expect(f.map((x) => [x.check, x.detail])).toEqual([
      ['no-sku', expect.any(String)],
      ['required-specifics', 'Type'],
      ['recommended-specifics', 'Material'],
      ['few-photos', '1 photo.'],
      ['no-product-id', expect.any(String)],
    ]);
  });

  it('passes a complete listing, and only checks SKU before details are read', () => {
    expect(
      checkListing(
        { sku: 'A', variationSkus: [] },
        {
          specifics: { Brand: ['x'], Type: ['y'], Material: ['z'] },
          pictureCount: 5,
          upc: '012345678905',
          ean: null,
        },
        aspects,
      ),
    ).toEqual([]);
    expect(checkListing({ sku: null, variationSkus: ['V-1'] }, null, aspects)).toEqual([]);
    expect(
      checkListing(
        { sku: 'A', variationSkus: [] },
        { specifics: {}, pictureCount: 0, upc: '1', ean: null },
        null,
      ).map((f) => f.check),
    ).toEqual(['no-photos']);
  });
});

const profile = (cycle: string, level: string, program = 'PROGRAM_US'): StandardsProfile => ({
  program,
  cycle,
  evaluationDate: '2027-01-20T00:00:00.000Z',
  evaluationMonth: null,
  standardsLevel: level,
  defaultProgram: program === 'PROGRAM_US',
  metrics: [],
});

describe('standingAlerts', () => {
  it('picks the US program for a cycle', () => {
    const p = [
      profile('CURRENT', 'ABOVE_STANDARD', 'PROGRAM_GLOBAL'),
      profile('CURRENT', 'TOP_RATED'),
    ];
    expect(mainProfile(p, 'CURRENT')?.standardsLevel).toBe('TOP_RATED');
    expect(mainProfile(p, 'PROJECTED')).toBeNull();
  });

  it('is quiet for a Top Rated account', () => {
    expect(
      standingAlerts([profile('CURRENT', 'TOP_RATED'), profile('PROJECTED', 'TOP_RATED')], [], []),
    ).toEqual([]);
  });

  it('raises below standard, a drop from Top Rated, a projected fall and high rates', () => {
    expect(standingAlerts([profile('CURRENT', 'BELOW_STANDARD')], [], [])[0]).toMatchObject({
      key: 'standing:level',
      severity: 'critical',
    });
    const inad: ServiceMetric = {
      type: 'ITEM_NOT_AS_DESCRIBED',
      evaluationType: 'CURRENT',
      evaluationDate: null,
      startDate: null,
      endDate: null,
      rows: [
        {
          dimensionKey: 'LISTING_CATEGORY',
          dimension: 'Hand Tools',
          rate: 1.2,
          peerAverage: 0.4,
          rating: 'VERY_HIGH',
          count: 3,
          transactions: 250,
        },
        {
          dimensionKey: 'LISTING_CATEGORY',
          dimension: 'Gloves',
          rate: 0.1,
          peerAverage: 0.4,
          rating: 'LOW',
          count: 1,
          transactions: 900,
        },
      ],
    };
    const a = standingAlerts(
      [profile('CURRENT', 'ABOVE_STANDARD'), profile('PROJECTED', 'BELOW_STANDARD')],
      [inad, null],
      ['TOP_RATED', 'ABOVE_STANDARD'],
    );
    expect(a.map((x) => [x.key, x.severity])).toEqual([
      ['standing:level', 'warning'],
      ['standing:projected', 'critical'],
      ['standing:inad', 'warning'],
    ]);
    expect(a[2]!.detail).toBe('Hand Tools: 1.2% (peers 0.4%, very high)');
  });
});
