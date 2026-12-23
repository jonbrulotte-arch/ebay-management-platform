import { describe, expect, it } from 'vitest';
import { blockedReason, scheduleClock } from './offers';
import { DEFAULT_OFFER_SETTINGS, normalizeOfferSettings, offerMessageProblem } from './settings';

describe('offer settings', () => {
  it('keeps values within eBay limits', () => {
    const s = normalizeOfferSettings({
      discountPercent: 2,
      autoHour: 30,
      maxPerRun: 0,
      cooldownDays: -1,
      minPrice: '12.345',
      excludedListingIds: ['123', ' 456 ', 'abc', '123'],
      autoSend: 'yes',
    });
    expect(s).toMatchObject({
      discountPercent: 5,
      autoHour: 23,
      maxPerRun: 1,
      cooldownDays: 0,
      minPrice: 12.35,
      excludedListingIds: ['123', '456'],
      autoSend: false,
    });
    expect(normalizeOfferSettings(null)).toEqual(DEFAULT_OFFER_SETTINGS);
  });

  it('checks the message the way eBay does', () => {
    expect(offerMessageProblem('Thanks!')).toBeNull();
    expect(offerMessageProblem('  ')).toMatch(/Write/);
    expect(offerMessageProblem('<b>Sale</b>')).toMatch(/HTML/);
    expect(offerMessageProblem('Hi<br/>there')).toMatch(/HTML/);
    expect(offerMessageProblem('x'.repeat(2001))).toMatch(/2000/);
    expect(offerMessageProblem('Save 10% < list price')).toBeNull();
  });
});

describe('which listings are held back', () => {
  const now = new Date('2026-12-21T15:00:00Z');
  const s = { ...DEFAULT_OFFER_SETTINGS, cooldownDays: 7, minPrice: 20, excludedListingIds: ['9'] };
  it('holds back excluded, recently offered and cheap listings', () => {
    expect(blockedReason({ listingId: '9', price: 50, lastOfferAt: null }, s, now)).toMatch(
      /Excluded/,
    );
    expect(
      blockedReason(
        { listingId: '1', price: 50, lastOfferAt: new Date('2026-12-18T15:00:00Z') },
        s,
        now,
      ),
    ).toMatch(/next after 12\/25\/2026/);
    expect(
      blockedReason(
        { listingId: '1', price: 50, lastOfferAt: new Date('2026-12-10T15:00:00Z') },
        s,
        now,
      ),
    ).toBeNull();
    expect(blockedReason({ listingId: '1', price: 10, lastOfferAt: null }, s, now)).toMatch(
      /under \$20/,
    );
    expect(blockedReason({ listingId: '1', price: null, lastOfferAt: null }, s, now)).toBeNull();
  });
  it('reads the schedule clock in New York time', () => {
    expect(scheduleClock(new Date('2026-12-21T15:30:00Z'))).toEqual({
      date: '2026-12-21',
      hour: 10,
    });
    expect(scheduleClock(new Date('2026-12-22T03:00:00Z'))).toEqual({
      date: '2026-12-21',
      hour: 22,
    });
  });
});
