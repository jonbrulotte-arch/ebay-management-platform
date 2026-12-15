import { describe, expect, it } from 'vitest';
import { categoryBreakdown, fieldCoverage } from './discovery';
import type { ProductSnapshot } from './types';

const p = (id: string, cats: string[]): ProductSnapshot => ({
  salsifyId: id,
  partNumber: id,
  ebayId: null,
  ebayStatus: null,
  ebayItemTitle: null,
  ebayCategoryNumber: null,
  inventoryStatus: null,
  jspCategories: cats,
  updatedAt: null,
});

describe('categoryBreakdown', () => {
  const products = [
    p('1', ['Automotive Tools|Tire Shop|Tire Repair', 'Automotive Tools|Wheel and Tire Service']),
    p('2', ['Automotive Tools|Oil and Lube|Oil Filter Wrenches']),
    p('3', ['Power Tool Accessories|Reciprocating Saw Accessories']),
    p('4', []),
  ];

  it('counts each product once per distinct path at the requested depth', () => {
    expect(categoryBreakdown(products, 1)).toEqual([
      { path: 'Automotive Tools', products: 2 },
      { path: '(none)', products: 1 },
      { path: 'Power Tool Accessories', products: 1 },
    ]);
    expect(categoryBreakdown(products, 2).map((c) => c.path)).toEqual([
      '(none)',
      'Automotive Tools|Oil and Lube',
      'Automotive Tools|Tire Shop',
      'Automotive Tools|Wheel and Tire Service',
      'Power Tool Accessories|Reciprocating Saw Accessories',
    ]);
  });
});

describe('fieldCoverage', () => {
  it('treats empty strings, arrays and empty localized objects as missing', () => {
    const rows = [
      { 'Item Name': { 'en-US': 'Scraper' }, Images: ['a'], UPC: '1' },
      { 'Item Name': { 'en-US': '' }, Images: [], UPC: '' },
    ];
    expect(fieldCoverage(rows, ['Item Name', 'Images', 'UPC', 'Missing'])).toEqual([
      { field: 'Item Name', present: 1, total: 2, pct: 50 },
      { field: 'Images', present: 1, total: 2, pct: 50 },
      { field: 'UPC', present: 1, total: 2, pct: 50 },
      { field: 'Missing', present: 0, total: 2, pct: 0 },
    ]);
  });
});
