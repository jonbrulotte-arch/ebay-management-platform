/** Sell Account API: the seller's eBay Store subscription level (used in payout reports). */
import type { EbayRestClient } from './rest';

interface Subscription {
  subscriptionType?: string; // EBAY_STORE | ...
  subscriptionLevel?: string; // e.g. PREMIUM
  marketplaceId?: string;
}

export class AccountClient {
  constructor(private readonly rest: EbayRestClient) {}

  /** e.g. "PREMIUM", or undefined if the seller has no Store subscription. */
  async storeLevel(): Promise<string | undefined> {
    const res = await this.rest.get<{ subscriptions?: Subscription[] }>(
      'api',
      '/sell/account/v1/subscription',
    );
    return res.subscriptions?.find((s) => s.subscriptionType === 'EBAY_STORE')?.subscriptionLevel;
  }
}
