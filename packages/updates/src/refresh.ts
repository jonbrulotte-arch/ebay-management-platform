/**
 * Listing Refresh: listings that have been live for the set number of days (default 60) without
 * a sale are ended and relisted at once (RelistFixedPriceItem, which gives them a new item ID),
 * and the new item ID is written to Salsify. Runs nightly when switched on, up to a daily limit.
 *
 * A listing that eBay ended but wouldn't relist is the one bad outcome: it is retried at the
 * start of every run (eBay allows a relist for 90 days) and raises a critical alert.
 */
import { and, asc, eq, gte, inArray, isNotNull, isNull, ne, or, sql } from 'drizzle-orm';
import { audit } from '@emp/auth';
import {
  appSetting,
  contentChange,
  discontinuedListing,
  ebayListing,
  listingCheck,
  listingDetail,
  listingRefresh,
  refreshCandidate,
  salsifyProduct,
  specificFix,
  type Db,
} from '@emp/db';
import {
  SITE_ID_MOTORS,
  SITE_ID_US,
  TradingApiError,
  type FulfillmentClient,
  type TradingClient,
} from '@emp/ebay';
import { syncAlerts, type AlertInput } from '@emp/ops';

export const REFRESH_PATH = '/listings/refresh';
const SETTINGS_KEY = 'listing-refresh';
const SCAN_KEY = 'listing-refresh-scan';
/** eBay's order search covers the last 90 days, so a longer window can't be checked. */
export const MAX_NO_SALE_DAYS = 90;
/** The Salsify properties written for a relisted listing. */
export const SALSIFY_EBAY_ID = 'eBay ID';
export const SALSIFY_EBAY_URL = 'eBay URL';
/** Listing checks that make eBay likely to refuse a relist. */
const BLOCKING_CHECKS: Record<string, string> = {
  'required-specifics':
    'Missing required item specifics: eBay may refuse the relist. Fill them in first.',
  'no-photos': 'No photos: eBay would refuse the relist.',
};

export interface RefreshSettings {
  /** Off: the nightly run only scans (and retries failed relists); nothing new is ended. */
  enabled: boolean;
  /** Most listings to end and relist in 24 hours; null for no limit. */
  dailyLimit: number | null;
  /** Live at least this long with no sale in this many days. */
  noSaleDays: number;
  /**
   * Refresh listings in eBay Motors categories too. Off by default: they are relisted through
   * the eBay Motors site, so try a few with Refresh selected now first.
   */
  includeMotors: boolean;
}

export const DEFAULT_REFRESH_SETTINGS: RefreshSettings = {
  enabled: false,
  dailyLimit: 100,
  noSaleDays: 60,
  includeMotors: false,
};

export function normalizeRefreshSettings(raw: unknown): RefreshSettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const int = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.floor(v) : NaN);
  const limit = int(r.dailyLimit);
  const days = int(r.noSaleDays);
  return {
    enabled: r.enabled === true,
    dailyLimit:
      r.dailyLimit === null ? null : limit >= 1 ? limit : DEFAULT_REFRESH_SETTINGS.dailyLimit,
    noSaleDays: days >= 1 ? Math.min(days, MAX_NO_SALE_DAYS) : DEFAULT_REFRESH_SETTINGS.noSaleDays,
    includeMotors: r.includeMotors === true,
  };
}

export async function getRefreshSettings(db: Db): Promise<RefreshSettings> {
  const [row] = await db.select().from(appSetting).where(eq(appSetting.key, SETTINGS_KEY));
  return normalizeRefreshSettings(row?.value ?? null);
}

export async function saveRefreshSettings(db: Db, s: RefreshSettings, userId: number) {
  const value = normalizeRefreshSettings(s);
  await db
    .insert(appSetting)
    .values({ key: SETTINGS_KEY, value })
    .onConflictDoUpdate({ target: appSetting.key, set: { value, updatedAt: new Date() } });
  await audit(db, { userId, action: 'listings.refresh-settings', details: { ...value } });
  return value;
}

export interface RefreshDeps {
  db: Db;
  trading: Pick<
    TradingClient,
    'endItems' | 'relistFixedPriceItem' | 'getActiveListings' | 'getItemSite'
  >;
  fulfillment: Pick<FulfillmentClient, 'searchOrders'>;
  salsify: {
    getProduct(id: string): Promise<Record<string, unknown>>;
    updateProduct(id: string, properties: Record<string, unknown>): Promise<unknown>;
  };
  now?: () => Date;
}

const DAY = 86_400_000;
export const MOTORS_SITE = 'eBayMotors';
export const MOTORS_REASON =
  'eBay Motors listing: left alone until Include eBay Motors listings is on in Settings. Tick it and Refresh selected now to try one first.';

// ---------------------------------------------------------------------------------------------
// The scan

/**
 * Find the live listings with no sale in the window (live at least that long, no order line for
 * them in eBay's orders), and rebuild the candidate list: due, or skipped with the reason.
 */
export async function scanRefresh(
  deps: Pick<RefreshDeps, 'db' | 'fulfillment' | 'now'> & {
    trading?: Pick<TradingClient, 'getActiveListings'>;
  },
) {
  const { db } = deps;
  const now = deps.now?.() ?? new Date();
  const settings = await getRefreshSettings(db);
  const since = new Date(now.getTime() - settings.noSaleDays * DAY);

  const orders = await deps.fulfillment.searchOrders(since, now);
  const sold = new Set(
    orders.flatMap((o) => (o.lineItems ?? []).map((li) => li.legacyItemId).filter(Boolean)),
  );
  // Start dates come with the nightly eBay listings read; if some are missing (that job hasn't
  // run since this module arrived, or the listing is new), read them from eBay now.
  let fetchedStartDates = 0;
  const [missing] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(ebayListing)
    .where(and(eq(ebayListing.active, true), isNull(ebayListing.startedAt)));
  if (missing?.n && deps.trading) {
    for (const l of await deps.trading.getActiveListings()) {
      if (!l.startTime) continue;
      const done = await db
        .update(ebayListing)
        .set({ startedAt: new Date(l.startTime) })
        .where(and(eq(ebayListing.itemId, l.itemId), isNull(ebayListing.startedAt)))
        .returning({ id: ebayListing.itemId });
      fetchedStartDates += done.length;
    }
  }
  const allLive = await db
    .select()
    .from(ebayListing)
    .where(eq(ebayListing.active, true))
    .orderBy(asc(ebayListing.startedAt));
  const live = allLive.filter((l) => l.startedAt);
  const oldEnough = live.filter((l) => l.startedAt! <= since);
  const unsold = oldEnough.filter((l) => !sold.has(l.itemId));
  const ids = unsold.map((l) => l.itemId);

  const reasons = new Map<string, string>();
  const note = (itemIds: string[], reason: string) => {
    for (const id of itemIds) if (!reasons.has(id)) reasons.set(id, reason);
  };
  if (ids.length) {
    const recent = await db
      .select({ id: listingRefresh.newItemId })
      .from(listingRefresh)
      .where(and(inArray(listingRefresh.newItemId, ids), gte(listingRefresh.relistedAt, since)));
    note(
      recent.map((r) => r.id!),
      `Refreshed in the last ${settings.noSaleDays} days.`,
    );
    const discontinued = await db
      .select({ id: discontinuedListing.itemId })
      .from(discontinuedListing)
      .where(
        and(inArray(discontinuedListing.itemId, ids), ne(discontinuedListing.status, 'ended')),
      );
    note(
      discontinued.map((r) => r.id),
      'Discontinued in Salsify (Listings → Discontinued ends it instead).',
    );
    note(
      unsold.filter((l) => l.quantityAvailable === 0).map((l) => l.itemId),
      "Out of stock: eBay can't relist a listing with no quantity.",
    );
    const checks = await db
      .select({ id: listingCheck.itemId, check: listingCheck.check })
      .from(listingCheck)
      .where(
        and(
          inArray(listingCheck.itemId, ids),
          inArray(listingCheck.check, Object.keys(BLOCKING_CHECKS)),
        ),
      );
    for (const c of checks) note([c.id], BLOCKING_CHECKS[c.check]!);
    const busy = [
      ...(await db
        .selectDistinct({ id: contentChange.itemId })
        .from(contentChange)
        .where(and(inArray(contentChange.itemId, ids), eq(contentChange.status, 'queued')))),
      ...(await db
        .selectDistinct({ id: specificFix.itemId })
        .from(specificFix)
        .where(and(inArray(specificFix.itemId, ids), eq(specificFix.status, 'queued')))),
    ];
    note(
      busy.map((r) => r.id),
      'Has updates waiting to be sent to eBay; refreshed once they are.',
    );
  }

  if (ids.length && !settings.includeMotors) {
    const motors = await db
      .select({ id: listingDetail.itemId })
      .from(listingDetail)
      .where(and(inArray(listingDetail.itemId, ids), eq(listingDetail.site, MOTORS_SITE)));
    note(
      motors.map((m) => m.id),
      MOTORS_REASON,
    );
  }
  const rows = unsold.map((l) => ({
    itemId: l.itemId,
    sku: l.sku,
    title: l.title,
    startedAt: l.startedAt,
    quantity: l.quantityAvailable,
    status: reasons.has(l.itemId) ? 'skipped' : 'due',
    reason: reasons.get(l.itemId) ?? null,
    scannedAt: now,
  }));
  // Picks made while a run was going are kept for the listings that are still due.
  const picks = new Map(
    (await db.select().from(refreshCandidate).where(isNotNull(refreshCandidate.requestedAt))).map(
      (p) => [p.itemId, p],
    ),
  );
  for (const r of rows) {
    const p = picks.get(r.itemId);
    if (p && r.status === 'due')
      Object.assign(r, { requestedAt: p.requestedAt, requestedBy: p.requestedBy });
  }
  await db.transaction(async (tx) => {
    await tx.delete(refreshCandidate);
    for (let i = 0; i < rows.length; i += 1000)
      await tx.insert(refreshCandidate).values(rows.slice(i, i + 1000));
  });
  const due = rows.filter((r) => r.status === 'due').length;
  const summary: RefreshScanSummary = {
    at: now.toISOString(),
    noSaleDays: settings.noSaleDays,
    orders: orders.length,
    live: allLive.length,
    noStartDate: allLive.length - live.length,
    fetchedStartDates,
    tooNew: live.length - oldEnough.length,
    sold: oldEnough.length - unsold.length,
    due,
    skipped: rows.length - due,
  };
  await db
    .insert(appSetting)
    .values({ key: SCAN_KEY, value: summary })
    .onConflictDoUpdate({ target: appSetting.key, set: { value: summary, updatedAt: now } });
  return summary;
}

/** What the last scan found, step by step, so the page can show where listings drop out. */
export interface RefreshScanSummary {
  at: string;
  noSaleDays: number;
  /** eBay orders in the window. */
  orders: number;
  /** Live listings the platform knows. */
  live: number;
  /** Live listings with no start date yet (read by the nightly eBay listings job). */
  noStartDate: number;
  /** Start dates read from eBay by this scan (missing ones only). */
  fetchedStartDates?: number;
  /** Started within the window. */
  tooNew: number;
  /** Old enough, but sold in the window. */
  sold: number;
  due: number;
  skipped: number;
}

export async function lastRefreshScan(db: Db): Promise<RefreshScanSummary | null> {
  const [row] = await db.select().from(appSetting).where(eq(appSetting.key, SCAN_KEY));
  return (row?.value as RefreshScanSummary | undefined) ?? null;
}

// ---------------------------------------------------------------------------------------------
// Ending and relisting

/** Listings ended or relisted by Listing Refresh in the 24 hours before `now`. */
async function usedToday(db: Db, now: Date) {
  const [r] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(listingRefresh)
    .where(
      and(
        gte(listingRefresh.createdAt, new Date(now.getTime() - DAY)),
        inArray(listingRefresh.status, ['relisted', 'not-relisted']),
      ),
    );
  return r?.n ?? 0;
}

export interface RefreshRunResult {
  scanned: Awaited<ReturnType<typeof scanRefresh>> | null;
  retried: number;
  ended: number;
  relisted: number;
  notRelisted: number;
  notEnded: number;
  salsifyFailed: number;
  /** Picked by someone to refresh now. */
  requested?: number;
  /** eBay Motors listings left alone (Include eBay Motors listings is off). */
  motorsSkipped?: number;
  /** Why no new listings were ended, if none were. */
  note?: string;
}

/**
 * The nightly run: retry failed relists and Salsify write-backs, scan, then (when switched on)
 * end and relist the due listings, oldest first, up to the daily limit.
 */
export async function runRefresh(
  deps: RefreshDeps,
  opts: { userId?: number | null; scan?: boolean } = {},
): Promise<RefreshRunResult> {
  const { db } = deps;
  const now = deps.now?.() ?? new Date();
  const userId = opts.userId ?? null;
  const result: RefreshRunResult = {
    scanned: null,
    retried: 0,
    ended: 0,
    relisted: 0,
    notRelisted: 0,
    notEnded: 0,
    salsifyFailed: 0,
  };

  // 1. Listings ended but not relisted come first: they are off eBay until this works.
  const stuck = await db
    .select()
    .from(listingRefresh)
    .where(eq(listingRefresh.status, 'not-relisted'))
    .orderBy(asc(listingRefresh.id));
  for (const r of stuck) {
    result.retried++;
    const ok = await relist(deps, r.id, r.oldItemId, now);
    if (ok) result.relisted++;
    else result.notRelisted++;
  }
  // 2. Salsify write-backs that didn't work.
  const unwritten = await db
    .select()
    .from(listingRefresh)
    .where(
      and(
        eq(listingRefresh.status, 'relisted'),
        isNull(listingRefresh.salsifyWrittenAt),
        isNotNull(listingRefresh.newItemId),
      ),
    );
  for (const r of unwritten)
    if (!stuck.some((s) => s.id === r.id) && !(await writeToSalsify(deps, r.id, now)))
      result.salsifyFailed++;

  // 3. Listings someone picked to refresh now: done whether or not it is switched on, and not
  //    counted against the daily limit's room (they are counted in the 24 hours after).
  const requested = await db
    .select({
      itemId: refreshCandidate.itemId,
      sku: refreshCandidate.sku,
      title: refreshCandidate.title,
      requestedBy: refreshCandidate.requestedBy,
    })
    .from(refreshCandidate)
    .innerJoin(ebayListing, eq(ebayListing.itemId, refreshCandidate.itemId))
    .where(
      and(
        isNotNull(refreshCandidate.requestedAt),
        or(eq(refreshCandidate.status, 'due'), eq(refreshCandidate.reason, MOTORS_REASON)),
        eq(ebayListing.active, true),
      ),
    )
    .orderBy(asc(refreshCandidate.requestedAt));
  if (requested.length) {
    result.requested = requested.length;
    await endAndRelist(deps, requested, requested[0]!.requestedBy ?? userId, now, result, {
      motorsAllowed: true,
    });
  }

  if (opts.scan !== false) result.scanned = await scanRefresh(deps);

  const settings = await getRefreshSettings(db);
  if (!settings.enabled)
    result.note = requested.length
      ? 'Listing Refresh is off: only the listings picked to refresh now were ended.'
      : 'Listing Refresh is off: nothing was ended.';
  else {
    const room =
      settings.dailyLimit === null
        ? Infinity
        : Math.max(0, settings.dailyLimit - (await usedToday(db, now)));
    if (!room) result.note = `The daily limit (${settings.dailyLimit}) is reached.`;
    const due = room
      ? await db
          .select({
            itemId: refreshCandidate.itemId,
            sku: refreshCandidate.sku,
            title: refreshCandidate.title,
          })
          .from(refreshCandidate)
          .innerJoin(ebayListing, eq(ebayListing.itemId, refreshCandidate.itemId))
          .where(and(eq(refreshCandidate.status, 'due'), eq(ebayListing.active, true)))
          .orderBy(asc(refreshCandidate.startedAt), asc(refreshCandidate.itemId))
          .limit(Number.isFinite(room) ? room : 100_000)
      : [];
    await endAndRelist(deps, due, userId, now, result, { motorsAllowed: settings.includeMotors });
  }

  const [salsifyOpen] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(listingRefresh)
    .where(and(eq(listingRefresh.status, 'relisted'), isNotNull(listingRefresh.salsifyError)));
  result.salsifyFailed = salsifyOpen?.n ?? 0;
  await syncRefreshAlerts(db, now);
  if (result.ended || result.retried || result.notEnded)
    await audit(db, {
      userId,
      action: 'listings.refresh',
      details: {
        ended: result.ended,
        relisted: result.relisted,
        notRelisted: result.notRelisted,
        notEnded: result.notEnded,
        retried: result.retried,
        requested: result.requested ?? 0,
        auto: userId === null,
      },
    });
  return result;
}

/** End listings (10 a call) and relist each one that ended at once. */
async function endAndRelist(
  deps: RefreshDeps,
  due: { itemId: string; sku: string | null; title: string }[],
  userId: number | null,
  now: Date,
  result: RefreshRunResult,
  opts: { motorsAllowed: boolean },
) {
  const { db } = deps;
  // Check each listing's site first: eBay Motors listings are only ended when allowed, as they
  // have to be relisted through the eBay Motors site.
  const sites = new Map<string, string | null>();
  const allowed: typeof due = [];
  for (const d of due) {
    let site: string | null = null;
    try {
      site = (await deps.trading.getItemSite(d.itemId)).site;
    } catch (e) {
      if (!(e instanceof TradingApiError)) throw e;
    }
    sites.set(d.itemId, site);
    if (site)
      await db.update(listingDetail).set({ site }).where(eq(listingDetail.itemId, d.itemId));
    if (site === MOTORS_SITE && !opts.motorsAllowed) {
      result.motorsSkipped = (result.motorsSkipped ?? 0) + 1;
      await db
        .update(refreshCandidate)
        .set({ status: 'skipped', reason: MOTORS_REASON })
        .where(eq(refreshCandidate.itemId, d.itemId));
      continue;
    }
    allowed.push(d);
  }
  for (let i = 0; i < allowed.length; i += 10) {
    const batch = allowed.slice(i, i + 10);
    const ended = await deps.trading.endItems(
      batch.map((b) => ({ itemId: b.itemId, reason: 'OtherListingError' as const })),
    );
    for (const b of batch) {
      const e = ended.find((x) => x.itemId === b.itemId);
      if (!e?.ended) {
        result.notEnded++;
        await db.insert(listingRefresh).values({
          oldItemId: b.itemId,
          sku: b.sku,
          title: b.title,
          status: 'not-ended',
          error: e?.error ?? 'eBay gave no answer for this listing.',
          userId,
          createdAt: now,
          updatedAt: now,
        });
        // Left as it is on eBay; it stays a candidate for the next run.
        continue;
      }
      result.ended++;
      const [row] = await db
        .insert(listingRefresh)
        .values({
          oldItemId: b.itemId,
          sku: b.sku,
          title: b.title,
          status: 'not-relisted',
          endedAt: e.endTime ? new Date(e.endTime) : now,
          userId,
          createdAt: now,
          updatedAt: now,
        })
        .returning({ id: listingRefresh.id });
      await db.update(ebayListing).set({ active: false }).where(eq(ebayListing.itemId, b.itemId));
      await db.delete(refreshCandidate).where(eq(refreshCandidate.itemId, b.itemId));
      if (await relist(deps, row!.id, b.itemId, now, sites.get(b.itemId))) result.relisted++;
      else result.notRelisted++;
    }
  }
}

/** Relist an ended listing; on success, move the platform's records to the new item ID. */
async function relist(
  deps: RefreshDeps,
  id: number,
  oldItemId: string,
  now: Date,
  knownSite?: string | null,
) {
  const { db } = deps;
  let site = knownSite ?? null;
  if (!site)
    try {
      site = (await deps.trading.getItemSite(oldItemId)).site;
    } catch (e) {
      if (!(e instanceof TradingApiError)) throw e;
    }
  // Relist through the site the listing was on (eBay Motors listings won't relist through the
  // US site), then the other one if that is refused.
  const first = site === MOTORS_SITE ? SITE_ID_MOTORS : SITE_ID_US;
  const attempts = [first, first === SITE_ID_MOTORS ? SITE_ID_US : SITE_ID_MOTORS];
  const errors: string[] = [];
  let newItemId: string | null = null;
  for (const siteId of attempts) {
    try {
      newItemId = (await deps.trading.relistFixedPriceItem(oldItemId, { siteId })).itemId;
      break;
    } catch (e) {
      if (!(e instanceof TradingApiError)) throw e;
      errors.push(`${siteId === SITE_ID_MOTORS ? 'eBay Motors' : 'US site'}: ${e.message}`);
    }
  }
  if (!newItemId) {
    await db
      .update(listingRefresh)
      .set({ status: 'not-relisted', error: errors.join(' | ').slice(0, 1000), updatedAt: now })
      .where(eq(listingRefresh.id, id));
    return false;
  }
  await db
    .update(listingRefresh)
    .set({ status: 'relisted', newItemId, relistedAt: now, error: null, updatedAt: now })
    .where(eq(listingRefresh.id, id));

  // The new listing is the old one under a new ID until the next nightly read.
  const [old] = await db.select().from(ebayListing).where(eq(ebayListing.itemId, oldItemId));
  if (old)
    await db
      .insert(ebayListing)
      .values({ ...old, itemId: newItemId, startedAt: now, active: true, lastSeenAt: now })
      .onConflictDoNothing();
  await db.update(ebayListing).set({ active: false }).where(eq(ebayListing.itemId, oldItemId));
  const [detail] = await db.select().from(listingDetail).where(eq(listingDetail.itemId, oldItemId));
  if (detail)
    await db
      .insert(listingDetail)
      .values({ ...detail, itemId: newItemId })
      .onConflictDoNothing();
  await db
    .update(listingCheck)
    .set({ itemId: newItemId })
    .where(eq(listingCheck.itemId, oldItemId));
  // Waiting content changes were worked out for the old listing; the next check redoes them.
  await db.delete(contentChange).where(eq(contentChange.itemId, oldItemId));

  await writeToSalsify(deps, id, now);
  return true;
}

/**
 * Write the new item ID (and URL) to the Salsify products of the old listing, found by their
 * eBay ID or else by part number = the listing's SKUs, and read it back.
 */
async function writeToSalsify(deps: RefreshDeps, id: number, now: Date): Promise<boolean> {
  const { db } = deps;
  const [r] = await db.select().from(listingRefresh).where(eq(listingRefresh.id, id));
  if (!r?.newItemId) return false;
  const [old] = await db.select().from(ebayListing).where(eq(ebayListing.itemId, r.oldItemId));
  const skus = [old?.sku, ...(old?.variationSkus ?? [])].filter((s): s is string => !!s);
  const products = await db
    .select({ id: salsifyProduct.salsifyId })
    .from(salsifyProduct)
    .where(
      or(
        sql`trim(${salsifyProduct.raw}->>${SALSIFY_EBAY_ID}) in (${r.oldItemId}, ${r.newItemId})`,
        skus.length
          ? sql`(${salsifyProduct.raw}->>'Part Number') in (${sql.join(
              skus.map((s) => sql`${s}`),
              sql`, `,
            )})`
          : undefined,
      ),
    );
  const failures: string[] = [];
  if (!products.length)
    failures.push(
      `No Salsify product has eBay ID ${r.oldItemId}${skus.length ? ` or part number ${skus.join(', ')}` : ''}.`,
    );
  for (const p of products) {
    try {
      await deps.salsify.updateProduct(p.id, {
        [SALSIFY_EBAY_ID]: r.newItemId,
        [SALSIFY_EBAY_URL]: `https://www.ebay.com/itm/${r.newItemId}`,
      });
      const fresh = await deps.salsify.getProduct(p.id);
      await db
        .update(salsifyProduct)
        .set({ raw: fresh, fetchedAt: now })
        .where(eq(salsifyProduct.salsifyId, p.id));
      if (String(fresh[SALSIFY_EBAY_ID] ?? '').trim() !== r.newItemId)
        failures.push(`${p.id}: the eBay ID didn't save.`);
    } catch (e) {
      failures.push(`${p.id}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  const ok = !failures.length;
  await db
    .update(listingRefresh)
    .set(
      ok
        ? { salsifyWrittenAt: now, salsifyError: null, updatedAt: now }
        : { salsifyError: failures.join(' ').slice(0, 1000), updatedAt: now },
    )
    .where(eq(listingRefresh.id, id));
  return ok;
}

export async function syncRefreshAlerts(db: Db, now = new Date()) {
  const count = async (where: ReturnType<typeof and>) =>
    (
      await db
        .select({ n: sql<number>`count(*)::int` })
        .from(listingRefresh)
        .where(where)
    )[0]?.n ?? 0;
  const stuck = await count(eq(listingRefresh.status, 'not-relisted'));
  const salsify = await count(
    and(eq(listingRefresh.status, 'relisted'), isNotNull(listingRefresh.salsifyError)),
  );
  const alerts: AlertInput[] = [];
  if (stuck)
    alerts.push({
      key: 'refresh:not-relisted',
      category: 'refresh',
      severity: 'critical',
      title: `${stuck} listing${stuck === 1 ? ' was' : 's were'} ended by Listing Refresh but not relisted`,
      link: `${REFRESH_PATH}?view=problems`,
    });
  if (salsify)
    alerts.push({
      key: 'refresh:salsify',
      category: 'refresh',
      severity: 'warning',
      title: `The new eBay ID of ${salsify} refreshed listing${salsify === 1 ? '' : 's'} isn't in Salsify`,
      link: `${REFRESH_PATH}?view=problems`,
    });
  await syncAlerts(db, 'refresh:', alerts, now);
}

// ---------------------------------------------------------------------------------------------
// For the page

export async function refreshCandidates(db: Db) {
  return db
    .select()
    .from(refreshCandidate)
    .orderBy(asc(refreshCandidate.status), asc(refreshCandidate.startedAt));
}

export async function refreshHistory(db: Db, opts: { problems?: boolean; limit?: number } = {}) {
  return db
    .select()
    .from(listingRefresh)
    .where(
      opts.problems
        ? or(
            eq(listingRefresh.status, 'not-relisted'),
            and(eq(listingRefresh.status, 'relisted'), isNotNull(listingRefresh.salsifyError)),
          )
        : undefined,
    )
    .orderBy(sql`${listingRefresh.createdAt} desc`, sql`${listingRefresh.id} desc`)
    .limit(opts.limit ?? 500);
}

export async function refreshCounts(db: Db, now = new Date()) {
  const [c] = await db
    .select({
      due: sql<number>`count(*) filter (where ${refreshCandidate.status} = 'due')::int`,
      skipped: sql<number>`count(*) filter (where ${refreshCandidate.status} = 'skipped')::int`,
      scannedAt: sql<Date | null>`max(${refreshCandidate.scannedAt})`,
    })
    .from(refreshCandidate);
  const weekAgo = new Date(now.getTime() - 7 * DAY);
  const [h] = await db
    .select({
      week: sql<number>`count(*) filter (where ${listingRefresh.status} = 'relisted' and ${listingRefresh.relistedAt} >= ${weekAgo.toISOString()})::int`,
      problems: sql<number>`count(*) filter (where ${listingRefresh.status} = 'not-relisted' or (${listingRefresh.status} = 'relisted' and ${listingRefresh.salsifyError} is not null))::int`,
      all: sql<number>`count(*) filter (where ${listingRefresh.status} <> 'not-ended')::int`,
    })
    .from(listingRefresh);
  return {
    due: c?.due ?? 0,
    skipped: c?.skipped ?? 0,
    scannedAt: c?.scannedAt ? new Date(c.scannedAt) : null,
    week: h?.week ?? 0,
    problems: h?.problems ?? 0,
    all: h?.all ?? 0,
    usedToday: await usedToday(db, now),
  };
}

/** Most listings that can be picked to refresh in one go. */
export const MAX_REQUEST = 25;

/**
 * Mark due listings to be refreshed by the next run (which the caller starts), whether or not
 * Listing Refresh is switched on.
 */
export async function requestRefresh(db: Db, itemIds: string[], userId: number) {
  const ids = [...new Set(itemIds)];
  if (!ids.length) throw new Error('Tick the listings to refresh first.');
  if (ids.length > MAX_REQUEST) throw new Error(`Pick at most ${MAX_REQUEST} listings at a time.`);
  const done = await db
    .update(refreshCandidate)
    .set({ requestedAt: new Date(), requestedBy: userId })
    .where(
      and(
        inArray(refreshCandidate.itemId, ids),
        or(eq(refreshCandidate.status, 'due'), eq(refreshCandidate.reason, MOTORS_REASON)),
      ),
    )
    .returning({ itemId: refreshCandidate.itemId, sku: refreshCandidate.sku });
  if (!done.length) throw new Error('Those listings are no longer due; scan again.');
  await audit(db, {
    userId,
    action: 'listings.refresh-request',
    details: { items: done.map((d) => `${d.itemId}${d.sku ? ` (${d.sku})` : ''}`) },
  });
  return done.length;
}

/** Take a pick back before the run gets to it. */
export async function cancelRefreshRequests(db: Db, userId: number) {
  const done = await db
    .update(refreshCandidate)
    .set({ requestedAt: null, requestedBy: null })
    .where(isNotNull(refreshCandidate.requestedAt))
    .returning({ itemId: refreshCandidate.itemId });
  if (done.length)
    await audit(db, {
      userId,
      action: 'listings.refresh-request-cancel',
      details: { items: done.length },
    });
  return done.length;
}

/**
 * For a listing ended but not relisted: someone relisted it by hand (give the new item ID: it is
 * written to Salsify by the next run) or wants it left ended (no new ID). Stops the retries.
 */
export async function resolveNotRelisted(
  db: Db,
  id: number,
  newItemId: string | null,
  userId: number,
) {
  const clean = newItemId?.trim() || null;
  if (clean && !/^\d{9,15}$/.test(clean))
    throw new Error('The new item ID is the number in the eBay listing’s address (9–15 digits).');
  const now = new Date();
  const [row] = await db
    .update(listingRefresh)
    .set(
      clean
        ? {
            status: 'relisted',
            newItemId: clean,
            relistedAt: now,
            salsifyWrittenAt: null,
            salsifyError: null,
            error: 'Relisted by hand.',
            userId,
            updatedAt: now,
          }
        : { status: 'dismissed', error: 'Left ended.', userId, updatedAt: now },
    )
    .where(and(eq(listingRefresh.id, id), eq(listingRefresh.status, 'not-relisted')))
    .returning();
  if (!row) throw new Error('That listing is no longer waiting to be relisted.');
  await audit(db, {
    userId,
    action: 'listings.refresh-resolve',
    details: { oldItemId: row.oldItemId, newItemId: clean, leftEnded: !clean },
  });
  await syncRefreshAlerts(db, now);
  return row;
}
