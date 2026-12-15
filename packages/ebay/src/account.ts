/** Sell Account API: the seller's eBay Store subscription level (used in payout reports). */
import type { EbayRestClient } from './rest';

export interface Subscription {
  subscriptionType?: string; // EBAY_STORE | ...
  subscriptionLevel?: string; // e.g. PREMIUM
  marketplaceId?: string;
}

/** "PREMIUM" / "PREMIUM_STORE" / "Premium" -> "Premium" from a Store subscription. */
export function storeLevelFrom(subs: Subscription[]): string | undefined {
  const store = subs.find((s) => /STORE/i.test(s.subscriptionType ?? '') && s.subscriptionLevel);
  const level = store?.subscriptionLevel?.replace(/_?STORE_?/i, '').trim();
  if (!level) return undefined;
  // eBay renamed the Featured Store to Premium; the API still says "Featured".
  if (/^featured$/i.test(level)) return 'Premium';
  return level[0]!.toUpperCase() + level.slice(1).toLowerCase();
}

export class AccountClient {
  constructor(private readonly rest: EbayRestClient) {}

  async subscriptions(): Promise<Subscription[]> {
    const res = await this.rest.get<{ subscriptions?: Subscription[] }>(
      'api',
      '/sell/account/v1/subscription',
    );
    return res.subscriptions ?? [];
  }

  /** e.g. "Premium", or undefined if the seller has no Store subscription. */
  async storeLevel(): Promise<string | undefined> {
    return storeLevelFrom(await this.subscriptions());
  }
}
