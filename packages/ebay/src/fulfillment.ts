/** Sell Fulfillment API: order details (buyer name, ship-to, line items) for payout reports. */
import type { Money } from './finances';
import type { EbayRestClient } from './rest';

export interface FulfillmentAddress {
  city?: string;
  stateOrProvince?: string;
  postalCode?: string;
  countryCode?: string;
}

export interface FulfillmentLineItem {
  lineItemId: string;
  legacyItemId?: string;
  legacyVariationId?: string;
  sku?: string;
  title?: string;
  quantity?: number;
  lineItemCost?: Money;
  discountedLineItemCost?: Money;
  appliedPromotions?: { discountAmount?: Money; promotionId?: string; description?: string }[];
  deliveryCost?: { shippingCost?: Money; handlingCost?: Money };
  taxes?: { amount?: Money; taxType?: string }[];
  ebayCollectAndRemitTaxes?: { amount?: Money; taxType?: string; collectionMethod?: string }[];
}

export interface FulfillmentOrder {
  orderId: string;
  legacyOrderId?: string;
  buyer?: {
    username?: string;
    buyerRegistrationAddress?: { fullName?: string; contactAddress?: FulfillmentAddress };
  };
  fulfillmentStartInstructions?: {
    shippingStep?: { shipTo?: { fullName?: string; contactAddress?: FulfillmentAddress } };
    /** Buyer's real address when eBay International Shipping routes the order via a US hub. */
    finalDestinationAddress?: FulfillmentAddress;
  }[];
  lineItems?: FulfillmentLineItem[];
}

const BATCH = 50; // getOrders accepts up to 50 order IDs per call

export class FulfillmentClient {
  constructor(private readonly rest: EbayRestClient) {}

  async getOrders(orderIds: string[]): Promise<FulfillmentOrder[]> {
    const ids = [...new Set(orderIds)];
    const out: FulfillmentOrder[] = [];
    for (let i = 0; i < ids.length; i += BATCH) {
      const page = await this.rest.get<{ orders?: FulfillmentOrder[] }>(
        'api',
        '/sell/fulfillment/v1/order',
        { orderIds: ids.slice(i, i + BATCH).join(',') },
      );
      out.push(...(page.orders ?? []));
    }
    return out;
  }
}
