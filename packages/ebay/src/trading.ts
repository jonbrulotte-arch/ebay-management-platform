import { XMLParser } from 'fast-xml-parser';
import type { LiveListing } from '@emp/core';
import { ebayHosts, type EbayEnv } from './environment';

/** Trading API compatibility level; bump deliberately after reading eBay's release notes. */
export const TRADING_COMPAT_LEVEL = '1349';
const SITE_ID_US = '0';

export class TradingApiError extends Error {
  constructor(
    message: string,
    readonly callName: string,
    readonly errors: { code: string; message: string; severity: string }[],
  ) {
    super(message);
    this.name = 'TradingApiError';
  }
}

export function xmlEscape(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  parseTagValue: false, // keep IDs as strings (item IDs exceed safe precision in some tools)
  isArray: (name, jpath) =>
    [
      'GetMyeBaySellingResponse.ActiveList.ItemArray.Item',
      'GetMyeBaySellingResponse.ActiveList.ItemArray.Item.Variations.Variation',
    ].includes(String(jpath)) || name === 'Errors',
});

type Xml = Record<string, unknown>;

export interface TradingClientOptions {
  env: EbayEnv;
  getAccessToken: () => Promise<string>;
  fetch?: typeof fetch;
  siteId?: string;
}

export class TradingClient {
  private readonly f: typeof fetch;
  constructor(private readonly opts: TradingClientOptions) {
    this.f = opts.fetch ?? fetch;
  }

  /** Call a Trading API verb. `innerXml` is the request body inside <{callName}Request>. */
  async call(callName: string, innerXml: string): Promise<Xml> {
    const token = await this.opts.getAccessToken();
    const body =
      `<?xml version="1.0" encoding="utf-8"?>` +
      `<${callName}Request xmlns="urn:ebay:apis:eBLBaseComponents">` +
      `<ErrorLanguage>en_US</ErrorLanguage><WarningLevel>High</WarningLevel>${innerXml}` +
      `</${callName}Request>`;
    const res = await this.f(`${ebayHosts(this.opts.env).api}/ws/api.dll`, {
      method: 'POST',
      headers: {
        'Content-Type': 'text/xml',
        'X-EBAY-API-CALL-NAME': callName,
        'X-EBAY-API-SITEID': this.opts.siteId ?? SITE_ID_US,
        'X-EBAY-API-COMPATIBILITY-LEVEL': TRADING_COMPAT_LEVEL,
        'X-EBAY-API-IAF-TOKEN': token,
      },
      body,
    });
    const text = await res.text();
    const parsed = parser.parse(text) as Xml;
    const root = parsed[`${callName}Response`] as Xml | undefined;
    if (!root) {
      throw new TradingApiError(
        `Unexpected ${callName} response (HTTP ${res.status})`,
        callName,
        [],
      );
    }
    const ack = String(root.Ack ?? '');
    if (ack === 'Failure' || ack === 'PartialFailure') {
      const errors = ((root.Errors as Xml[] | undefined) ?? []).map((e) => ({
        code: String(e.ErrorCode ?? ''),
        message: String(e.LongMessage ?? e.ShortMessage ?? ''),
        severity: String(e.SeverityCode ?? ''),
      }));
      throw new TradingApiError(
        `${callName} failed: ${errors.map((e) => `[${e.code}] ${e.message}`).join('; ')}`,
        callName,
        errors,
      );
    }
    return root;
  }

  /** All active listings via GetMyeBaySelling (200 per page; ~12 calls for 2,300 listings). */
  async getActiveListings(): Promise<LiveListing[]> {
    const out: LiveListing[] = [];
    for (let page = 1; ; page++) {
      const root = await this.call(
        'GetMyeBaySelling',
        `<ActiveList><Include>true</Include><IncludeNotes>false</IncludeNotes>` +
          `<Pagination><EntriesPerPage>200</EntriesPerPage><PageNumber>${page}</PageNumber></Pagination>` +
          `</ActiveList><DetailLevel>ReturnAll</DetailLevel>`,
      );
      const { listings, totalPages } = parseActiveList(root);
      out.push(...listings);
      if (page >= totalPages || listings.length === 0) return out;
    }
  }
}

function text(v: unknown): string | null {
  if (v === undefined || v === null) return null;
  if (typeof v === 'object') {
    const t = (v as Xml)['#text'];
    return t === undefined ? null : String(t);
  }
  const s = String(v).trim();
  return s === '' ? null : s;
}

/** Parse a GetMyeBaySellingResponse root into LiveListings. Exported for tests. */
export function parseActiveList(root: Xml): { listings: LiveListing[]; totalPages: number } {
  const active = root.ActiveList as Xml | undefined;
  if (!active) return { listings: [], totalPages: 0 };
  const items = ((active.ItemArray as Xml | undefined)?.Item as Xml[] | undefined) ?? [];
  const totalPages = Number(
    ((active.PaginationResult as Xml | undefined)?.TotalNumberOfPages as string | undefined) ?? 1,
  );
  const listings = items.map((item): LiveListing => {
    const selling = (item.SellingStatus as Xml | undefined) ?? {};
    const price = (selling.CurrentPrice ?? item.BuyItNowPrice) as Xml | string | undefined;
    const priceText = text(price);
    const variations = ((item.Variations as Xml | undefined)?.Variation as Xml[] | undefined) ?? [];
    return {
      itemId: String(item.ItemID),
      sku: text(item.SKU),
      variationSkus: variations.map((v) => text(v.SKU)).filter((s): s is string => !!s),
      title: text(item.Title) ?? '',
      price: priceText === null ? null : Number(priceText),
      currency: typeof price === 'object' ? (text(price['@_currencyID']) ?? null) : null,
      quantityAvailable:
        text(item.QuantityAvailable) === null ? null : Number(text(item.QuantityAvailable)),
      categoryId: text((item.PrimaryCategory as Xml | undefined)?.CategoryID),
    };
  });
  return { listings, totalPages: Number.isFinite(totalPages) ? totalPages : 1 };
}
