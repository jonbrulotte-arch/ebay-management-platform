/**
 * Browse API: other sellers' live listings for a product, by GTIN (UPC/EAN). Uses an application
 * token (client credentials), not the seller's token.
 */
import type { EbayOAuth } from './oauth';
import type { EbayRestClient } from './rest';

export interface MarketListing {
  itemId: string;
  title: string;
  price: number;
  /** Cheapest shipping option, 0 for free; null when eBay gives none (e.g. calculated). */
  shipping: number | null;
  currency: string;
  seller: string | null;
  condition: string | null;
  url: string | null;
}

type J = Record<string, unknown>;
const num = (v: unknown) => {
  const n = Number((v as J | undefined)?.value);
  return Number.isFinite(n) ? n : null;
};

/** Exported for tests. */
export function parseItemSummaries(body: unknown): MarketListing[] {
  const items = ((body as J | null)?.itemSummaries as J[] | undefined) ?? [];
  const out: MarketListing[] = [];
  for (const it of items) {
    const price = num(it.price);
    if (price === null) continue;
    const ship = ((it.shippingOptions as J[] | undefined) ?? [])
      .map((o) => num(o.shippingCost))
      .filter((n): n is number => n !== null);
    const legacy = it.legacyItemId ?? String(it.itemId ?? '').split('|')[1];
    out.push({
      itemId: String(legacy ?? it.itemId ?? ''),
      title: String(it.title ?? ''),
      price,
      shipping: ship.length ? Math.min(...ship) : null,
      currency: String((it.price as J).currency ?? 'USD'),
      seller:
        typeof (it.seller as J | undefined)?.username === 'string'
          ? ((it.seller as J).username as string)
          : null,
      condition: typeof it.condition === 'string' ? it.condition : null,
      url: typeof it.itemWebUrl === 'string' ? it.itemWebUrl : null,
    });
  }
  return out;
}

export class BrowseClient {
  constructor(private readonly rest: EbayRestClient) {}

  /** New, fixed-price US listings for a GTIN, cheapest first (up to 50). */
  async searchByGtin(gtin: string, limit = 50): Promise<MarketListing[]> {
    const body = await this.rest.getOptional('api', '/buy/browse/v1/item_summary/search', {
      gtin,
      filter: 'buyingOptions:{FIXED_PRICE},conditions:{NEW},deliveryCountry:US',
      sort: 'price',
      limit: String(limit),
    });
    return parseItemSummaries(body);
  }
}

/** An application token that is reused until a minute before it expires. */
export function cachedApplicationToken(oauth: Pick<EbayOAuth, 'applicationToken'>) {
  let cached: { token: string; until: number } | null = null;
  return async () => {
    if (cached && cached.until > Date.now()) return cached.token;
    const t = await oauth.applicationToken();
    cached = { token: t.accessToken, until: t.expiresAt.getTime() - 60_000 };
    return cached.token;
  };
}
