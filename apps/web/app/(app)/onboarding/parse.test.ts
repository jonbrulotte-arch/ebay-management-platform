import { describe, expect, it } from 'vitest';
import {
  formatAxisValues,
  formatSpecifics,
  parseAxisValues,
  parseBulkChanges,
  parseSpecifics,
} from './parse';
import { formatSites, NONE, parseSettingsForm, parseSites } from './settings/parse';

describe('board field parsers', () => {
  it('parses item specifics, including removals', () => {
    const s = parseSpecifics('Type: Crayon\nFeatures: Waterproof; Lead-free\nColor:\nnot a pair');
    expect(s).toEqual({ Type: ['Crayon'], Features: ['Waterproof', 'Lead-free'], Color: [] });
    expect(parseSpecifics(formatSpecifics({ Type: ['Crayon'] }))).toEqual({ Type: ['Crayon'] });
  });

  it('parses per-SKU variation values', () => {
    const v = parseAxisValues('FROGSA-70-008: Color=Tan, Glove Size=Small\nX: nothing');
    expect(v).toEqual({ 'FROGSA-70-008': { Color: 'Tan', 'Glove Size': 'Small' } });
    expect(parseAxisValues(formatAxisValues(v))).toEqual(v);
  });
});

describe('onboarding settings form', () => {
  const form = (entries: [string, string][]) => {
    const f = new FormData();
    for (const [k, v] of entries) f.append(k, v);
    return f;
  };
  const base: [string, string][] = [
    ['autoPublishPerRun', '25'],
    ['postalCode', '53186'],
    ['returnPolicyId', '111'],
    ['paymentPolicyId', NONE],
  ];

  it('reads policies, ship-method and category maps', () => {
    const r = parseSettingsForm(
      form([
        ...base,
        ['autoPublish', 'on'],
        ['ship:UPS Ground', '222'],
        ['ship:Freight', NONE],
        ['cat:Hand Tools|Pliers', '42'],
        ['cat:Unmapped', ''],
        ['moreCategories', 'Automotive Tools|Tire Shop = 179466'],
        ['brandNames', 'STEELMAN = Steelman'],
      ]),
    );
    expect(r).toMatchObject({
      settings: {
        autoPublish: true,
        returnPolicyId: '111',
        paymentPolicyId: '',
        shippingPolicyByShipMethod: { 'UPS Ground': '222' },
        categoryByJspCategory: {
          'Hand Tools|Pliers': '42',
          'Automotive Tools|Tire Shop': '179466',
        },
        brandNames: { STEELMAN: 'Steelman' },
      },
    });
  });

  it('rejects bad values with a message', () => {
    expect(parseSettingsForm(form([...base, ['cat:X', 'abc']]))).toEqual({
      error: 'eBay category for X must be a number.',
    });
    expect(
      parseSettingsForm(
        form([
          ['autoPublishPerRun', '25'],
          ['postalCode', 'abc'],
        ]),
      ),
    ).toHaveProperty('error');
    expect(parseSettingsForm(form([['autoPublishPerRun', '0']]))).toHaveProperty('error');
  });
});

describe('warehouse sites', () => {
  it('parses site = ZIP, city, state and round-trips', () => {
    const sites = parseSites('0 = 53186, Waukesha, WI\n3 = 89115');
    expect(sites).toEqual({
      '0': { postalCode: '53186', location: 'Waukesha, WI' },
      '3': { postalCode: '89115', location: '' },
    });
    expect(parseSites(formatSites(sites as never))).toEqual(sites);
  });
  it('rejects a bad site number or ZIP code', () => {
    expect(parseSites('east = 53186')).toHaveProperty('error');
    expect(parseSites('0 = Waukesha, WI')).toHaveProperty('error');
  });
});

describe('bulk editor changes', () => {
  it('turns cells into override edits; empty cells remove the override', () => {
    const m = parseBulkChanges(
      JSON.stringify({
        '7': {
          title: ' New title ',
          'spec:Type': 'Crayon',
          'spec:Features': 'A; B ;',
          categoryId: '',
        },
        '9': { 'spec:Color': '  ' },
        x: { title: 'ignored' },
      }),
    );
    expect(m.get(7)).toEqual({
      title: 'New title',
      categoryId: null,
      itemSpecifics: { Type: ['Crayon'], Features: ['A', 'B'] },
    });
    expect(m.get(9)).toEqual({ itemSpecifics: { Color: null } });
    expect(m.size).toBe(2);
  });

  it('rejects a category that is not a number, and unreadable input', () => {
    expect(() => parseBulkChanges('{"1":{"categoryId":"gloves"}}')).toThrow(/category number/);
    expect(() => parseBulkChanges('not json')).toThrow(/could not be read/);
    expect(() => parseBulkChanges('{"1":{"shippingPolicyId":"UPS"}}')).toThrow(/shipping policy/);
    expect(parseBulkChanges('{"1":{"shippingPolicyId":"6200000001"}}').get(1)).toEqual({
      shippingPolicyId: '6200000001',
    });
  });
});
