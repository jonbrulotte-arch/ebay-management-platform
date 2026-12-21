import { desc, eq, inArray, sql } from 'drizzle-orm';
import { audit } from '@emp/auth';
import { appSetting, ebayListing, offerEligible, offerSent, type Db } from '@emp/db';
import {
  EbayApiError,
  ebayErrorMessages,
  MIN_OFFER_DISCOUNT,
  type OfferRequest,
  type SentOffer,
} from '@emp/ebay';
import {
  MAX_OFFER_DISCOUNT,
  normalizeOfferSettings,
  offerMessageProblem,
  type OfferSettings,
} from './settings';

const SETTINGS_KEY = 'offers';
const STATE_KEY = 'offers.state';
export const OFFER_TIME_ZONE = 'America/New_York';

export interface OfferDeps {
  db: Db;
  negotiation: {
    eligibleListingIds(): Promise<string[]>;
    sendOffer(req: OfferRequest): Promise<SentOffer[]>;
  };
  now?: () => Date;
}

/** When eBay was last asked, and the day the schedule last sent (so it sends once a day). */
export interface OfferState {
  lastRefreshAt: string | null;
  lastAutoDate: string | null;
}

async function readSetting(db: Db, key: string): Promise<unknown> {
  const [row] = await db.select().from(appSetting).where(eq(appSetting.key, key));
  return row?.value ?? null;
}

async function writeSetting(db: Db, key: string, value: unknown) {
  await db
    .insert(appSetting)
    .values({ key, value })
    .onConflictDoUpdate({ target: appSetting.key, set: { value, updatedAt: new Date() } });
}

export async function getOfferSettings(db: Db): Promise<OfferSettings> {
  return normalizeOfferSettings(await readSetting(db, SETTINGS_KEY));
}

export async function saveOfferSettings(
  db: Db,
  changes: Partial<OfferSettings>,
): Promise<OfferSettings> {
  const settings = normalizeOfferSettings({ ...(await getOfferSettings(db)), ...changes });
  await writeSetting(db, SETTINGS_KEY, settings);
  return settings;
}

export async function getOfferState(db: Db): Promise<OfferState> {
  const v = ((await readSetting(db, STATE_KEY)) ?? {}) as Partial<OfferState>;
  return { lastRefreshAt: v.lastRefreshAt ?? null, lastAutoDate: v.lastAutoDate ?? null };
}

async function setOfferState(db: Db, changes: Partial<OfferState>) {
  await writeSetting(db, STATE_KEY, { ...(await getOfferState(db)), ...changes });
}

/** Ask eBay which listings have interested buyers now, and keep that list. */
export async function refreshEligible(deps: OfferDeps): Promise<number> {
  const now = deps.now?.() ?? new Date();
  const ids = await deps.negotiation.eligibleListingIds();
  await deps.db.transaction(async (tx) => {
    await tx.delete(offerEligible);
    if (ids.length)
      await tx.insert(offerEligible).values(ids.map((listingId) => ({ listingId, foundAt: now })));
  });
  await setOfferState(deps.db, { lastRefreshAt: now.toISOString() });
  return ids.length;
}

export interface EligibleListing {
  listingId: string;
  sku: string | null;
  title: string | null;
  price: number | null;
  currency: string | null;
  quantityAvailable: number | null;
  lastOfferAt: Date | null;
  /** Why this listing is left out of a send now (settings, recent offer…), or null. */
  blocked: string | null;
}

const day = 86_400_000;

/** Why the platform holds back an offer for this listing now, or null if it can be sent. */
export function blockedReason(
  l: { listingId: string; price: number | null; lastOfferAt: Date | null },
  settings: OfferSettings,
  now: Date,
): string | null {
  if (settings.excludedListingIds.includes(l.listingId)) return 'Excluded in settings';
  if (l.lastOfferAt && settings.cooldownDays > 0) {
    const next = new Date(l.lastOfferAt.getTime() + settings.cooldownDays * day);
    if (next > now)
      return `Offer sent ${l.lastOfferAt.toLocaleDateString('en-US', { timeZone: OFFER_TIME_ZONE })}; next after ${next.toLocaleDateString('en-US', { timeZone: OFFER_TIME_ZONE })}`;
  }
  if (settings.minPrice > 0 && l.price !== null && l.price < settings.minPrice)
    return `Priced under $${settings.minPrice.toFixed(2)}`;
  return null;
}

const compareSku = (a: string, b: string) =>
  a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' });

/** The kept eligible list with listing details and when each last got an offer, by SKU. */
export async function eligibleListings(
  db: Db,
  settings: OfferSettings,
  now = new Date(),
): Promise<EligibleListing[]> {
  const lastSent = db
    .select({
      listingId: offerSent.listingId,
      at: sql<Date>`max(${offerSent.sentAt})`.as('at'),
    })
    .from(offerSent)
    .where(eq(offerSent.status, 'sent'))
    .groupBy(offerSent.listingId)
    .as('last_sent');
  const rows = await db
    .select({
      listingId: offerEligible.listingId,
      sku: ebayListing.sku,
      title: ebayListing.title,
      price: ebayListing.price,
      currency: ebayListing.currency,
      quantityAvailable: ebayListing.quantityAvailable,
      lastOfferAt: lastSent.at,
    })
    .from(offerEligible)
    .leftJoin(ebayListing, eq(ebayListing.itemId, offerEligible.listingId))
    .leftJoin(lastSent, eq(lastSent.listingId, offerEligible.listingId));
  return rows
    .map((r) => {
      const l = {
        ...r,
        price: r.price === null ? null : Number(r.price),
        lastOfferAt: r.lastOfferAt ? new Date(r.lastOfferAt) : null,
      };
      return { ...l, blocked: blockedReason(l, settings, now) };
    })
    .sort((a, b) => compareSku(a.sku ?? a.listingId, b.sku ?? b.listingId));
}

export interface SendResult {
  sent: number;
  failed: number;
  buyers: number;
  errors: string[];
  /** Listings not tried because the run stopped on a problem that would fail them all. */
  notSent: number;
}

/**
 * eBay turned down this one listing (an active offer, no interested buyers…), so the rest may
 * still go out. Anything else (no connection, expired sign-in, eBay down, throttled) would fail
 * every listing, so the run stops.
 */
function listingRefused(e: unknown): boolean {
  return (
    e instanceof EbayApiError &&
    e.status >= 400 &&
    e.status < 500 &&
    ![401, 403, 429].includes(e.status)
  );
}

/**
 * Send an offer to the interested buyers of each listing, one listing at a time, and record each
 * result in the history. A listing eBay refuses is recorded as failed and the rest still go out;
 * a problem that would fail every listing (see listingRefused) stops the run.
 */
export async function sendOffers(
  deps: OfferDeps,
  listingIds: string[],
  offer: { discountPercent: number; message: string },
  by: { userId: number | null; auto: boolean },
): Promise<SendResult> {
  const { db } = deps;
  if (
    !(offer.discountPercent >= MIN_OFFER_DISCOUNT) ||
    !(offer.discountPercent <= MAX_OFFER_DISCOUNT)
  )
    throw new Error(
      `The discount must be between ${MIN_OFFER_DISCOUNT}% and ${MAX_OFFER_DISCOUNT}%.`,
    );
  const problem = offerMessageProblem(offer.message);
  if (problem) throw new Error(problem);
  const message = offer.message.trim();
  const ids = [...new Set(listingIds)];
  const info = ids.length
    ? await db
        .select({
          itemId: ebayListing.itemId,
          sku: ebayListing.sku,
          title: ebayListing.title,
          price: ebayListing.price,
        })
        .from(ebayListing)
        .where(inArray(ebayListing.itemId, ids))
    : [];
  const byId = new Map(info.map((i) => [i.itemId, i]));
  const result: SendResult = { sent: 0, failed: 0, buyers: 0, errors: [], notSent: 0 };
  for (const [i, listingId] of ids.entries()) {
    const l = byId.get(listingId);
    const row = {
      listingId,
      sku: l?.sku ?? null,
      title: l?.title ?? null,
      price: l?.price ?? null,
      discountPercent: offer.discountPercent.toFixed(2),
      message,
      auto: by.auto,
      userId: by.userId,
      sentAt: deps.now?.() ?? new Date(),
    };
    try {
      const offers = await deps.negotiation.sendOffer({
        listingId,
        discountPercentage: offer.discountPercent,
        message,
      });
      await db.insert(offerSent).values({
        ...row,
        status: 'sent',
        buyers: offers.length,
        offerIds: offers.map((o) => o.offerId).filter(Boolean),
      });
      result.sent++;
      result.buyers += offers.length;
    } catch (e) {
      const error = ebayErrorMessages(e).join('; ');
      await db.insert(offerSent).values({ ...row, status: 'failed', error });
      result.failed++;
      result.errors.push(`${l?.sku ?? listingId}: ${error}`);
      if (!listingRefused(e)) {
        result.notSent = ids.length - i - 1;
        break;
      }
    }
  }
  await audit(db, {
    userId: by.userId,
    action: by.auto ? 'offers.auto-send' : 'offers.send',
    details: {
      listings: ids,
      discountPercent: offer.discountPercent,
      sent: result.sent,
      failed: result.failed,
      notSent: result.notSent,
      buyers: result.buyers,
    },
  });
  return result;
}

/** Recent offers, newest first, for the history tab. */
export async function offerHistory(db: Db, limit = 300) {
  return db
    .select()
    .from(offerSent)
    .orderBy(desc(offerSent.sentAt), desc(offerSent.id))
    .limit(limit);
}

/** Date (YYYY-MM-DD) and hour in the schedule's time zone. */
export function scheduleClock(now: Date): { date: string; hour: number } {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: OFFER_TIME_ZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(now)
      .map((p) => [p.type, p.value]),
  );
  return { date: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour) };
}

export type AutoRunResult =
  { ran: false; reason: string } | ({ ran: true; eligible: number; chosen: number } & SendResult);

/**
 * The scheduled run (the worker calls it hourly): when automatic sending is on and it is the set
 * hour, once a day, ask eBay for eligible listings and send the preset offer to those not held back.
 */
export async function runAutoOffers(deps: OfferDeps): Promise<AutoRunResult> {
  const now = deps.now?.() ?? new Date();
  const settings = await getOfferSettings(deps.db);
  if (!settings.autoSend) return { ran: false, reason: 'automatic sending is off' };
  const clock = scheduleClock(now);
  if (clock.hour !== settings.autoHour) return { ran: false, reason: 'not the set hour' };
  const state = await getOfferState(deps.db);
  if (state.lastAutoDate === clock.date) return { ran: false, reason: 'already ran today' };
  // Claim today first, so a retry or a second worker can't send twice.
  await setOfferState(deps.db, { lastAutoDate: clock.date });
  let eligible: number;
  try {
    eligible = await refreshEligible(deps);
  } catch (e) {
    // Nothing was sent: let the retry (or the next hour's run) try again today.
    await setOfferState(deps.db, { lastAutoDate: state.lastAutoDate });
    throw e;
  }
  const chosen = (await eligibleListings(deps.db, settings, now))
    .filter((l) => !l.blocked && l.title !== null)
    .slice(0, settings.maxPerRun)
    .map((l) => l.listingId);
  const r = chosen.length
    ? await sendOffers(
        deps,
        chosen,
        { discountPercent: settings.discountPercent, message: settings.message },
        { userId: null, auto: true },
      )
    : { sent: 0, failed: 0, buyers: 0, errors: [], notSent: 0 };
  return { ran: true, eligible, chosen: chosen.length, ...r };
}
