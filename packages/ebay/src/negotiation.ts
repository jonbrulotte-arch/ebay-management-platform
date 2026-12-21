import type { EbayRestClient } from './rest';

/** A seller-initiated offer eBay created for one interested buyer. */
export interface SentOffer {
  offerId: string;
  offerStatus: string;
  /** eBay only shows a masked username, e.g. "j***n". */
  buyer: string | null;
}

export interface OfferRequest {
  listingId: string;
  /** Percent off the listing price, at least 5. */
  discountPercentage: number;
  /** Plain text for the buyers, at most 2,000 characters, no HTML. */
  message: string;
  quantity?: number;
}

interface EligibleResponse {
  eligibleItems?: { listingId: string }[];
  total?: number;
  next?: string;
}
interface OffersResponse {
  offers?: {
    offerId?: string;
    offerStatus?: string;
    buyer?: { maskedUsername?: string };
  }[];
}

/** eBay's minimum discount for an offer to interested buyers. */
export const MIN_OFFER_DISCOUNT = 5;
/** eBay's limit on the offer message. */
export const MAX_OFFER_MESSAGE = 2000;

/**
 * Sell Negotiation API: listings with interested buyers (watchers, abandoned carts) and offers to
 * them. Fixed-price Trading API listings only; one listing per offer.
 */
export class NegotiationClient {
  constructor(private readonly rest: EbayRestClient) {}

  /** IDs of the listings eBay says an offer can be sent for now. */
  async eligibleListingIds(): Promise<string[]> {
    const ids: string[] = [];
    for (let offset = 0; offset < 10_000; offset += 200) {
      const res = await this.rest.getOptional<EligibleResponse>(
        'api',
        '/sell/negotiation/v1/find_eligible_items',
        { limit: '200', offset: String(offset) },
      );
      const page = res?.eligibleItems ?? [];
      ids.push(...page.map((i) => i.listingId).filter(Boolean));
      if (!res?.next || page.length < 200) break;
    }
    return [...new Set(ids)];
  }

  /** Send an offer to every interested buyer of one listing. */
  async sendOffer(req: OfferRequest): Promise<SentOffer[]> {
    const res = await this.rest.post<OffersResponse>(
      'api',
      '/sell/negotiation/v1/send_offer_to_interested_buyers',
      {
        // eBay requires counter-offers off, and sets the offer duration itself.
        allowCounterOffer: false,
        message: req.message,
        offeredItems: [
          {
            listingId: req.listingId,
            discountPercentage: req.discountPercentage.toFixed(1),
            quantity: req.quantity ?? 1,
          },
        ],
      },
    );
    return (res?.offers ?? []).map((o) => ({
      offerId: o.offerId ?? '',
      offerStatus: o.offerStatus ?? '',
      buyer: o.buyer?.maskedUsername ?? null,
    }));
  }
}
