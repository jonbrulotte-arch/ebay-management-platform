/** Parsers for the Send Offers forms. Kept apart from the actions so they can be unit tested. */
import { MIN_OFFER_DISCOUNT } from '@emp/ebay';
import { MAX_OFFER_DISCOUNT, offerMessageProblem, type OfferSettings } from '@emp/offers';

/** The discount typed on a form, or an error. */
export function parseDiscount(raw: unknown): { value: number } | { error: string } {
  const n = Number(
    String(raw ?? '')
      .replace('%', '')
      .trim(),
  );
  if (!Number.isFinite(n) || n < MIN_OFFER_DISCOUNT || n > MAX_OFFER_DISCOUNT)
    return {
      error: `The discount must be between ${MIN_OFFER_DISCOUNT}% and ${MAX_OFFER_DISCOUNT}% (eBay's minimum is ${MIN_OFFER_DISCOUNT}%).`,
    };
  return { value: Math.round(n * 10) / 10 };
}

const whole = (raw: unknown, min: number, max: number, what: string) => {
  const n = Number(String(raw ?? '').trim());
  if (!Number.isInteger(n) || n < min || n > max)
    throw new Error(`${what} must be a whole number from ${min} to ${max}.`);
  return n;
};

/** eBay item IDs, one per line (or separated by commas or spaces). */
export function parseListingIds(text: string): string[] {
  const parts = text
    .split(/[\s,]+/)
    .map((x) => x.trim())
    .filter(Boolean);
  const bad = parts.filter((x) => !/^\d+$/.test(x));
  if (bad.length) throw new Error(`Not eBay item numbers: ${bad.slice(0, 5).join(', ')}`);
  return [...new Set(parts)];
}

/** The settings form, or the first problem with it. */
export function parseOfferSettingsForm(
  form: FormData,
): { settings: OfferSettings } | { error: string } {
  try {
    const discount = parseDiscount(form.get('discountPercent'));
    if ('error' in discount) return discount;
    const message = String(form.get('message') ?? '').trim();
    const problem = offerMessageProblem(message);
    if (problem) return { error: problem };
    const minPrice = Number(
      String(form.get('minPrice') ?? '0')
        .replace('$', '')
        .trim() || '0',
    );
    if (!Number.isFinite(minPrice) || minPrice < 0)
      return { error: 'The minimum price must be a dollar amount, or 0 for none.' };
    return {
      settings: {
        discountPercent: discount.value,
        message,
        autoSend: form.get('autoSend') === 'on',
        autoHour: whole(form.get('autoHour'), 0, 23, 'The hour'),
        maxPerRun: whole(form.get('maxPerRun'), 1, 500, 'The most listings per run'),
        cooldownDays: whole(form.get('cooldownDays'), 0, 90, 'The days between offers'),
        minPrice: Math.round(minPrice * 100) / 100,
        excludedListingIds: parseListingIds(String(form.get('excludedListingIds') ?? '')),
      },
    };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

/** "10:00 AM" for an hour of the day. */
export function hourLabel(hour: number): string {
  const h = hour % 12 || 12;
  return `${h}:00 ${hour < 12 ? 'AM' : 'PM'}`;
}
