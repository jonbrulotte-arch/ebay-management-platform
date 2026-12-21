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
  creationDate?: string;
  /** NONE_REQUESTED, IN_PROGRESS, CANCELED… */
  cancelStatus?: { cancelState?: string };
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

  /** Orders created in [from, to] (eBay serves the last 90 days), 200 per page. */
  async searchOrders(from: Date, to: Date): Promise<FulfillmentOrder[]> {
    const out: FulfillmentOrder[] = [];
    for (let offset = 0; ; offset += 200) {
      const page = await this.rest.get<{ orders?: FulfillmentOrder[]; total?: number }>(
        'api',
        '/sell/fulfillment/v1/order',
        {
          filter: `creationdate:[${from.toISOString()}..${to.toISOString()}]`,
          limit: '200',
          offset: String(offset),
        },
      );
      const orders = page.orders ?? [];
      out.push(...orders);
      if (orders.length < 200 || offset + 200 >= (page.total ?? 0)) return out;
    }
  }
}
