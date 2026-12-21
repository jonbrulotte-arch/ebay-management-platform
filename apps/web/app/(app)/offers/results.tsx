import {
  OFFER_WINDOW_HOURS,
  offerPrice,
  offerResultsByDiscount,
  recentOfferSales,
} from '@emp/offers';
import { EmptyRow, Table, Td, Th, Tr } from '@/components/page';
import { Badge } from '@/components/ui/badge';
import { db } from '@/lib/server';
import { formatDateTime } from '@/lib/utils';

const money = (n: number | string | null) =>
  n === null ? '—' : Number(n).toLocaleString('en-US', { style: 'currency', currency: 'USD' });
const pct = (a: number, b: number) => (b ? `${((100 * a) / b).toFixed(1)}%` : '—');

/** Send Offers → Results: what the offers sold, by discount, and the matched sales. */
export async function OfferResults() {
  const [byDiscount, sales] = await Promise.all([
    offerResultsByDiscount(db()),
    recentOfferSales(db()),
  ]);
  return (
    <div className="space-y-6">
      <p className="text-sm text-gray-500">
        eBay doesn’t report whether a buyer took an offer, so a sale counts as an offer sale when
        the listing sold within {OFFER_WINDOW_HOURS} hours after the offer at or below the offer
        price. Sales in that window at a higher price are shown apart. Matched daily; offers sent in
        the last 90 days.
      </p>
      <Table>
        <thead>
          <tr>
            <Th>Discount</Th>
            <Th className="text-right">Offers sent</Th>
            <Th className="text-right">Buyers reached</Th>
            <Th className="text-right">Offer sales</Th>
            <Th className="text-right">Per buyer</Th>
            <Th className="text-right">Units</Th>
            <Th className="text-right">Revenue</Th>
            <Th className="text-right">Other sales in window</Th>
          </tr>
        </thead>
        <tbody>
          {byDiscount.length ? (
            byDiscount.map((r) => (
              <Tr key={r.discountPercent}>
                <Td>{r.discountPercent}% off</Td>
                <Td className="text-right">{r.offers}</Td>
                <Td className="text-right">{r.buyers}</Td>
                <Td className="text-right font-medium">{r.offerSales}</Td>
                <Td className="text-right">{pct(r.offerSales, r.buyers)}</Td>
                <Td className="text-right">{r.units}</Td>
                <Td className="text-right">{money(r.revenue)}</Td>
                <Td className="text-right text-gray-500">{r.otherSales}</Td>
              </Tr>
            ))
          ) : (
            <EmptyRow cols={8}>No offers sent in the last 90 days.</EmptyRow>
          )}
        </tbody>
      </Table>

      <h2 className="text-lg font-semibold text-gray-900">Matched sales</h2>
      <Table>
        <thead>
          <tr>
            <Th>Sold</Th>
            <Th>Listing</Th>
            <Th>SKU</Th>
            <Th>Offer sent</Th>
            <Th className="text-right">Offer price</Th>
            <Th className="text-right">Sold at</Th>
            <Th className="text-right">Qty</Th>
            <Th>Match</Th>
          </tr>
        </thead>
        <tbody>
          {sales.length ? (
            sales.map(({ sale, sku, title, listPrice, discountPercent, sentAt }) => (
              <Tr key={sale.lineItemId}>
                <Td className="whitespace-nowrap">{formatDateTime(sale.soldAt)}</Td>
                <Td className="min-w-64">
                  <a
                    href={`https://www.ebay.com/itm/${sale.listingId}`}
                    target="_blank"
                    rel="noreferrer"
                    className="text-blue-600 hover:underline"
                  >
                    {title ?? sale.listingId}
                  </a>
                  <div className="text-xs text-gray-500">Order {sale.orderId}</div>
                </Td>
                <Td>{sku ?? '—'}</Td>
                <Td className="whitespace-nowrap">
                  {formatDateTime(sentAt)}
                  <div className="text-xs text-gray-500">{Number(discountPercent)}% off</div>
                </Td>
                <Td className="text-right">
                  {money(
                    offerPrice({
                      price: listPrice === null ? null : Number(listPrice),
                      discountPercent: Number(discountPercent),
                    }),
                  )}
                </Td>
                <Td className="text-right">{money(sale.unitPrice)}</Td>
                <Td className="text-right">{sale.quantity}</Td>
                <Td>
                  {sale.match === 'offer' ? (
                    <Badge variant="success">Offer sale</Badge>
                  ) : (
                    <Badge variant="secondary">Higher price</Badge>
                  )}
                </Td>
              </Tr>
            ))
          ) : (
            <EmptyRow cols={8}>No sales matched to offers yet.</EmptyRow>
          )}
        </tbody>
      </Table>
    </div>
  );
}
