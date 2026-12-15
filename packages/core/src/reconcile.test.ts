import { describe, expect, it } from 'vitest';
import { reconcile } from './reconcile';
import type { LiveListing, ProductSnapshot } from './types';

const product = (o: Partial<ProductSnapshot> & { salsifyId: string }): ProductSnapshot => ({
  partNumber: o.salsifyId,
  ebayId: null,
  ebayStatus: null,
  ebayItemTitle: null,
  ebayCategoryNumber: null,
  inventoryStatuses: ['Active'],
  jspCategories: [],
  updatedAt: null,
  ...o,
});

const listing = (o: Partial<LiveListing> & { itemId: string }): LiveListing => ({
  sku: null,
  variationSkus: [],
  title: 'Title',
  price: 9.99,
  currency: 'USD',
  quantityAvailable: 5,
  categoryId: null,
  ...o,
});

const types = (r: ReturnType<typeof reconcile>) =>
  r.issues.map((i) => `${i.type}:${i.salsifyId ?? i.ebayItemId}`).sort();

describe('reconcile', () => {
  it('reports nothing when Salsify and eBay agree', () => {
    const r = reconcile(
      [
        product({
          salsifyId: '00028-S',
          ebayId: '1',
          ebayStatus: 'Active',
          ebayItemTitle: 'Title',
        }),
      ],
      [listing({ itemId: '1', sku: '00028-S' })],
    );
    expect(r.issues).toEqual([]);
    expect(r.summary.matchedByEbayId).toBe(1);
  });

  it('flags Salsify-Active products that are not live (the 3,833 vs 2,301 gap)', () => {
    const r = reconcile(
      [
        product({ salsifyId: 'A', ebayId: '111', ebayStatus: 'Active' }),
        product({ salsifyId: 'B', ebayStatus: 'Active' }),
      ],
      [],
    );
    expect(types(r)).toEqual(['SALSIFY_ACTIVE_NOT_LIVE:A', 'SALSIFY_ACTIVE_NOT_LIVE:B']);
    expect(r.issues[0]!.suggestedFix).toEqual({ property: 'eBay Status', value: 'Inactive' });
  });

  it('skips Active-not-live products whose Inventory Status includes Discontinued', () => {
    const r = reconcile(
      [
        product({
          salsifyId: 'A',
          ebayId: '1',
          ebayStatus: 'Active',
          inventoryStatuses: ['Discontinued'],
        }),
        product({
          salsifyId: 'B',
          ebayId: '2',
          ebayStatus: 'Active',
          inventoryStatuses: ['Case Pack Program', 'Discontinued'],
        }),
        product({
          salsifyId: 'C',
          ebayId: '3',
          ebayStatus: 'Active',
          inventoryStatuses: ['Limited'],
        }),
      ],
      [],
    );
    expect(types(r)).toEqual(['SALSIFY_ACTIVE_NOT_LIVE:C']);
  });

  it('flags live listings that Salsify does not mark Active, and unmatched listings', () => {
    const r = reconcile(
      [product({ salsifyId: 'A', ebayId: '1', ebayStatus: 'Ended' })],
      [listing({ itemId: '1' }), listing({ itemId: '2', sku: 'UNKNOWN' })],
    );
    expect(types(r)).toEqual(['LIVE_NOT_ACTIVE_IN_SALSIFY:A', 'LIVE_UNMATCHED:2']);
  });

  it('matches by SKU and suggests the missing or wrong eBay ID', () => {
    const r = reconcile(
      [
        product({ salsifyId: 'A', ebayStatus: 'Active' }),
        product({ salsifyId: 'B', ebayId: '999', ebayStatus: 'Active' }),
      ],
      [listing({ itemId: '10', sku: 'a' }), listing({ itemId: '20', sku: 'B' })],
    );
    expect(types(r)).toEqual(['EBAY_ID_MISMATCH:B', 'MISSING_EBAY_ID:A']);
    expect(r.issues.find((i) => i.salsifyId === 'A')!.suggestedFix).toEqual({
      property: 'eBay ID',
      value: '10',
    });
    expect(r.summary.matchedBySku).toBe(2);
  });

  it('treats variation children sharing an item ID as matched (warning only)', () => {
    const r = reconcile(
      [
        product({ salsifyId: 'GLOVE-M', ebayId: '5', ebayStatus: 'Active' }),
        product({ salsifyId: 'GLOVE-L', ebayId: '5', ebayStatus: 'Active' }),
      ],
      [listing({ itemId: '5', variationSkus: ['GLOVE-M', 'GLOVE-L'] })],
    );
    expect(r.issues.every((i) => i.severity === 'warning')).toBe(true);
    expect(types(r)).toEqual(['DUPLICATE_EBAY_ID:GLOVE-L', 'DUPLICATE_EBAY_ID:GLOVE-M']);
  });

  it('matches variation listings by child SKU', () => {
    const r = reconcile(
      [product({ salsifyId: 'GLOVE-M', ebayStatus: 'Active' })],
      [listing({ itemId: '5', variationSkus: ['GLOVE-S', 'GLOVE-M'] })],
    );
    expect(types(r)).toEqual(['MISSING_EBAY_ID:GLOVE-M']);
  });

  it('warns on discontinued-but-live and title drift (ignoring case/whitespace)', () => {
    const r = reconcile(
      [
        product({
          salsifyId: 'A',
          ebayId: '1',
          ebayStatus: 'Active',
          inventoryStatuses: ['Case Pack Program', 'Discontinued'],
          ebayItemTitle: 'Old  title',
        }),
        product({ salsifyId: 'B', ebayId: '2', ebayStatus: 'active', ebayItemTitle: 'SAME title' }),
      ],
      [
        listing({ itemId: '1', title: 'New title' }),
        listing({ itemId: '2', title: 'same  Title' }),
      ],
    );
    expect(types(r)).toEqual(['DISCONTINUED_BUT_LIVE:A', 'TITLE_DRIFT:A']);
  });
});
