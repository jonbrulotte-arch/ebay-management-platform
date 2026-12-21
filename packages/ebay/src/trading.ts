import { XMLParser } from 'fast-xml-parser';
import type { LiveListing } from '@emp/core';
import { ebayHosts, type EbayEnv } from './environment';
import { itemXml, type ListingDraft } from './listing';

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

import { xmlEscape } from './xml';
export { xmlEscape };

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  parseTagValue: false, // keep IDs as strings (item IDs exceed safe precision in some tools)
  isArray: (name, jpath) =>
    [
      'GetMyeBaySellingResponse.ActiveList.ItemArray.Item',
      'GetMyeBaySellingResponse.ActiveList.ItemArray.Item.Variations.Variation',
      'GetItemResponse.Item.ItemSpecifics.NameValueList',
      'GetItemResponse.Item.ItemSpecifics.NameValueList.Value',
      'GetItemResponse.Item.PictureDetails.PictureURL',
      'GetItemResponse.Item.Variations.VariationSpecificsSet.NameValueList',
      'GetItemResponse.Item.Variations.VariationSpecificsSet.NameValueList.Value',
      'GetSellerListResponse.ItemArray.Item',
      'EndItemsResponse.EndItemResponseContainer',
    ].includes(String(jpath)) ||
    name === 'Errors' ||
    /Response\.Fees\.Fee$/.test(String(jpath)),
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
  async call(
    callName: string,
    innerXml: string,
    opts: { allowPartial?: boolean } = {},
  ): Promise<Xml> {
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
    if (ack === 'Failure' || (ack === 'PartialFailure' && !opts.allowPartial)) {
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

  /** Check a listing with eBay without creating it. Throws TradingApiError if eBay rejects it. */
  async verifyAddFixedPriceItem(draft: ListingDraft): Promise<PublishResult> {
    return publishResult(await this.call('VerifyAddFixedPriceItem', itemXml(draft)));
  }

  /** Create the listing. Throws TradingApiError if eBay rejects it. */
  async addFixedPriceItem(draft: ListingDraft): Promise<PublishResult & { itemId: string }> {
    const result = publishResult(await this.call('AddFixedPriceItem', itemXml(draft)));
    if (!result.itemId)
      throw new TradingApiError('AddFixedPriceItem returned no ItemID', 'AddFixedPriceItem', []);
    return { ...result, itemId: result.itemId };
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
  /** One listing with its item specifics, photos, watch count and product IDs (GetItem). */
  async getItemDetail(itemId: string): Promise<ItemDetail> {
    const root = await this.call(
      'GetItem',
      `<ItemID>${xmlEscape(itemId)}</ItemID><DetailLevel>ReturnAll</DetailLevel>` +
        `<IncludeItemSpecifics>true</IncludeItemSpecifics><IncludeWatchCount>true</IncludeWatchCount>` +
        `<OutputSelector>Item.ItemID</OutputSelector><OutputSelector>Item.SKU</OutputSelector>` +
        `<OutputSelector>Item.ItemSpecifics</OutputSelector><OutputSelector>Item.Variations.VariationSpecificsSet</OutputSelector><OutputSelector>Item.PictureDetails</OutputSelector>` +
        `<OutputSelector>Item.WatchCount</OutputSelector><OutputSelector>Item.ProductListingDetails</OutputSelector>` +
        `<OutputSelector>Item.PrimaryCategory</OutputSelector><OutputSelector>Item.ConditionID</OutputSelector>` +
        `<OutputSelector>Item.SellingStatus.ListingStatus</OutputSelector><OutputSelector>Item.Title</OutputSelector>`,
    );
    return parseItemDetail(root);
  }

  /** Listings eBay ended for a policy violation, ending in [from, to) (under 120 days). */
  async getAdminEndedListings(from: Date, to: Date): Promise<AdminEndedListing[]> {
    const out: AdminEndedListing[] = [];
    for (let page = 1; ; page++) {
      const root = await this.call(
        'GetSellerList',
        `<AdminEndedItemsOnly>true</AdminEndedItemsOnly>` +
          `<EndTimeFrom>${from.toISOString()}</EndTimeFrom><EndTimeTo>${to.toISOString()}</EndTimeTo>` +
          `<DetailLevel>ReturnAll</DetailLevel>` +
          `<Pagination><EntriesPerPage>100</EntriesPerPage><PageNumber>${page}</PageNumber></Pagination>`,
      );
      const items = ((root.ItemArray as Xml | undefined)?.Item as Xml[] | undefined) ?? [];
      for (const item of items) {
        const v = (item.ItemPolicyViolation as Xml | undefined) ?? {};
        out.push({
          itemId: String(item.ItemID),
          sku: text(item.SKU),
          title: text(item.Title) ?? '',
          endTime: text((item.ListingDetails as Xml | undefined)?.EndTime),
          policyId: text(v.PolicyID),
          policyText: text(v.PolicyText),
        });
      }
      const pages = Number(
        text((root.PaginationResult as Xml | undefined)?.TotalNumberOfPages) ?? 1,
      );
      if (page >= pages || !items.length) return out;
    }
  }

  /** End up to 10 listings early in one call; each comes back ended or with eBay's reason. */
  async endItems(items: { itemId: string; reason: EndReason }[]): Promise<EndItemResult[]> {
    if (items.length > 10) throw new Error('EndItems takes at most 10 listings per call.');
    if (!items.length) return [];
    const root = await this.call(
      'EndItems',
      items
        .map(
          (it, i) =>
            `<EndItemRequestContainer><MessageID>${i}</MessageID><ItemID>${xmlEscape(it.itemId)}</ItemID>` +
            `<EndingReason>${it.reason}</EndingReason></EndItemRequestContainer>`,
        )
        .join(''),
      { allowPartial: true },
    );
    return parseEndItems(
      root,
      items.map((i) => i.itemId),
    );
  }
}

/** Reasons a seller may give for ending a listing early. */
export type EndReason = 'NotAvailable' | 'Incorrect' | 'LostOrBroken' | 'OtherListingError';

export interface EndItemResult {
  itemId: string;
  ended: boolean;
  endTime: string | null;
  error: string | null;
}

/** Exported for tests. */
export function parseEndItems(root: Xml, itemIds: string[]): EndItemResult[] {
  const containers = (root.EndItemResponseContainer as Xml[] | undefined) ?? [];
  const byIndex = new Map<number, Xml>();
  containers.forEach((c, i) => {
    const corr = Number(text(c.CorrelationID));
    byIndex.set(Number.isInteger(corr) ? corr : i, c);
  });
  return itemIds.map((itemId, i) => {
    const c = byIndex.get(i);
    const errors = ((c?.Errors as Xml[] | undefined) ?? []).filter(
      (e) => String(e.SeverityCode ?? '') !== 'Warning',
    );
    const endTime = c ? text(c.EndTime) : null;
    // eBay error 1047 means the listing has already ended: treat it as done.
    const alreadyEnded = errors.length > 0 && errors.every((e) => String(e.ErrorCode) === '1047');
    return {
      itemId,
      ended: !!c && (errors.length === 0 || alreadyEnded),
      endTime,
      error:
        errors.length && !alreadyEnded
          ? errors
              .map(
                (e) =>
                  `[${String(e.ErrorCode ?? '')}] ${String(e.LongMessage ?? e.ShortMessage ?? '')}`,
              )
              .join('; ')
          : c
            ? null
            : 'No response from eBay for this listing',
    };
  });
}

export interface ItemDetail {
  itemId: string;
  sku: string | null;
  title: string | null;
  categoryId: string | null;
  conditionId: string | null;
  listingStatus: string | null;
  /** Item specific name → values. */
  specifics: Record<string, string[]>;
  pictureCount: number;
  watchCount: number;
  upc: string | null;
  ean: string | null;
  mpn: string | null;
  brand: string | null;
}

export interface AdminEndedListing {
  itemId: string;
  sku: string | null;
  title: string;
  endTime: string | null;
  policyId: string | null;
  policyText: string | null;
}

/** eBay puts "Does not apply" (or similar) where a listing has no UPC. */
const realCode = (v: string | null) => (v && /^\d{8,14}$/.test(v.trim()) ? v.trim() : null);

/** Exported for tests. */
export function parseItemDetail(root: Xml): ItemDetail {
  const item = (root.Item as Xml | undefined) ?? {};
  const specifics: Record<string, string[]> = {};
  for (const nv of ((item.ItemSpecifics as Xml | undefined)?.NameValueList as Xml[] | undefined) ??
    []) {
    const name = text(nv.Name);
    if (!name) continue;
    specifics[name] = ((nv.Value as unknown[] | undefined) ?? [])
      .map((v) => text(v))
      .filter((v): v is string => !!v);
  }
  // A variation listing sets its varying specifics (Size, Color…) per variation instead.
  const varSet = ((item.Variations as Xml | undefined)?.VariationSpecificsSet as Xml | undefined)
    ?.NameValueList as Xml[] | undefined;
  for (const nv of varSet ?? []) {
    const name = text(nv.Name);
    if (!name || specifics[name]) continue;
    specifics[name] = ((nv.Value as unknown[] | undefined) ?? [])
      .map((v) => text(v))
      .filter((v): v is string => !!v);
  }
  const pics =
    ((item.PictureDetails as Xml | undefined)?.PictureURL as unknown[] | undefined) ?? [];
  const pld = (item.ProductListingDetails as Xml | undefined) ?? {};
  const bm = (pld.BrandMPN as Xml | undefined) ?? {};
  const specific = (n: string) => specifics[n]?.[0] ?? null;
  return {
    itemId: String(item.ItemID ?? ''),
    sku: text(item.SKU),
    title: text(item.Title),
    categoryId: text((item.PrimaryCategory as Xml | undefined)?.CategoryID),
    conditionId: text(item.ConditionID),
    listingStatus: text((item.SellingStatus as Xml | undefined)?.ListingStatus),
    specifics,
    pictureCount: pics.filter((p) => text(p)).length,
    watchCount: Number(text(item.WatchCount) ?? 0) || 0,
    upc: realCode(text(pld.UPC)) ?? realCode(specific('UPC')),
    ean: realCode(text(pld.EAN)) ?? realCode(specific('EAN')),
    mpn: text(bm.MPN) ?? specific('Manufacturer Part Number') ?? specific('MPN'),
    brand: text(bm.Brand) ?? specific('Brand'),
  };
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

export interface PublishResult {
  /** Set by AddFixedPriceItem; VerifyAddFixedPriceItem returns no item ID. */
  itemId: string | null;
  /** Insertion and upgrade fees that are not zero, e.g. { ListingFee: 0.35 }. */
  fees: Record<string, number>;
  /** eBay warnings (the listing was accepted anyway). */
  warnings: string[];
}

/** Read item ID, fees and warnings from an (Verify)AddFixedPriceItem response. Exported for tests. */
export function publishResult(root: Xml): PublishResult {
  const fees: Record<string, number> = {};
  for (const fee of ((root.Fees as Xml | undefined)?.Fee as Xml[] | undefined) ?? []) {
    const amount = Number(text(fee.Fee));
    const name = text(fee.Name);
    if (name && Number.isFinite(amount) && amount !== 0) fees[name] = amount;
  }
  const warnings = ((root.Errors as Xml[] | undefined) ?? [])
    .filter((e) => String(e.SeverityCode ?? '') === 'Warning')
    .map((e) => `[${String(e.ErrorCode ?? '')}] ${String(e.LongMessage ?? e.ShortMessage ?? '')}`);
  return { itemId: text(root.ItemID), fees, warnings };
}
