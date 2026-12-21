/**
 * Offer results. eBay doesn't say whether a buyer accepted an offer to interested buyers, so a
 * sale is matched to an offer: same listing, within 72 hours after it was sent, and at or below
 * the offer price (a "likely offer sale"); a sale in that window at a higher price is counted
 * apart.
 */
import { and, desc, eq, gte, sql } from 'drizzle-orm';
import { offerSale, offerSent, type Db } from '@emp/db';
import type { FulfillmentOrder } from '@emp/ebay';

/** eBay's offers to interested buyers last 48 hours; allow a day for checkout. */
export const OFFER_WINDOW_HOURS = 72;
const LOOKBACK_DAYS = 14;

export interface OfferResultsDeps {
  db: Db;
  fulfillment: { searchOrders(from: Date, to: Date): Promise<FulfillmentOrder[]> };
  now?: () => Date;
}

export interface SentForMatch {
  id: number;
  listingId: string;
  price: number | null;
  discountPercent: number;
  sentAt: Date;
}

export interface SaleLine {
  lineItemId: string;
  orderId: string;
  listingId: string;
  quantity: number;
  unitPrice: number;
  soldAt: Date;
}

export const offerPrice = (o: Pick<SentForMatch, 'price' | 'discountPercent'>) =>
  o.price === null ? null : Math.round(o.price * (1 - o.discountPercent / 100) * 100) / 100;

/** The offer each sale belongs to: the latest one on the listing in the window before it. */
export function matchSales(sent: SentForMatch[], sales: SaleLine[]) {
  const byListing = new Map<string, SentForMatch[]>();
  for (const o of sent) byListing.set(o.listingId, [...(byListing.get(o.listingId) ?? []), o]);
  const out: (SaleLine & { offerSentId: number; match: 'offer' | 'other' })[] = [];
  for (const s of sales) {
    const offer = (byListing.get(s.listingId) ?? [])
      .filter(
        (o) =>
          o.sentAt <= s.soldAt &&
          s.soldAt.getTime() - o.sentAt.getTime() <= OFFER_WINDOW_HOURS * 3_600_000,
      )
      .sort((a, b) => b.sentAt.getTime() - a.sentAt.getTime())[0];
    if (!offer) continue;
    const p = offerPrice(offer);
    out.push({
      ...s,
      offerSentId: offer.id,
      match: p !== null && s.unitPrice <= p + 0.01 ? 'offer' : 'other',
    });
  }
  return out;
}

/** Sale lines from orders (cancelled orders left out). Exported for tests. */
export function saleLines(orders: FulfillmentOrder[]): SaleLine[] {
  const out: SaleLine[] = [];
  for (const o of orders) {
    if (/CANCEL/i.test(o.cancelStatus?.cancelState ?? '') || !o.creationDate) continue;
    for (const li of o.lineItems ?? []) {
      const qty = li.quantity ?? 1;
      const cost = Number(li.lineItemCost?.value);
      if (!li.legacyItemId || !qty || !Number.isFinite(cost)) continue;
      out.push({
        lineItemId: li.lineItemId,
        orderId: o.orderId,
        listingId: li.legacyItemId,
        quantity: qty,
        unitPrice: Math.round((cost / qty) * 100) / 100,
        soldAt: new Date(o.creationDate),
      });
    }
  }
  return out;
}

/** Daily: match the last two weeks of orders to the offers sent before them. */
export async function refreshOfferResults(deps: OfferResultsDeps) {
  const now = deps.now?.() ?? new Date();
  const from = new Date(now.getTime() - LOOKBACK_DAYS * 86_400_000);
  const sent = (
    await deps.db
      .select()
      .from(offerSent)
      .where(
        and(
          eq(offerSent.status, 'sent'),
          gte(offerSent.sentAt, new Date(from.getTime() - OFFER_WINDOW_HOURS * 3_600_000)),
        ),
      )
  ).map((o) => ({
    id: o.id,
    listingId: o.listingId,
    price: o.price === null ? null : Number(o.price),
    discountPercent: Number(o.discountPercent),
    sentAt: o.sentAt,
  }));
  if (!sent.length) return { orders: 0, matched: 0, offerSales: 0 };
  const orders = await deps.fulfillment.searchOrders(from, now);
  const matched = matchSales(sent, saleLines(orders));
  for (const m of matched) {
    const set = {
      orderId: m.orderId,
      offerSentId: m.offerSentId,
      listingId: m.listingId,
      quantity: m.quantity,
      unitPrice: m.unitPrice.toFixed(2),
      match: m.match,
      soldAt: m.soldAt,
    };
    await deps.db
      .insert(offerSale)
      .values({ lineItemId: m.lineItemId, ...set })
      .onConflictDoUpdate({ target: offerSale.lineItemId, set });
  }
  return {
    orders: orders.length,
    matched: matched.length,
    offerSales: matched.filter((m) => m.match === 'offer').length,
  };
}

export interface DiscountResult {
  discountPercent: number;
  offers: number;
  buyers: number;
  offerSales: number;
  units: number;
  revenue: number;
  otherSales: number;
}

/** Results per discount over the last `days` (offers sent in that time). */
export async function offerResultsByDiscount(
  db: Db,
  days = 90,
  now = new Date(),
): Promise<DiscountResult[]> {
  const since = new Date(now.getTime() - days * 86_400_000);
  const rows = await db
    .select({
      discount: offerSent.discountPercent,
      offers: sql<number>`count(distinct ${offerSent.id})::int`,
      buyers: sql<number>`coalesce(sum(${offerSent.buyers}), 0)::int`,
    })
    .from(offerSent)
    .where(and(eq(offerSent.status, 'sent'), gte(offerSent.sentAt, since)))
    .groupBy(offerSent.discountPercent);
  const sales = await db
    .select({
      discount: offerSent.discountPercent,
      match: offerSale.match,
      sales: sql<number>`count(*)::int`,
      units: sql<number>`coalesce(sum(${offerSale.quantity}), 0)::int`,
      revenue: sql<string>`coalesce(sum(${offerSale.quantity} * ${offerSale.unitPrice}), 0)`,
    })
    .from(offerSale)
    .innerJoin(offerSent, eq(offerSent.id, offerSale.offerSentId))
    .where(gte(offerSent.sentAt, since))
    .groupBy(offerSent.discountPercent, offerSale.match);
  return rows
    .map((r) => {
      const of = (m: string) =>
        sales.find((s) => s.discount === r.discount && s.match === m) ?? {
          sales: 0,
          units: 0,
          revenue: '0',
        };
      return {
        discountPercent: Number(r.discount),
        offers: r.offers,
        buyers: r.buyers,
        offerSales: of('offer').sales,
        units: of('offer').units,
        revenue: Number(of('offer').revenue),
        otherSales: of('other').sales,
      };
    })
    .sort((a, b) => a.discountPercent - b.discountPercent);
}

/** Recent matched sales, newest first. */
export async function recentOfferSales(db: Db, limit = 200) {
  return db
    .select({
      sale: offerSale,
      sku: offerSent.sku,
      title: offerSent.title,
      listPrice: offerSent.price,
      discountPercent: offerSent.discountPercent,
      sentAt: offerSent.sentAt,
    })
    .from(offerSale)
    .innerJoin(offerSent, eq(offerSent.id, offerSale.offerSentId))
    .orderBy(desc(offerSale.soldAt))
    .limit(limit);
}
