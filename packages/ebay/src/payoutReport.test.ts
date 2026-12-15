import { describe, expect, it } from 'vitest';
import type { FinanceTransaction, Payout } from './finances';
import type { FulfillmentOrder } from './fulfillment';
import { storeLevelFrom } from './account';
import { comparePayoutReports, parseCsv, reportDataRows } from './payoutCompare';
import {
  buildPayoutReport,
  feeColumn,
  formatAmount,
  PAYOUT_REPORT_COLUMNS,
  payoutReportFileName,
} from './payoutReport';

const usd = (value: string) => ({ value, currency: 'USD' });
const payout: Payout = {
  payoutId: '7911541132',
  payoutStatus: 'SUCCEEDED',
  amount: usd('4767.70'),
  payoutDate: '2026-12-08T10:00:00.000Z',
  payoutInstrument: {
    instrumentType: 'BANK',
    nickname: 'Cathay Bank',
    accountLastFourDigits: '3631',
  },
};

// Shapes and numbers mirror rows of a real eBay export (buyer details made up).
const transactions: FinanceTransaction[] = [
  {
    transactionId: 'T-SINGLE',
    orderId: '11-15497-42210',
    buyer: { username: 'buyer1' },
    transactionType: 'SALE',
    bookingEntry: 'CREDIT',
    amount: usd('5.34'),
    transactionDate: '2026-11-30T20:00:00.000Z',
    ebayCollectedTaxAmount: usd('0.48'),
    orderLineItems: [
      {
        lineItemId: '10086888969311',
        marketplaceFees: [
          { feeType: 'FINAL_VALUE_FEE_FIXED_PER_ORDER', amount: usd('0.30') },
          { feeType: 'FINAL_VALUE_FEE', amount: usd('0.79') },
        ],
      },
    ],
  },
  {
    transactionId: 'T-MULTI',
    orderId: '16-15520-24728',
    buyer: { username: 'buyer2' },
    transactionType: 'SALE',
    bookingEntry: 'CREDIT',
    amount: usd('16.52'),
    transactionDate: '2026-12-06T18:00:00.000Z',
    ebayCollectedTaxAmount: usd('1.51'),
    orderLineItems: [
      {
        lineItemId: '10086973542016',
        marketplaceFees: [
          { feeType: 'FINAL_VALUE_FEE_FIXED_PER_ORDER', amount: usd('0.40') },
          { feeType: 'FINAL_VALUE_FEE', amount: usd('1.13') },
        ],
      },
      {
        lineItemId: '10086973542116',
        marketplaceFees: [{ feeType: 'FINAL_VALUE_FEE', amount: usd('1.25') }],
      },
    ],
  },
  {
    transactionId: 'T-REFUND',
    orderId: '14-15463-53023',
    buyer: { username: 'buyer3' },
    transactionType: 'REFUND',
    bookingEntry: 'DEBIT',
    amount: usd('6.85'),
    transactionDate: '2026-12-02T18:00:00.000Z',
    ebayCollectedTaxAmount: usd('0.52'),
    references: [{ referenceId: '5335287637', referenceType: 'RETURN_ID' }],
    orderLineItems: [
      {
        lineItemId: 'L-R',
        marketplaceFees: [
          { feeType: 'FINAL_VALUE_FEE_FIXED_PER_ORDER', amount: usd('0.30') },
          { feeType: 'FINAL_VALUE_FEE', amount: usd('1.12') },
        ],
      },
    ],
  },
  {
    transactionId: 'FEE-8212641853516_11',
    transactionType: 'NON_SALE_CHARGE',
    bookingEntry: 'DEBIT',
    feeType: 'INSERTION_FEE',
    amount: usd('0.10'),
    transactionDate: '2026-12-08T09:00:00.000Z',
    transactionMemo: 'Insertion Fee',
    references: [{ referenceId: '168847820644', referenceType: 'ITEM_ID' }],
  },
  {
    transactionId: 'INVOICE-8196705229816_11',
    transactionType: 'NON_SALE_CHARGE',
    bookingEntry: 'DEBIT',
    feeType: 'OTHER_FEES',
    amount: usd('59.95'),
    transactionDate: '2026-12-01T12:00:00.000Z',
    transactionMemo: '2026-11-30 - 2026-12-30',
  },
];

const order = (
  orderId: string,
  lines: { id: string; item: string; sku: string; title: string; qty: number; cost: string }[],
): FulfillmentOrder => ({
  orderId,
  legacyOrderId: orderId,
  buyer: { username: 'x' },
  fulfillmentStartInstructions: [
    {
      shippingStep: {
        shipTo: {
          fullName: 'Pat Buyer',
          contactAddress: {
            city: 'Brandon',
            stateOrProvince: 'FL',
            postalCode: '33511-7115',
            countryCode: 'US',
          },
        },
      },
    },
  ],
  lineItems: lines.map((l) => ({
    lineItemId: l.id,
    legacyItemId: l.item,
    sku: l.sku,
    title: l.title,
    quantity: l.qty,
    lineItemCost: usd(l.cost),
    deliveryCost: { shippingCost: usd('0.00') },
  })),
});

const orders = [
  order('11-15497-42210', [
    {
      id: '10086888969311',
      item: '165282337495',
      sku: '60007',
      title: 'Socket 60007',
      qty: 1,
      cost: '6.43',
    },
  ]),
  order('16-15520-24728', [
    {
      id: '10086973542016',
      item: '168906802911',
      sku: '78353',
      title: 'Wrench 78353',
      qty: 1,
      cost: '9.19',
    },
    {
      id: '10086973542116',
      item: '168843132523',
      sku: '78354',
      title: 'Wrench 78354',
      qty: 1,
      cost: '10.11',
    },
  ]),
  order('14-15463-53023', [
    { id: 'L-R', item: '1', sku: '78332', title: 'Wrench 78332', qty: 1, cost: '8.27' },
  ]),
];

const report = buildPayoutReport({
  payout,
  sellerUsername: 'rakdistribution',
  transactions,
  orders,
  storeLevel: 'PREMIUM',
});
const byCol = (r: string[]) =>
  Object.fromEntries(PAYOUT_REPORT_COLUMNS.map((c, i) => [c, r[i]]).filter(([, v]) => v !== '--'));

describe('formatAmount', () => {
  it('uses the shortest decimal form, keeping a negative zero', () => {
    expect(['0.40', '19.30', '0.00', '-0.00', '12', '007.50', '-1.59'].map(formatAmount)).toEqual([
      '0.4',
      '19.3',
      '0',
      '-0',
      '12',
      '7.5',
      '-1.59',
    ]);
  });
});

describe('feeColumn', () => {
  it('maps fee types to report columns', () => {
    expect(feeColumn('FINAL_VALUE_FEE_FIXED_PER_ORDER')).toBe('Final Value Fee - fixed');
    expect(feeColumn('FINAL_VALUE_FEE')).toBe('Final Value Fee - variable');
    expect(feeColumn('INTERNATIONAL_FEE')).toBe('International fee');
    expect(feeColumn('REGULATORY_OPERATING_FEE')).toBe('Regulatory operating fee');
    expect(feeColumn('AD_FEE')).toBeUndefined();
  });
});

describe('buildPayoutReport', () => {
  it('writes the eBay header block, BOM and LF lines with no trailing newline', () => {
    const lines = report.csv.split('\n');
    expect(report.csv.startsWith('﻿--,--,--,--,--,--,--,--,--,--,--,--,--\n"Notes"\n')).toBe(true);
    expect(lines[8]).toBe('"Seller","rakdistribution"');
    expect(lines[9]).toBe('"Amount","4,767.7 USD"');
    expect(lines[10]).toContain('"Very high ""item not as described"" fee"');
    expect(report.csv.endsWith('\n')).toBe(false);
    expect(reportDataRows(report.csv)).toHaveLength(report.rows.length);
  });

  it('sorts newest first and splits multi-item orders into summary + item rows', () => {
    expect(report.rows.map((r) => `${r[1]}:${r[2]}:${r[18]}`)).toEqual([
      'Other fee:--:--',
      'Order:16-15520-24728:--',
      'Order:16-15520-24728:10086973542016',
      'Order:16-15520-24728:10086973542116',
      'Refund:14-15463-53023:--',
      'Other fee:--:--',
      'Order:11-15497-42210:10086888969311',
    ]);
  });

  it('formats a single-item order like eBay', () => {
    expect(byCol(report.rows[6]!)).toEqual({
      'Transaction creation date': 'Nov 30, 2026',
      Type: 'Order',
      'Order number': '11-15497-42210',
      'Legacy order ID': '11-15497-42210',
      'Buyer username': 'buyer1',
      'Buyer name': 'Pat Buyer',
      'Ship to city': 'Brandon',
      'Ship to province/region/state': 'FL',
      'Ship to zip': '33511-7115',
      'Ship to country': 'US',
      'Net amount': '5.34',
      'Payout currency': 'USD',
      'Payout date': 'Dec 8, 2026',
      'Payout ID': '7911541132',
      'Payout method': 'Cathay Bank *3631',
      'Payout status': 'Funds sent',
      'Item ID': '165282337495',
      'Transaction ID': '10086888969311',
      'Item title': 'Socket 60007',
      'Custom label': '60007',
      Quantity: '1',
      'Item subtotal': '6.43',
      'Shipping and handling': '0',
      'eBay collected tax': '0.48',
      'Final Value Fee - fixed': '-0.3',
      'Final Value Fee - variable': '-0.79',
      'Gross transaction amount': '6.43',
      'Transaction currency': 'USD',
    });
  });

  it('puts net/tax/gross on the summary row and fees on item rows of a multi-item order', () => {
    const [summary, a, b] = report.rows.slice(1, 4).map(byCol);
    expect(summary).toMatchObject({
      'Net amount': '16.52',
      'eBay collected tax': '1.51',
      'Gross transaction amount': '19.3',
    });
    expect(summary!['Item ID']).toBeUndefined();
    expect(a).toMatchObject({
      'Item subtotal': '9.19',
      'Final Value Fee - fixed': '-0.4',
      'Final Value Fee - variable': '-1.13',
    });
    expect(a!['Net amount']).toBeUndefined();
    expect(a!['Payout currency']).toBeUndefined();
    expect(b).toMatchObject({ 'Final Value Fee - variable': '-1.25' });
  });

  it('shows refunds with credited-back fees and a Return ID reference', () => {
    expect(byCol(report.rows[4]!)).toMatchObject({
      Type: 'Refund',
      'Net amount': '-6.85',
      'Item title': 'Wrench 78332',
      'Custom label': '78332',
      'eBay collected tax': '-0.52',
      'Final Value Fee - fixed': '0.3',
      'Final Value Fee - variable': '1.12',
      'Gross transaction amount': '-8.27',
      'Reference ID': 'Return ID 5335287637',
    });
  });

  it('shows fees with item, reference and description; no ship-to', () => {
    expect(byCol(report.rows[0]!)).toMatchObject({
      Type: 'Other fee',
      'Net amount': '-0.1',
      'Item ID': '168847820644',
      'Gross transaction amount': '-0.1',
      'Reference ID': 'FEE-8212641853516_11',
      Description: 'Insertion Fee ',
    });
    expect(byCol(report.rows[5]!)).toMatchObject({
      'Net amount': '-59.95',
      'Reference ID': 'Fee ID 8196705229816_11',
      Description: 'Store (Premium): Subscription Fee Nov 30-Dec 30',
    });
    expect(byCol(report.rows[0]!)['Ship to country']).toBeUndefined();
  });

  it('names the file like eBay', () => {
    expect(
      payoutReportFileName('7911541132', new Date('2026-12-15T20:00:00Z'), 'America/New_York'),
    ).toBe('Payout_7911541132_20261215.csv');
  });
});

describe('buildPayoutReport: details found against a real export', () => {
  const r = buildPayoutReport({
    payout,
    sellerUsername: 's',
    transactions: [
      {
        transactionId: 'FEE-1_11',
        transactionType: 'NON_SALE_CHARGE',
        bookingEntry: 'DEBIT',
        feeType: 'AD_FEE',
        amount: usd('0.87'),
        transactionDate: '2026-12-06T18:00:00.000Z',
        transactionMemo: 'Promoted Listings - General fee',
        references: [
          { referenceId: '168843132523', referenceType: 'ITEM_ID' },
          { referenceId: 'O-INTL', referenceType: 'ORDER_ID' },
        ],
      },
      {
        transactionId: 'T',
        orderId: 'O-INTL',
        buyer: { username: 'nordic' },
        transactionType: 'SALE',
        bookingEntry: 'CREDIT',
        amount: usd('7.00'),
        transactionDate: '2026-12-05T18:00:00.000Z',
        orderLineItems: [{ lineItemId: 'L', marketplaceFees: [] }],
      },
    ],
    orders: [
      {
        orderId: 'O-INTL',
        buyer: { username: 'nordic', buyerRegistrationAddress: { fullName: 'Kari Nordmann' } },
        fulfillmentStartInstructions: [
          {
            shippingStep: {
              shipTo: {
                fullName: 'Kari Nordmann EIS-123',
                contactAddress: {
                  city: 'Hub',
                  stateOrProvince: 'IL',
                  postalCode: '60000',
                  countryCode: 'US',
                },
              },
            },
            finalDestinationAddress: {
              city: 'Larvik',
              stateOrProvince: 'vestfold',
              postalCode: '3256',
              countryCode: 'NO',
            },
          },
        ],
        lineItems: [
          {
            lineItemId: 'L',
            lineItemCost: usd('9.99'),
            appliedPromotions: [{ discountAmount: usd('0.80') }],
          },
        ],
      },
    ],
  });
  const [fee, sale] = r.rows.map(byCol);

  it('fills buyer details on ad fees from the referenced order, with no ship-to', () => {
    expect(fee).toMatchObject({
      'Order number': 'O-INTL',
      'Buyer username': 'nordic',
      'Buyer name': 'Kari Nordmann', // international orders use the registered name
      Description: 'Promoted Listings - General fee ',
      'Reference ID': 'FEE-1_11',
    });
    expect(fee!['Ship to country']).toBeUndefined();
  });

  it("uses the buyer's final destination for eBay International Shipping orders", () => {
    expect(sale).toMatchObject({
      'Buyer name': 'Kari Nordmann',
      'Ship to city': 'Larvik',
      'Ship to province/region/state': 'vestfold',
      'Ship to country': 'NO',
    });
  });

  it('shows the item subtotal after promotions', () => {
    expect(sale!['Item subtotal']).toBe('9.19');
  });

  it('keeps API order when asked', () => {
    const api = buildPayoutReport({
      payout,
      sellerUsername: 's',
      transactions: [...transactions].reverse(),
      orders,
      order: 'api',
    });
    expect(api.rows[0]![37]).toBe('Fee ID 8196705229816_11');
  });
});

describe('buildPayoutReport: ordering, seller tax, store level', () => {
  const fee = (id: string, value: string) => ({
    transactionId: id,
    transactionType: 'NON_SALE_CHARGE',
    bookingEntry: 'DEBIT',
    amount: usd(value),
    transactionDate: '2026-12-08T09:00:00.000Z',
    transactionMemo: 'Promoted Offsite fee',
  });

  it('breaks same-second ties by fee ID, highest first', () => {
    const r = buildPayoutReport({
      payout,
      sellerUsername: 's',
      transactions: [fee('FEE-8212819291516_11', '0.48'), fee('FEE-8212819376016_11', '0.31')],
      orders: [],
    });
    expect(r.rows.map((x) => x[37])).toEqual(['FEE-8212819376016_11', 'FEE-8212819291516_11']);
  });

  it('shows seller collected tax only outside the places eBay collects tax', () => {
    const sale = (id: string, ebayTax?: string) => ({
      transactionId: id,
      orderId: id,
      transactionType: 'SALE',
      bookingEntry: 'CREDIT',
      amount: usd('5.00'),
      transactionDate: '2026-12-01T00:00:00.000Z',
      ...(ebayTax ? { ebayCollectedTaxAmount: usd(ebayTax) } : {}),
      orderLineItems: [{ lineItemId: `${id}-L` }],
    });
    const order = (id: string, state: string) => ({
      orderId: id,
      fulfillmentStartInstructions: [
        {
          shippingStep: {
            shipTo: { contactAddress: { stateOrProvince: state, countryCode: 'US' } },
          },
        },
      ],
      lineItems: [{ lineItemId: `${id}-L`, taxes: [{ amount: usd('0.0') }] }],
    });
    const r = buildPayoutReport({
      payout,
      sellerUsername: 's',
      transactions: [sale('VI'), sale('NY'), sale('TN'), sale('CA', '0.48')],
      orders: [order('VI', 'VI'), order('NY', 'NY'), order('TN', 'tn'), order('CA', 'CA')],
    });
    const tax = Object.fromEntries(r.rows.map((x) => [x[2], x[24]]));
    expect(tax).toEqual({ VI: '0', NY: '--', TN: '--', CA: '--' });
  });

  it('reads the Store level from Account API subscriptions', () => {
    expect(
      storeLevelFrom([{ subscriptionType: 'STORE_PLAN', subscriptionLevel: 'Featured' }]),
    ).toBe('Premium');
    expect(storeLevelFrom([{ subscriptionType: 'EBAY_STORE', subscriptionLevel: 'PREMIUM' }])).toBe(
      'Premium',
    );
    expect(
      storeLevelFrom([{ subscriptionType: 'EBAY_STORE', subscriptionLevel: 'PREMIUM_STORE' }]),
    ).toBe('Premium');
    expect(
      storeLevelFrom([{ subscriptionType: 'PROMOTED_LISTINGS', subscriptionLevel: 'X' }]),
    ).toBeUndefined();
  });
});

describe('comparePayoutReports', () => {
  it('reports identical files as fully matched', () => {
    const r = comparePayoutReports(report.csv, report.csv);
    expect(r).toMatchObject({
      matchedRows: 7,
      identicalRows: 7,
      missing: [],
      extra: [],
      orderMatches: true,
    });
  });

  it('reports column differences without printing buyer details, and unmatched rows', () => {
    const rows = parseCsv(report.csv);
    const h = rows.findIndex((r) => r[0] === 'Transaction creation date');
    const changed = rows.map((r) => [...r]);
    changed[h + 1]![37] = 'something else';
    changed[h + 7]![5] = 'Someone Else';
    changed.splice(h + 6, 1); // drop the store subscription row
    const text = changed
      .map((r) => r.map((c) => `"${c.replace(/"/g, '""')}"`).join(','))
      .join('\n');
    const res = comparePayoutReports(text, report.csv);
    expect(res.extra).toHaveLength(1);
    expect(res.columnDiffs.map((d) => d.column).sort()).toEqual(['Buyer name', 'Reference ID']);
    const buyer = res.columnDiffs.find((d) => d.column === 'Buyer name')!;
    expect(buyer.examples.join()).not.toContain('Someone');
  });
});
