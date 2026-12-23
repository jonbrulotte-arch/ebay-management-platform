import { xmlEscape } from './xml';

/**
 * A fixed-price listing ready to send to the Trading API (AddFixedPriceItem). Built by
 * @emp/onboarding from Salsify data; this module only turns it into XML and checks eBay's hard limits.
 */
export interface ListingDraft {
  /** SKU of a single-item listing. Omit for a variation listing (each variation has its own). */
  sku?: string | null;
  title: string;
  descriptionHtml: string;
  categoryId: string;
  /** "eBayMotors" for a category in eBay Motors: listed through the eBay Motors site. */
  site?: 'US' | 'eBayMotors';
  /** 1000 = New. */
  conditionId: number;
  currency: 'USD';
  /** Single-item listings only. */
  price?: number;
  /** Single-item listings only. Set at creation only: the inventory feed owns quantity after that. */
  quantity?: number;
  pictureUrls: string[];
  /** Item specifics: name → values. Brand and MPN belong here too. */
  itemSpecifics: Record<string, string[]>;
  /** Product identifiers of a single-item listing. */
  upc?: string | null;
  sellerProfiles: { shippingProfileId: string; returnProfileId: string; paymentProfileId: string };
  location: { postalCode: string; country: string; location?: string };
  variations?: VariationSet;
  /**
   * 32 hex characters. eBay refuses a second AddFixedPriceItem with the same UUID, so a retry after
   * a lost response cannot create a duplicate listing.
   */
  uuid?: string;
}

export interface VariationSet {
  /** Variation axes in display order, e.g. [{ name: 'Size', values: ['S', 'M', 'L'] }]. */
  axes: { name: string; values: string[] }[];
  items: ListingVariation[];
  /** Pictures per value of one axis (usually Color). */
  pictures?: { axis: string; byValue: Record<string, string[]> };
}

export interface ListingVariation {
  sku: string;
  price: number;
  quantity: number;
  /** axis name → value; must cover every axis. */
  specifics: Record<string, string>;
  upc?: string | null;
}

/** eBay limits (US site) that the Trading API enforces; checked before calling eBay. */
export const EBAY_LIMITS = {
  titleLength: 80,
  skuLength: 50,
  pictures: 24,
  specificNameLength: 65,
  specificValueLength: 65,
  specifics: 45,
  variations: 250,
  variationAxes: 5,
  variationPicturesPerValue: 12,
} as const;

/** "Does not apply", the value eBay accepts when a product has no UPC. */
export const DOES_NOT_APPLY = 'Does not apply';

/** Problems with a draft that eBay would reject. Field names match ListingDraft. */
export function draftProblems(d: ListingDraft): { field: string; message: string }[] {
  const out: { field: string; message: string }[] = [];
  const add = (field: string, message: string) => out.push({ field, message });
  if (!d.title.trim()) add('title', 'Title is empty');
  if (d.title.length > EBAY_LIMITS.titleLength)
    add('title', `Title is ${d.title.length} characters; eBay allows ${EBAY_LIMITS.titleLength}`);
  if (!d.descriptionHtml.trim()) add('description', 'Description is empty');
  if (!/^\d+$/.test(d.categoryId)) add('categoryId', 'eBay category number is missing or invalid');
  if (d.pictureUrls.length === 0) add('pictures', 'No pictures');
  if (d.pictureUrls.length > EBAY_LIMITS.pictures)
    add('pictures', `${d.pictureUrls.length} pictures; eBay allows ${EBAY_LIMITS.pictures}`);
  for (const u of d.pictureUrls)
    if (!/^https:\/\//.test(u)) add('pictures', `Picture URL is not https: ${u}`);
  const names = Object.keys(d.itemSpecifics);
  if (names.length > EBAY_LIMITS.specifics)
    add('itemSpecifics', `${names.length} item specifics; eBay allows ${EBAY_LIMITS.specifics}`);
  for (const [name, values] of Object.entries(d.itemSpecifics)) {
    if (name.length > EBAY_LIMITS.specificNameLength)
      add('itemSpecifics', `Item specific name too long: ${name}`);
    for (const v of values)
      if (v.length > EBAY_LIMITS.specificValueLength)
        add('itemSpecifics', `${name} value is over ${EBAY_LIMITS.specificValueLength} characters`);
  }
  const p = d.sellerProfiles;
  if (!p.shippingProfileId) add('shippingPolicy', 'No shipping policy');
  if (!p.returnProfileId) add('returnPolicy', 'No return policy');
  if (!p.paymentProfileId) add('paymentPolicy', 'No payment policy');
  if (!d.location.postalCode) add('location', 'Item location postal code is not set');

  if (!d.variations) {
    if (!d.sku) add('sku', 'SKU is missing');
    else if (d.sku.length > EBAY_LIMITS.skuLength) add('sku', 'SKU is over 50 characters');
    if (!(d.price && d.price > 0)) add('price', 'Price is missing');
    if (d.quantity === undefined || d.quantity < 0 || !Number.isInteger(d.quantity))
      add('quantity', 'Quantity is missing');
    return out;
  }

  const v = d.variations;
  if (v.axes.length === 0) add('variations', 'A variation listing needs at least one axis');
  if (v.axes.length > EBAY_LIMITS.variationAxes)
    add('variations', `${v.axes.length} variation axes; eBay allows ${EBAY_LIMITS.variationAxes}`);
  if (v.items.length < 2) add('variations', 'A variation listing needs at least two variations');
  if (v.items.length > EBAY_LIMITS.variations)
    add('variations', `${v.items.length} variations; eBay allows ${EBAY_LIMITS.variations}`);
  for (const axis of v.axes)
    if (d.itemSpecifics[axis.name])
      add(
        'variations',
        `${axis.name} is a variation axis and an item specific; it can only be one`,
      );
  const seenSkus = new Set<string>();
  const seenCombos = new Set<string>();
  for (const item of v.items) {
    if (seenSkus.has(item.sku)) add('variations', `SKU ${item.sku} appears twice`);
    seenSkus.add(item.sku);
    if (!(item.price > 0)) add('variations', `${item.sku}: price is missing`);
    if (item.quantity < 0 || !Number.isInteger(item.quantity))
      add('variations', `${item.sku}: quantity is missing`);
    for (const axis of v.axes)
      if (!item.specifics[axis.name]) add('variations', `${item.sku}: no ${axis.name} value`);
    const combo = v.axes.map((a) => item.specifics[a.name] ?? '').join('\u0000');
    if (seenCombos.has(combo))
      add('variations', `${item.sku}: another variation has the same ${axisList(v)}`);
    seenCombos.add(combo);
  }
  return out;
}

function axisList(v: VariationSet): string {
  return v.axes.map((a) => a.name).join(' / ');
}

const tag = (name: string, value: string | number) =>
  `<${name}>${xmlEscape(String(value))}</${name}>`;

function nameValueList(specifics: Record<string, string[]>): string {
  return Object.entries(specifics)
    .filter(([, values]) => values.length > 0)
    .map(
      ([name, values]) =>
        `<NameValueList>${tag('Name', name)}${values.map((v) => tag('Value', v)).join('')}</NameValueList>`,
    )
    .join('');
}

const money = (n: number) => n.toFixed(2);

/** The Trading API site ID to list a draft on (undefined: the client's default, the US). */
export const draftSite = (d: Pick<ListingDraft, 'site'>) =>
  d.site === 'eBayMotors' ? '100' : undefined;

/** The <Item> element for AddFixedPriceItem / VerifyAddFixedPriceItem. */
export function itemXml(d: ListingDraft): string {
  const parts: string[] = [
    tag('Title', d.title),
    tag('Description', d.descriptionHtml),
    `<PrimaryCategory>${tag('CategoryID', d.categoryId)}</PrimaryCategory>`,
    ...(d.site === 'eBayMotors' ? [tag('Site', 'eBayMotors')] : []),
    tag('ConditionID', d.conditionId),
    tag('Country', d.location.country),
    tag('Currency', d.currency),
    tag('PostalCode', d.location.postalCode),
    ...(d.location.location ? [tag('Location', d.location.location)] : []),
    tag('ListingDuration', 'GTC'),
    tag('ListingType', 'FixedPriceItem'),
    ...(d.uuid ? [tag('UUID', d.uuid.toUpperCase())] : []),
    `<PictureDetails>${d.pictureUrls.map((u) => tag('PictureURL', u)).join('')}</PictureDetails>`,
    `<SellerProfiles>` +
      `<SellerShippingProfile>${tag('ShippingProfileID', d.sellerProfiles.shippingProfileId)}</SellerShippingProfile>` +
      `<SellerReturnProfile>${tag('ReturnProfileID', d.sellerProfiles.returnProfileId)}</SellerReturnProfile>` +
      `<SellerPaymentProfile>${tag('PaymentProfileID', d.sellerProfiles.paymentProfileId)}</SellerPaymentProfile>` +
      `</SellerProfiles>`,
    `<ItemSpecifics>${nameValueList(d.itemSpecifics)}</ItemSpecifics>`,
  ];

  if (!d.variations) {
    parts.push(
      tag('SKU', d.sku ?? ''),
      tag('StartPrice', money(d.price ?? 0)),
      tag('Quantity', d.quantity ?? 0),
      `<ProductListingDetails>${tag('UPC', d.upc || DOES_NOT_APPLY)}</ProductListingDetails>`,
    );
  } else {
    const v = d.variations;
    const variations = v.items
      .map(
        (item) =>
          `<Variation>` +
          tag('SKU', item.sku) +
          tag('StartPrice', money(item.price)) +
          tag('Quantity', item.quantity) +
          `<VariationSpecifics>${nameValueList(
            Object.fromEntries(v.axes.map((a) => [a.name, [item.specifics[a.name] ?? '']])),
          )}</VariationSpecifics>` +
          `<VariationProductListingDetails>${tag('UPC', item.upc || DOES_NOT_APPLY)}</VariationProductListingDetails>` +
          `</Variation>`,
      )
      .join('');
    const pictures = v.pictures
      ? `<Pictures>${tag('VariationSpecificName', v.pictures.axis)}` +
        Object.entries(v.pictures.byValue)
          .filter(([, urls]) => urls.length > 0)
          .map(
            ([value, urls]) =>
              `<VariationSpecificPictureSet>${tag('VariationSpecificValue', value)}` +
              urls
                .slice(0, EBAY_LIMITS.variationPicturesPerValue)
                .map((u) => tag('PictureURL', u))
                .join('') +
              `</VariationSpecificPictureSet>`,
          )
          .join('') +
        `</Pictures>`
      : '';
    parts.push(
      `<Variations>` +
        `<VariationSpecificsSet>${nameValueList(
          Object.fromEntries(v.axes.map((a) => [a.name, a.values])),
        )}</VariationSpecificsSet>` +
        variations +
        pictures +
        `</Variations>`,
    );
  }
  return `<Item>${parts.join('')}</Item>`;
}
