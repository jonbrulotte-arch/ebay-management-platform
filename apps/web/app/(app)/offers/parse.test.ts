import { describe, expect, it } from 'vitest';
import { hourLabel, parseDiscount, parseListingIds, parseOfferSettingsForm } from './parse';

const form = (v: Record<string, string>) => {
  const f = new FormData();
  for (const [k, x] of Object.entries(v)) f.set(k, x);
  return f;
};

describe('Send Offers forms', () => {
  it('reads the discount within eBay limits', () => {
    expect(parseDiscount('12.5%')).toEqual({ value: 12.5 });
    expect(parseDiscount('4')).toHaveProperty('error');
    expect(parseDiscount('abc')).toHaveProperty('error');
  });

  it('reads the settings form', () => {
    const r = parseOfferSettingsForm(
      form({
        discountPercent: '15',
        message: ' Thanks for watching! ',
        autoSend: 'on',
        autoHour: '9',
        maxPerRun: '25',
        cooldownDays: '14',
        minPrice: '$19.99',
        excludedListingIds: '123456789012\n223456789012, 123456789012',
      }),
    );
    expect(r).toEqual({
      settings: {
        discountPercent: 15,
        message: 'Thanks for watching!',
        autoSend: true,
        autoHour: 9,
        maxPerRun: 25,
        cooldownDays: 14,
        minPrice: 19.99,
        excludedListingIds: ['123456789012', '223456789012'],
      },
    });
    const base = {
      discountPercent: '10',
      message: 'Hi',
      autoHour: '9',
      maxPerRun: '5',
      cooldownDays: '7',
    };
    expect(parseOfferSettingsForm(form({ ...base, message: '<p>Hi</p>' }))).toEqual({
      error: 'eBay does not allow HTML in offer messages.',
    });
    expect(parseOfferSettingsForm(form({ ...base, autoHour: '24' }))).toHaveProperty('error');
    expect(parseOfferSettingsForm(form({ ...base, excludedListingIds: 'abc' }))).toHaveProperty(
      'error',
    );
    expect(parseListingIds('')).toEqual([]);
  });

  it('labels hours', () => {
    expect([0, 9, 12, 15].map(hourLabel)).toEqual(['12:00 AM', '9:00 AM', '12:00 PM', '3:00 PM']);
  });
});
