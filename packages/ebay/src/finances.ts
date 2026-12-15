/**
 * Sell Finances API (apiz.ebay.com/sell/finances/v1): payouts and the transactions inside them.
 * Types list only the fields the platform reads; everything is optional because eBay omits
 * fields that do not apply to a transaction type.
 */
import type { EbayRestClient } from './rest';

export interface Money {
  value: string;
  currency: string;
  convertedFromValue?: string;
  convertedFromCurrency?: string;
  exchangeRate?: string;
}

export interface Payout {
  payoutId: string;
  payoutStatus: string; // INITIATED | SUCCEEDED | RETRYABLE_FAILED | TERMINAL_FAILED | REVERSED
  payoutStatusDescription?: string;
  amount: Money;
  payoutDate: string;
  lastAttemptedPayoutDate?: string;
  transactionCount?: number;
  payoutMemo?: string;
  payoutInstrument?: { instrumentType?: string; nickname?: string; accountLastFourDigits?: string };
}

export interface FinanceFee {
  feeType?: string;
  amount?: Money;
  feeMemo?: string;
}

export interface FinanceOrderLineItem {
  lineItemId?: string;
  feeBasisAmount?: Money;
  marketplaceFees?: FinanceFee[];
  donations?: { amount?: Money }[];
}

export interface FinanceReference {
  referenceId?: string;
  referenceType?: string; // ITEM_ID | ORDER_ID | RETURN_ID | CASE_ID | INQUIRY_ID | ...
}

export interface FinanceTransaction {
  transactionId: string;
  orderId?: string;
  payoutId?: string;
  salesRecordReference?: string;
  buyer?: { username?: string };
  transactionType: string; // SALE | REFUND | CREDIT | DISPUTE | NON_SALE_CHARGE | SHIPPING_LABEL | ...
  amount: Money;
  totalFeeBasisAmount?: Money;
  totalFeeAmount?: Money;
  orderLineItems?: FinanceOrderLineItem[];
  bookingEntry?: string; // CREDIT | DEBIT
  transactionDate: string;
  transactionStatus?: string;
  transactionMemo?: string;
  references?: FinanceReference[];
  feeType?: string;
  ebayCollectedTaxAmount?: Money;
  feeJurisdiction?: { regionName?: string; regionType?: string };
}

interface Paged {
  total?: number;
  next?: string;
}
type PayoutPage = Paged & { payouts?: Payout[] };
type TransactionPage = Paged & { transactions?: FinanceTransaction[] };

const PAGE = 200;

export class FinancesClient {
  constructor(private readonly rest: EbayRestClient) {}

  /** Payouts with payoutDate in [from, to), newest first. */
  async getPayouts(from: Date, to: Date): Promise<Payout[]> {
    const out: Payout[] = [];
    for (let offset = 0; ; offset += PAGE) {
      const page = await this.rest.get<PayoutPage>('apiz', '/sell/finances/v1/payout', {
        filter: `payoutDate:[${from.toISOString()}..${to.toISOString()}]`,
        sort: '-payoutDate',
        limit: String(PAGE),
        offset: String(offset),
      });
      out.push(...(page.payouts ?? []));
      if (!page.next || !page.payouts?.length) return out;
    }
  }

  getPayout(payoutId: string): Promise<Payout> {
    return this.rest.get<Payout>(
      'apiz',
      `/sell/finances/v1/payout/${encodeURIComponent(payoutId)}`,
    );
  }

  /** Every transaction settled in one payout. */
  async getPayoutTransactions(payoutId: string): Promise<FinanceTransaction[]> {
    const out: FinanceTransaction[] = [];
    for (let offset = 0; ; offset += PAGE) {
      const page = await this.rest.get<TransactionPage>('apiz', '/sell/finances/v1/transaction', {
        filter: `payoutId:{${payoutId}}`,
        limit: String(PAGE),
        offset: String(offset),
      });
      out.push(...(page.transactions ?? []));
      if (!page.next || !page.transactions?.length) return out;
    }
  }
}
