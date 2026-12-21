import { describe, expect, it } from 'vitest';
import { classify } from './discontinued';

describe('classify', () => {
  it('is ready only when every product is discontinued and out of stock', () => {
    expect(classify({ variationSkus: [] }, ['A'], 0)).toEqual({ status: 'ready', note: null });
    expect(classify({ variationSkus: [] }, ['A'], 3).status).toBe('in-stock');
    expect(classify({ variationSkus: [] }, ['A'], null).status).toBe('cannot-end');
    expect(classify({ variationSkus: [] }, [], 0).status).toBe('cannot-end');
    expect(classify({ variationSkus: ['a', 'B'] }, ['A', 'b'], 0).status).toBe('ready');
    expect(classify({ variationSkus: ['A', 'B', 'C'] }, ['A'], 0)).toEqual({
      status: 'cannot-end',
      note: 'Only 1 of 3 variations are discontinued: end those variations in Seller Hub.',
    });
  });
});
