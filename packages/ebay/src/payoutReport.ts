/**
 * Rebuild eBay's Seller Hub per-payout "Transaction report" CSV (Payout_<id>_<yyyymmdd>.csv) from
 * the Finances API (transactions in a payout) and the Fulfillment API (buyer, ship-to, line items).
 *
 * Layout facts taken from a real eBay export:
 * - UTF-8 with BOM, LF line endings, no trailing newline; first line is 13 unquoted "--" cells,
 *   every other cell is quoted; empty values are "--".
 * - Amounts use the shortest decimal form ("0.4", "19.3", "0"); fees on a sale are negative,
 *   fees credited back on a refund or claim are positive (a zero fee on a sale prints "-0").
 * - Gross transaction amount = Net amount minus the fee columns (eBay-collected tax excluded).
 * - A single-item order is one row. A multi-item order is a summary row (net, tax, gross) followed
 *   by one row per line item (item, quantity, subtotal, fees) with net/gross/currency left "--".
 */
import type { FinanceTransaction, Money, Payout } from './finances';
import type { FulfillmentAddress, FulfillmentLineItem, FulfillmentOrder } from './fulfillment';

export const PAYOUT_REPORT_COLUMNS = [
  'Transaction creation date',
  'Type',
  'Order number',
  'Legacy order ID',
  'Buyer username',
  'Buyer name',
  'Ship to city',
  'Ship to province/region/state',
  'Ship to zip',
  'Ship to country',
  'Net amount',
  'Payout currency',
  'Payout date',
  'Payout ID',
  'Payout method',
  'Payout status',
  'Reason for hold',
  'Item ID',
  'Transaction ID',
  'Item title',
  'Custom label',
  'Quantity',
  'Item subtotal',
  'Shipping and handling',
  'Seller collected tax',
  'eBay collected tax',
  'Final Value Fee - fixed',
  'Final Value Fee - variable',
  'Regulatory operating fee',
  'Very high "item not as described" fee',
  'Below standard performance fee',
  'International fee',
  'Charity donation',
  'Deposit processing fee',
  'Gross transaction amount',
  'Transaction currency',
  'Exchange rate',
  'Reference ID',
  'Description',
] as const;

export type PayoutReportColumn = (typeof PAYOUT_REPORT_COLUMNS)[number];
type Row = Partial<Record<PayoutReportColumn, string>>;

const FEE_COLUMNS = [
  'Final Value Fee - fixed',
  'Final Value Fee - variable',
  'Regulatory operating fee',
  'Very high "item not as described" fee',
  'Below standard performance fee',
  'International fee',
  'Charity donation',
  'Deposit processing fee',
] as const satisfies readonly PayoutReportColumn[];
type FeeColumn = (typeof FEE_COLUMNS)[number];

/** Which report column a Finances API marketplace fee type lands in. */
export function feeColumn(feeType: string | undefined): FeeColumn | undefined {
  const t = (feeType ?? '').toUpperCase();
  if (!t) return undefined;
  if (t.includes('FIXED_PER_ORDER')) return 'Final Value Fee - fixed';
  if (t.startsWith('FINAL_VALUE')) return 'Final Value Fee - variable';
  if (t.includes('REGULATORY')) return 'Regulatory operating fee';
  if (t.includes('NOT_AS_DESCRIBED')) return 'Very high "item not as described" fee';
  if (t.includes('BELOW_STANDARD')) return 'Below standard performance fee';
  if (t.includes('INTERNATIONAL')) return 'International fee';
  if (t.includes('DEPOSIT_PROCESSING')) return 'Deposit processing fee';
  return undefined;
}

const TYPE_LABELS: Record<string, string> = {
  SALE: 'Order',
  REFUND: 'Refund',
  CREDIT: 'Credit',
  DISPUTE: 'Payment dispute',
  NON_SALE_CHARGE: 'Other fee',
  SHIPPING_LABEL: 'Shipping label',
  TRANSFER: 'Transfer',
  ADJUSTMENT: 'Adjustment',
  PURCHASE: 'Purchase',
  WITHDRAWAL: 'Payout',
  LOAN_REPAYMENT: 'Loan repayment',
  HOLD: 'Hold',
  CHARGE: 'Charge',
  WITHHELD_TAX: 'Withheld tax',
  RESERVE: 'Reserve',
};

const REFERENCE_LABELS: Record<string, string> = {
  RETURN_ID: 'Return ID',
  CASE_ID: 'Request ID',
  INQUIRY_ID: 'Request ID',
  REQUEST_ID: 'Request ID',
  PAYMENT_DISPUTE_ID: 'Dispute ID',
  CANCELLATION_ID: 'Cancellation ID',
};
const CLAIM_REFERENCES = new Set(['CASE_ID', 'INQUIRY_ID', 'REQUEST_ID']);

const PAYOUT_STATUS_LABELS: Record<string, string> = {
  SUCCEEDED: 'Funds sent',
  INITIATED: 'Initiated',
  RETRYABLE_FAILED: 'Failed',
  TERMINAL_FAILED: 'Failed',
  REVERSED: 'Reversed',
};

// ---------------------------------------------------------------------------------------------
// Number and date formatting

/** Shortest decimal form of an amount string: "0.40" -> "0.4", "-0.00" -> "-0", "12" -> "12". */
export function formatAmount(value: string): string {
  const m = /^\s*(-?)(\d*)(?:\.(\d*))?\s*$/.exec(value);
  if (!m) return value;
  const sign = m[1]!;
  const int = (m[2] ?? '').replace(/^0+(?=\d)/, '') || '0';
  const frac = (m[3] ?? '').replace(/0+$/, '');
  return `${sign}${int}${frac ? `.${frac}` : ''}`;
}

function negate(value: string): string {
  const v = value.trim();
  return v.startsWith('-') ? v.slice(1) : `-${v}`;
}

function toCents(value: string | undefined): number {
  if (!value || value === '--') return 0;
  return Math.round(Number(value) * 100);
}

function centsToAmount(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  return formatAmount(`${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`);
}

/** "Dec 8, 2026" in the given time zone. */
export function formatReportDate(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone,
  }).format(new Date(iso));
}

/** "4,767.7 USD" */
function formatHeaderAmount(m: Money): string {
  const n = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(Number(m.value));
  return `${n} ${m.currency}`;
}

/** Sum the money values in a list and show them with a sign; undefined when the list is empty. */
function sumMoney(list: (Money | undefined)[]): string | undefined {
  const present = list.filter((m): m is Money => !!m?.value);
  if (!present.length) return undefined;
  return centsToAmount(present.reduce((n, m) => n + toCents(m.value), 0));
}

// ---------------------------------------------------------------------------------------------
// Row building

export interface PayoutReportInput {
  payout: Payout;
  sellerUsername: string;
  transactions: FinanceTransaction[];
  orders: FulfillmentOrder[];
  /** Time zone used for dates; eBay US reports use Pacific time. */
  timeZone?: string;
  /** eBay Store level for the subscription fee description, e.g. "PREMIUM" (Account API). */
  storeLevel?: string;
  /** Row order: newest first by transaction time (default), or as the Finances API returned them. */
  order?: 'date' | 'api';
}

export interface RowSource {
  transactionId: string;
  transactionDate: string;
}

export interface PayoutReport {
  rows: string[][];
  /** The Finances API transaction behind each row (diagnostics). */
  rowSources: RowSource[];
  csv: string;
  /** Fee types the report could not place in a column (surfaced in logs and the compare tool). */
  unmappedFeeTypes: string[];
}

export const DEFAULT_REPORT_TIME_ZONE = 'America/Los_Angeles';

export function buildPayoutReport(input: PayoutReportInput): PayoutReport {
  const tz = input.timeZone ?? DEFAULT_REPORT_TIME_ZONE;
  const { payout } = input;
  const ordersById = new Map(input.orders.map((o) => [o.orderId, o]));
  const unmapped = new Set<string>();

  const instrument = payout.payoutInstrument;
  const payoutCols: Row = {
    'Payout date': formatReportDate(payout.payoutDate, tz),
    'Payout ID': payout.payoutId,
    'Payout method': instrument
      ? [instrument.nickname ?? instrument.instrumentType, instrument.accountLastFourDigits]
          .filter(Boolean)
          .map((s, i) => (i === 1 ? `*${s}` : s))
          .join(' ')
      : undefined,
    'Payout status':
      PAYOUT_STATUS_LABELS[payout.payoutStatus] ??
      payout.payoutStatusDescription ??
      payout.payoutStatus,
  };

  const sorted =
    input.order === 'api'
      ? input.transactions
      : [...input.transactions].sort(
          (a, b) =>
            Date.parse(b.transactionDate) - Date.parse(a.transactionDate) ||
            compareIdsDesc(a.transactionId, b.transactionId),
        );

  const rows: Row[] = [];
  const rowSources: RowSource[] = [];
  for (const t of sorted) {
    const order = ordersById.get(transactionOrderId(t) ?? '');
    const made = transactionRows(t, order, payoutCols, tz, unmapped, input.storeLevel);
    rows.push(...made);
    made.forEach(() =>
      rowSources.push({ transactionId: t.transactionId, transactionDate: t.transactionDate }),
    );
  }

  const grid = rows.map((r) => PAYOUT_REPORT_COLUMNS.map((c) => r[c] ?? '--'));
  return {
    rows: grid,
    rowSources,
    csv: toReportCsv(input.sellerUsername, payout.amount, grid),
    unmappedFeeTypes: [...unmapped].sort(),
  };
}

/** Tie-break for same-second transactions: eBay lists the higher (newer) fee ID first. */
function compareIdsDesc(a: string, b: string): number {
  const num = (id: string) => /\d{6,}/.exec(id)?.[0] ?? '';
  const na = num(a);
  const nb = num(b);
  if (na.length !== nb.length) return nb.length - na.length;
  return nb < na ? -1 : nb > na ? 1 : 0;
}

const EBAY_COLLECTS = new Set(
  (
    'AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ ' +
    'NM NY NC ND OH OK OR PA PR RI SC SD TN TX UT VT VA WA WV WI WY'
  ).split(' '),
);

/** True when the destination is a US state, DC or Puerto Rico (eBay is the tax collector there). */
function ebayCollectsTax(addr: FulfillmentAddress | undefined): boolean {
  if (!addr || (addr.countryCode && addr.countryCode !== 'US')) return false;
  return EBAY_COLLECTS.has((addr.stateOrProvince ?? '').trim().toUpperCase());
}

/** The order a transaction belongs to: its orderId, or an ORDER_ID reference (e.g. ad fees). */
export function transactionOrderId(t: FinanceTransaction): string | undefined {
  return t.orderId ?? t.references?.find((r) => r.referenceType === 'ORDER_ID')?.referenceId;
}

/** Line price after promotions (volume pricing, coupons): what eBay shows as Item subtotal. */
function itemSubtotal(ol: FulfillmentLineItem): string | undefined {
  if (ol.discountedLineItemCost?.value) return formatAmount(ol.discountedLineItemCost.value);
  if (!ol.lineItemCost?.value) return undefined;
  const discount = (ol.appliedPromotions ?? []).reduce(
    (n, p) => n + Math.abs(toCents(p.discountAmount?.value)),
    0,
  );
  return discount
    ? centsToAmount(toCents(ol.lineItemCost.value) - discount)
    : formatAmount(ol.lineItemCost.value);
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const shortDay = (ymd: string) => {
  const [, m, d] = ymd.split('-').map(Number);
  return `${MONTHS[m! - 1]} ${d}`;
};

/** "Store (Premium): Subscription Fee Nov 30-Dec 30" from an invoice memo "2026-11-30 - 2026-12-30". */
function storeSubscriptionDescription(memo: string, level: string | undefined): string | undefined {
  const m = /^(\d{4}-\d{2}-\d{2}) - (\d{4}-\d{2}-\d{2})$/.exec(memo.trim());
  if (!m) return undefined;
  const store = level ? `Store (${titleCase(level)})` : 'Store';
  return `${store}: Subscription Fee ${shortDay(m[1]!)}-${shortDay(m[2]!)}`;
}

function transactionRows(
  t: FinanceTransaction,
  order: FulfillmentOrder | undefined,
  payoutCols: Row,
  tz: string,
  unmapped: Set<string>,
  storeLevel: string | undefined,
): Row[] {
  const credit = t.bookingEntry !== 'DEBIT';
  const signed = (v: string) => formatAmount(credit ? v : negate(v));
  const refs = t.references ?? [];
  const ref = (type: string) => refs.find((r) => r.referenceType === type)?.referenceId;
  const orderId = transactionOrderId(t);
  const isOrderType = ['SALE', 'REFUND', 'CREDIT', 'DISPUTE'].includes(t.transactionType);
  const isClaim =
    t.transactionType === 'REFUND' && refs.some((r) => CLAIM_REFERENCES.has(r.referenceType ?? ''));

  // eBay International Shipping orders ship to a US hub; the report shows the buyer's address.
  const instruction = order?.fulfillmentStartInstructions?.[0];
  const shipTo = instruction?.shippingStep?.shipTo;
  const finalDestination = instruction?.finalDestinationAddress;
  const addr = finalDestination ?? shipTo?.contactAddress;
  const base: Row = {
    ...payoutCols,
    'Transaction creation date': formatReportDate(t.transactionDate, tz),
    Type: isClaim ? 'Claim' : (TYPE_LABELS[t.transactionType] ?? titleCase(t.transactionType)),
    'Order number': orderId,
    'Legacy order ID': orderId ? (order?.legacyOrderId ?? orderId) : undefined,
    'Buyer username': t.buyer?.username ?? order?.buyer?.username,
    // International (eBay International Shipping) orders show the registered name; others the
    // ship-to name. Measured against a real export: this matches all but 4 of 713 rows.
    'Buyer name': orderId
      ? finalDestination
        ? (order?.buyer?.buyerRegistrationAddress?.fullName ?? shipTo?.fullName)
        : (shipTo?.fullName ?? order?.buyer?.buyerRegistrationAddress?.fullName)
      : undefined,
    ...(isOrderType
      ? {
          'Ship to city': addr?.city,
          'Ship to province/region/state': addr?.stateOrProvince,
          'Ship to zip': addr?.postalCode,
          'Ship to country': addr?.countryCode,
        }
      : {}),
  };

  const net = signed(t.amount.value);
  const txnCols: Row = {
    'Net amount': net,
    'Payout currency': t.amount.currency,
    'Transaction currency': t.amount.convertedFromCurrency ?? t.amount.currency,
    'Exchange rate': t.amount.exchangeRate,
  };

  // Fees per line item, in report sign convention (a sale's fees are negative).
  const lineFees = (li: { marketplaceFees?: { feeType?: string; amount?: Money }[] }) => {
    const cols: Partial<Record<FeeColumn, string[]>> = {};
    for (const fee of li.marketplaceFees ?? []) {
      const col = feeColumn(fee.feeType);
      if (!col) {
        if (fee.feeType) unmapped.add(fee.feeType);
        continue;
      }
      if (fee.amount?.value !== undefined) {
        (cols[col] ??= []).push(credit ? negate(fee.amount.value) : fee.amount.value);
      }
    }
    const out: Row = {};
    for (const [col, values] of Object.entries(cols) as [FeeColumn, string[]][]) {
      out[col] =
        values.length === 1
          ? formatAmount(values[0]!)
          : centsToAmount(values.reduce((n, v) => n + toCents(v), 0));
    }
    return out;
  };
  const withDonations = (
    li: NonNullable<FinanceTransaction['orderLineItems']>[number],
    fees: Row,
  ): Row => {
    const d = sumMoney((li.donations ?? []).map((x) => x.amount));
    return d ? { ...fees, 'Charity donation': formatAmount(credit ? negate(d) : d) } : fees;
  };
  const feeTotalCents = (rows: Row[]) =>
    rows.reduce((n, r) => n + FEE_COLUMNS.reduce((m, c) => m + toCents(r[c]), 0), 0);
  const tax = t.ebayCollectedTaxAmount?.value ? signed(t.ebayCollectedTaxAmount.value) : undefined;

  const orderLine = (lineItemId: string | undefined): FulfillmentLineItem | undefined =>
    order?.lineItems?.find((l) => l.lineItemId === lineItemId);

  // Sales: one row for a single item, else a summary row plus one row per item.
  if (t.transactionType === 'SALE') {
    const items = t.orderLineItems ?? [];
    const itemRows: Row[] = items.map((li) => {
      const ol = orderLine(li.lineItemId);
      return {
        ...base,
        'Item ID': ol?.legacyItemId,
        'Transaction ID': li.lineItemId,
        'Item title': ol?.title,
        'Custom label': ol?.sku,
        Quantity: ol?.quantity !== undefined ? String(ol.quantity) : undefined,
        'Item subtotal': ol ? itemSubtotal(ol) : undefined,
        'Shipping and handling': ol?.deliveryCost?.shippingCost
          ? formatAmount(ol.deliveryCost.shippingCost.value)
          : undefined,
        // eBay collects sales tax itself in every US state, DC and Puerto Rico, and leaves this
        // column empty there; it is shown for other destinations (e.g. the US Virgin Islands).
        'Seller collected tax':
          ol?.taxes?.length && !t.ebayCollectedTaxAmount?.value && !ebayCollectsTax(addr)
            ? sumMoney(ol.taxes.map((x) => x.amount))
            : undefined,
        ...withDonations(li, lineFees(li)),
      };
    });
    const gross = centsToAmount(toCents(net) - feeTotalCents(itemRows));
    const orderCols: Row = {
      ...txnCols,
      'eBay collected tax': tax,
      'Gross transaction amount': gross,
    };
    if (itemRows.length <= 1) return [{ ...(itemRows[0] ?? base), ...orderCols }];
    return [{ ...base, ...orderCols }, ...itemRows];
  }

  // Refunds, claims and other order-linked money: one row, fees summed over the line items.
  if (isOrderType) {
    const items = t.orderLineItems ?? [];
    const feeRow: Row = {};
    for (const li of items) {
      for (const [c, v] of Object.entries(withDonations(li, lineFees(li))) as [
        FeeColumn,
        string,
      ][]) {
        feeRow[c] = feeRow[c] === undefined ? v : centsToAmount(toCents(feeRow[c]) + toCents(v));
      }
    }
    const ol = orderLine(items[0]?.lineItemId);
    const labelled = refs.find((r) => REFERENCE_LABELS[r.referenceType ?? '']);
    return [
      {
        ...base,
        ...txnCols,
        ...feeRow,
        'Item title': ol?.title,
        'Custom label': isClaim ? undefined : ol?.sku,
        'eBay collected tax': tax,
        'Gross transaction amount': centsToAmount(toCents(net) - feeTotalCents([feeRow])),
        'Reference ID': labelled
          ? `${REFERENCE_LABELS[labelled.referenceType!]} ${labelled.referenceId}`
          : undefined,
        Description: t.transactionMemo,
      },
    ];
  }

  // Fees, shipping labels, transfers, adjustments: net = gross.
  // Account-level invoices (the Store subscription) use "Fee ID <n>"; per-item fees keep "FEE-<n>".
  const invoice = t.transactionId.startsWith('INVOICE-');
  const memo = t.transactionMemo?.trim();
  const description =
    (invoice && memo ? storeSubscriptionDescription(memo, storeLevel) : undefined) ??
    (memo ? `${memo} ` : t.feeType ? `${titleCase(t.feeType)} ` : undefined);
  return [
    {
      ...base,
      ...txnCols,
      'Item ID': ref('ITEM_ID'),
      'Gross transaction amount': net,
      'Reference ID': invoice
        ? `Fee ID ${t.transactionId.slice('INVOICE-'.length)}`
        : t.transactionId,
      Description: description,
    },
  ];
}

function titleCase(s: string): string {
  const words = s.toLowerCase().split('_').filter(Boolean);
  return words.map((w, i) => (i === 0 ? w[0]!.toUpperCase() + w.slice(1) : w)).join(' ');
}

const q = (s: string) => `"${s.replace(/"/g, '""')}"`;

export function toReportCsv(seller: string, amount: Money, grid: string[][]): string {
  const lines = [
    Array(13).fill('--').join(','),
    q('Notes'),
    q(
      'Gross transaction amount: The total payment for a transaction before any fees or credits are applied.',
    ),
    q(
      'Gross transaction amounts and fees are listed in the transaction currency. Net amounts are listed in the payout currency.',
    ),
    q('All fee amounts shown include taxes.'),
    q(''),
    q('Transaction report'),
    [
      q('This report includes transaction type'),
      q(
        'order, refund, claim, payment dispute, shipping label, charge, transfer, hold, other fee, adjustment, purchase, payout, secondary payout, withheld tax, reserve ',
      ),
    ].join(','),
    [q('Seller'), q(seller)].join(','),
    [q('Amount'), q(formatHeaderAmount(amount))].join(','),
    PAYOUT_REPORT_COLUMNS.map(q).join(','),
    ...grid.map((r) => r.map(q).join(',')),
  ];
  return `\uFEFF${lines.join('\n')}`;
}

/** Payout_<payoutId>_<yyyymmdd>.csv, dated in the given time zone. */
export function payoutReportFileName(
  payoutId: string,
  generatedAt: Date,
  timeZone: string,
): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    timeZone,
  }).format(generatedAt);
  return `Payout_${payoutId}_${parts.replace(/-/g, '')}.csv`;
}
