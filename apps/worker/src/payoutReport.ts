/**
 * Payout report command line.
 *
 *   tsx src/payoutReport.ts --list                         recent payouts
 *   tsx src/payoutReport.ts --payout <id> --compare <csv>  check against eBay's own export
 *   tsx src/payoutReport.ts --payout <id> --out <dir>      write the CSV to a folder
 *   tsx src/payoutReport.ts --payout <id> --send [--to a@x.com]   email it now
 *   tsx src/payoutReport.ts --send-unsent                  what the Tuesday job does
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import {
  buildPayoutReport,
  comparePayoutReports,
  formatCompareResult,
  PAYOUT_REPORT_COLUMNS,
  reportDataRows,
  transactionOrderId,
} from '@emp/ebay';
import { parseRecipients } from '@emp/mail';
import { generatePayoutReport, sendPayoutReports } from '@emp/payouts';
import { createContext } from './context';

const { values: args } = parseArgs({
  options: {
    list: { type: 'boolean' },
    payout: { type: 'string' },
    compare: { type: 'string' },
    out: { type: 'string' },
    send: { type: 'boolean' },
    'send-unsent': { type: 'boolean' },
    to: { type: 'string' },
    tz: { type: 'string' },
  },
});

const ctx = createContext();
try {
  const deps = { ...ctx.payoutDeps(), ...(args.tz ? { timeZone: args.tz } : {}) };
  const to = args.to ? parseRecipients(args.to).valid : undefined;

  if (args.list) {
    const now = new Date();
    const payouts = await deps.finances.getPayouts(new Date(now.getTime() - 60 * 86_400_000), now);
    for (const p of payouts) {
      console.log(
        [
          p.payoutDate.slice(0, 10),
          p.payoutId,
          p.payoutStatus,
          `${p.amount.value} ${p.amount.currency}`,
          `${p.transactionCount ?? '?'} txns`,
        ].join('  '),
      );
    }
  } else if (args['send-unsent']) {
    const r = await sendPayoutReports(
      { ...deps, mailer: ctx.mailer() },
      { trigger: 'manual', recipients: to },
    );
    console.log(
      r.status,
      r.reports.map((x) => x.fileName).join(', '),
      '->',
      r.recipients.join(', '),
    );
  } else if (args.payout) {
    const report = await generatePayoutReport(deps, args.payout);
    console.log(
      `Payout ${report.payout.payoutId}: ${report.transactionCount} transactions, ${report.rowCount} rows`,
    );
    if (report.unmappedFeeTypes.length) {
      console.log(`Fee types with no report column: ${report.unmappedFeeTypes.join(', ')}`);
    }
    if (args.compare) {
      const ebayCsv = await readFile(args.compare, 'utf8');
      const result = comparePayoutReports(ebayCsv, report.csv);
      console.log(formatCompareResult(result));
      if (!result.orderMatches) {
        const apiOrder = await generatePayoutReport(deps, args.payout, { order: 'api' });
        const alt = comparePayoutReports(ebayCsv, apiOrder.csv);
        console.log(
          `\nRow order using eBay's API order instead of newest-first: ${alt.orderMatches ? 'IDENTICAL' : 'also different'}` +
            (alt.firstOrderDifference
              ? ` (first difference at row ${alt.firstOrderDifference.index})`
              : ''),
        );
      }
      if (!result.orderMatches)
        await printOrderDebug(deps, args.payout, ebayCsv, result.matchIndex);
      await printSellerTaxDebug(deps, args.payout, ebayCsv);
      await printBuyerNameDebug(deps, args.payout, ebayCsv, result.matchIndex);
      console.log('\nTransaction shapes from eBay (no buyer details):');
      for (const line of await describeTransactions(deps, args.payout)) console.log(`  ${line}`);
    }
    if (args.out) {
      await mkdir(args.out, { recursive: true });
      await writeFile(join(args.out, report.fileName), report.csv);
      console.log(`Wrote ${join(args.out, report.fileName)}`);
    }
    if (args.send) {
      const r = await sendPayoutReports(
        { ...deps, mailer: ctx.mailer() },
        { trigger: 'manual', payoutIds: [args.payout], recipients: to },
      );
      console.log(r.status, '->', r.recipients.join(', '));
    }
  } else {
    console.log('Usage: see the comment at the top of src/payoutReport.ts');
  }
} finally {
  await ctx.close();
}

/** Counts of transaction type / fee type / reference types / memo, for fixing the mapping. */
async function describeTransactions(deps: ReturnType<typeof ctx.payoutDeps>, payoutId: string) {
  const txns = await deps.finances.getPayoutTransactions(payoutId);
  const counts = new Map<string, number>();
  for (const t of txns) {
    const key = [
      t.transactionType,
      t.bookingEntry,
      t.feeType ?? '-',
      (t.references ?? [])
        .map((r) => r.referenceType)
        .sort()
        .join('+') || '-',
      `lines=${t.orderLineItems?.length ?? 0}`,
      `fees=${[...new Set((t.orderLineItems ?? []).flatMap((l) => (l.marketplaceFees ?? []).map((f) => f.feeType)))].sort().join('+') || '-'}`,
      `tax=${t.ebayCollectedTaxAmount ? 'y' : 'n'}`,
      t.transactionType === 'SALE' ? '' : `memo=${JSON.stringify(t.transactionMemo ?? null)}`,
      t.transactionType === 'SALE' ? '' : `id=${t.transactionId.replace(/\d/g, '9')}`,
    ].join(' ');
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const lines = [...counts].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${n} × ${k}`);

  // Order-level shapes for the remaining columns (seller tax, international, discounts).
  const orderIds = [...new Set(txns.map(transactionOrderId).filter((x): x is string => !!x))];
  const orders = await deps.fulfillment.getOrders(orderIds);
  const oc = new Map<string, number>();
  const bump = (k: string) => oc.set(k, (oc.get(k) ?? 0) + 1);
  for (const o of orders) {
    const fsi = o.fulfillmentStartInstructions?.[0];
    if (fsi?.finalDestinationAddress) {
      bump(
        `international order: finalDestination country=${fsi.finalDestinationAddress.countryCode ?? '-'} ` +
          `state=${fsi.finalDestinationAddress.stateOrProvince ? 'y' : 'n'} ` +
          `shipTo name ${fsi.shippingStep?.shipTo?.fullName === o.buyer?.buyerRegistrationAddress?.fullName ? '=' : '≠'} registration name`,
      );
    }
    for (const li of o.lineItems ?? []) {
      if (li.taxes?.length) {
        bump(
          `line with seller taxes: ${li.taxes.map((x) => `${x.taxType ?? '?'}=${x.amount?.value ?? '?'}`).join('+')} ` +
            `(order ${o.orderId})`,
        );
      }
      if (li.appliedPromotions?.length) bump('line with appliedPromotions');
      if (li.discountedLineItemCost) bump('line with discountedLineItemCost');
    }
  }
  let subs: string;
  try {
    const list = (await deps.account?.subscriptions()) ?? [];
    subs = list.map((x) => `${x.subscriptionType}=${x.subscriptionLevel}`).join(', ') || '(none)';
  } catch (err) {
    subs = `lookup failed: ${err instanceof Error ? err.message.slice(0, 200) : String(err)}`;
  }
  return [
    ...lines,
    '',
    ...[...oc].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${n} × ${k}`),
    '',
    `Store subscription (Account API): ${subs}`,
  ];
}

/** eBay's first rows next to the API transaction (ID, time) behind each, to work out eBay's sort. */
async function printOrderDebug(
  deps: ReturnType<typeof ctx.payoutDeps>,
  payoutId: string,
  ebayCsv: string,
  matchIndex: number[],
) {
  const payout = await deps.finances.getPayout(payoutId);
  const txns = await deps.finances.getPayoutTransactions(payoutId);
  const orders = await deps.fulfillment.getOrders(
    txns.map(transactionOrderId).filter((x): x is string => !!x),
  );
  const ours = buildPayoutReport({
    payout,
    sellerUsername: '-',
    transactions: txns,
    orders,
    timeZone: deps.timeZone,
  });
  const apiPos = new Map(txns.map((t, i) => [t.transactionId, i]));
  const ebayRows = reportDataRows(ebayCsv);
  console.log(
    '\nRow order detail (eBay row → our row; API position, transaction time, transaction ID):',
  );
  for (let i = 0; i < Math.min(30, ebayRows.length); i++) {
    const j = matchIndex[i]!;
    const src = j >= 0 ? ours.rowSources[j] : undefined;
    console.log(
      `  ${String(i + 1).padStart(3)} → ${j >= 0 ? String(j + 1).padStart(3) : '  ?'}  ${ebayRows[i]![1]!.padEnd(9)} ` +
        `api#${src ? apiPos.get(src.transactionId) : '?'}  ${src?.transactionDate ?? '?'}  ${src?.transactionId ?? '?'}`,
    );
  }
}

/** For every order with seller taxes: eBay's printed values next to the API fields (no buyer data). */
async function printSellerTaxDebug(
  deps: ReturnType<typeof ctx.payoutDeps>,
  payoutId: string,
  ebayCsv: string,
) {
  const txns = await deps.finances.getPayoutTransactions(payoutId);
  const orders = await deps.fulfillment.getOrders(
    txns.map(transactionOrderId).filter((x): x is string => !!x),
  );
  const ebayRows = reportDataRows(ebayCsv);
  const C = (name: (typeof PAYOUT_REPORT_COLUMNS)[number]) => PAYOUT_REPORT_COLUMNS.indexOf(name);
  console.log('\nSeller tax detail:');
  for (const o of orders) {
    for (const li of o.lineItems ?? []) {
      if (!li.taxes?.length) continue;
      const sale = txns.find((t) => t.orderId === o.orderId && t.transactionType === 'SALE');
      const printed = ebayRows
        .filter((r) => r[C('Order number')] === o.orderId && r[C('Type')] === 'Order')
        .map((r) => `seller=${r[C('Seller collected tax')]} ebay=${r[C('eBay collected tax')]}`);
      console.log(
        `  order ${o.orderId}: taxes=${JSON.stringify(li.taxes)} ` +
          `ebayCollectAndRemit=${JSON.stringify(li.ebayCollectAndRemitTaxes ?? null)} ` +
          `saleInPayout=${sale ? 'y' : 'n'} ebayTaxOnSale=${sale?.ebayCollectedTaxAmount?.value ?? '-'} ` +
          `state=${o.fulfillmentStartInstructions?.[0]?.shippingStep?.shipTo?.contactAddress?.stateOrProvince ?? '-'} ` +
          `eBay printed: ${printed.join(' | ') || '(no order row)'}`,
      );
    }
  }
}

/**
 * For rows where eBay's buyer name differs from ours: which order field eBay's value equals.
 * Prints only labels and counts, never the names.
 */
async function printBuyerNameDebug(
  deps: ReturnType<typeof ctx.payoutDeps>,
  payoutId: string,
  ebayCsv: string,
  matchIndex: number[],
) {
  const payout = await deps.finances.getPayout(payoutId);
  const txns = await deps.finances.getPayoutTransactions(payoutId);
  const orders = await deps.fulfillment.getOrders(
    txns.map(transactionOrderId).filter((x): x is string => !!x),
  );
  const byId = new Map(orders.map((o) => [o.orderId, o]));
  const ours = buildPayoutReport({
    payout,
    sellerUsername: '-',
    transactions: txns,
    orders,
    timeZone: deps.timeZone,
  });
  const C = (name: (typeof PAYOUT_REPORT_COLUMNS)[number]) => PAYOUT_REPORT_COLUMNS.indexOf(name);
  const norm = (s: string | undefined) => (s ?? '').trim().toLowerCase();
  const counts = new Map<string, number>();
  reportDataRows(ebayCsv).forEach((e, i) => {
    const j = matchIndex[i]!;
    if (j < 0 || e[C('Buyer name')] === ours.rows[j]![C('Buyer name')]) return;
    const o = byId.get(e[C('Order number')]!);
    const fsi = o?.fulfillmentStartInstructions?.[0];
    const candidates: [string, string | undefined][] = [
      ['shipTo.fullName', fsi?.shippingStep?.shipTo?.fullName],
      ['registration.fullName', o?.buyer?.buyerRegistrationAddress?.fullName],
      ['username', o?.buyer?.username],
    ];
    const v = norm(e[C('Buyer name')]);
    const hit =
      candidates
        .filter(([, c]) => c && norm(c) === v)
        .map(([k]) => k)
        .join('/') ||
      (candidates.some(([, c]) => c && (norm(c).includes(v) || v.includes(norm(c))))
        ? 'partial match'
        : 'none');
    const key = `${e[C('Type')]} ${fsi?.finalDestinationAddress ? 'international' : 'domestic'} order: eBay name = ${hit}; registration ${
      candidates[1]![1] ? 'present' : 'missing'
    }; shipTo ${candidates[0]![1] === candidates[1]![1] ? '=' : '≠'} registration`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  });
  console.log('\nBuyer name differences (which field eBay used; names not shown):');
  if (!counts.size) console.log('  none');
  for (const [k, n] of counts) console.log(`  ${n} × ${k}`);
}
