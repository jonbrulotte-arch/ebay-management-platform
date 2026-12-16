import { describe, expect, it } from 'vitest';
import { applyOverrideEdit, canonicalJson } from './pipeline';

describe('applyOverrideEdit', () => {
  const current = {
    title: 'Old',
    categoryId: '179466',
    itemSpecifics: { Type: ['Crayon'], Color: ['Red'] },
    axes: ['Size'],
  };

  it('changes only what the edit names, and keeps the rest', () => {
    const o = applyOverrideEdit(current, {
      itemSpecifics: { Color: ['Blue', ' '], Brand: ['JSP'] },
    });
    expect(o).toEqual({
      title: 'Old',
      categoryId: '179466',
      itemSpecifics: { Type: ['Crayon'], Color: ['Blue'], Brand: ['JSP'] },
      axes: ['Size'],
    });
    expect(current.itemSpecifics.Color).toEqual(['Red']);
  });

  it('sets and clears the shipping policy', () => {
    const set = applyOverrideEdit(current, { shippingPolicyId: ' 6200000001 ' });
    expect(set.shippingPolicyId).toBe('6200000001');
    expect(applyOverrideEdit(set, { shippingPolicyId: null }).shippingPolicyId).toBeUndefined();
  });

  it('removes overrides that are emptied', () => {
    const o = applyOverrideEdit(current, {
      title: ' ',
      categoryId: null,
      itemSpecifics: { Type: null, Color: [] },
    });
    expect(o).toEqual({ axes: ['Size'] });
  });
});

describe('canonicalJson', () => {
  it('ignores key order and undefined values, as jsonb does', () => {
    expect(canonicalJson({ b: 1, a: { d: [2, { y: 1, x: undefined }], c: 3 } })).toBe(
      canonicalJson({ a: { c: 3, d: [2, { y: 1 }] }, b: 1 }),
    );
    expect(canonicalJson({ a: [1, 2] })).not.toBe(canonicalJson({ a: [2, 1] }));
  });
});
