import { MAX_OFFER_MESSAGE, MIN_OFFER_DISCOUNT } from '@emp/ebay';

/** Send Offers settings (app_setting "offers"), edited on the Send Offers settings page. */
export interface OfferSettings {
  /** Percent off the listing price; eBay's minimum is 5. */
  discountPercent: number;
  /** Plain text sent with the offer (no HTML), at most 2,000 characters. */
  message: string;
  /** Send offers on the schedule without anyone reviewing them. */
  autoSend: boolean;
  /** Hour of the day (0–23, America/New_York) the scheduled run sends. */
  autoHour: number;
  /** Most listings the scheduled run sends offers for. */
  maxPerRun: number;
  /** Don't send another offer for a listing within this many days of the last one. */
  cooldownDays: number;
  /** Leave out listings priced below this (0 = no minimum). */
  minPrice: number;
  /** eBay item IDs never to send offers for. */
  excludedListingIds: string[];
}

export const MAX_OFFER_DISCOUNT = 90;

export const DEFAULT_OFFER_SETTINGS: OfferSettings = {
  discountPercent: 10,
  message:
    'Thanks for your interest in this item! Here is a special price just for you. This offer is only available for a limited time.',
  autoSend: false,
  autoHour: 10,
  maxPerRun: 50,
  cooldownDays: 7,
  minPrice: 0,
  excludedListingIds: [],
};

const num = (v: unknown, def: number, min: number, max: number) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(Math.max(n, min), max) : def;
};

/** Fill in defaults and keep values within eBay's and the page's limits. */
export function normalizeOfferSettings(raw: unknown): OfferSettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<
    Record<keyof OfferSettings, unknown>
  >;
  const d = DEFAULT_OFFER_SETTINGS;
  return {
    discountPercent:
      Math.round(
        num(r.discountPercent, d.discountPercent, MIN_OFFER_DISCOUNT, MAX_OFFER_DISCOUNT) * 10,
      ) / 10,
    message:
      typeof r.message === 'string' && r.message.trim()
        ? r.message.trim().slice(0, MAX_OFFER_MESSAGE)
        : d.message,
    autoSend: r.autoSend === true,
    autoHour: Math.round(num(r.autoHour, d.autoHour, 0, 23)),
    maxPerRun: Math.round(num(r.maxPerRun, d.maxPerRun, 1, 500)),
    cooldownDays: Math.round(num(r.cooldownDays, d.cooldownDays, 0, 90)),
    minPrice: Math.round(num(r.minPrice, d.minPrice, 0, 100_000) * 100) / 100,
    excludedListingIds: Array.isArray(r.excludedListingIds)
      ? [
          ...new Set(
            r.excludedListingIds.map((x) => String(x).trim()).filter((x) => /^\d+$/.test(x)),
          ),
        ]
      : [],
  };
}

/** Why a message can't be sent, or null. eBay rejects HTML and messages over 2,000 characters. */
export function offerMessageProblem(message: string): string | null {
  const m = message.trim();
  if (!m) return 'Write a message for the buyers.';
  if (m.length > MAX_OFFER_MESSAGE)
    return `Keep the message under ${MAX_OFFER_MESSAGE} characters.`;
  if (/<(\/?[a-z][a-z0-9]*(\s|>|\/)|!--)/i.test(m))
    return 'eBay does not allow HTML in offer messages.';
  return null;
}
