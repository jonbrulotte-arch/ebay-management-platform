import { describe, expect, it } from 'vitest';
import { applyOverrideEdit } from './pipeline';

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

  it('removes overrides that are emptied', () => {
    const o = applyOverrideEdit(current, {
      title: ' ',
      categoryId: null,
      itemSpecifics: { Type: null, Color: [] },
    });
    expect(o).toEqual({ axes: ['Size'] });
  });
});
