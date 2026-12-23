import { createHash } from 'node:crypto';
import { EBAY_LIMITS, type ListingContent, type PackageDetails } from '@emp/ebay';
import {
  canonicalJson,
  list,
  mapSingle,
  OF,
  picturesFor,
  text,
  type MapContext,
  type Problem,
  type Raw,
} from '@emp/onboarding';
import { F } from '@emp/salsify';

/** The listing fields this module keeps in step with Salsify, in display order. */
export const UPDATE_FIELDS = [
  'title',
  'description',
  'price',
  'package',
  'country',
  'images',
] as const;
export type UpdateField = (typeof UPDATE_FIELDS)[number];

export const FIELD_LABELS: Record<UpdateField, string> = {
  title: 'Title',
  description: 'Description',
  price: 'Price',
  package: 'Package',
  country: 'Country of origin',
  images: 'Photos',
};

export const WEIGHT_UNITS = ['lb', 'oz', 'kg', 'g'] as const;
export type WeightUnit = (typeof WEIGHT_UNITS)[number];
export const SIZE_UNITS = ['in', 'cm'] as const;
export type SizeUnit = (typeof SIZE_UNITS)[number];
export const UNIT_LABELS: Record<WeightUnit | SizeUnit, string> = {
  lb: 'pounds',
  oz: 'ounces',
  kg: 'kilograms',
  g: 'grams',
  in: 'inches',
  cm: 'centimetres',
};
const OUNCES: Record<WeightUnit, number> = { lb: 16, oz: 1, kg: 35.27396195, g: 0.03527396195 };
const INCHES: Record<SizeUnit, number> = { in: 1, cm: 1 / 2.54 };

/** Which Salsify property feeds each listing field. Names are Salsify's, case-sensitive. */
export interface FieldMapping {
  /** Empty in Salsify: Brand + Item Name + Part Number, as Onboarding builds it. */
  title: string;
  price: string;
  /** Only change the price when this property is Yes; empty for no check. */
  priceReady: string;
  weight: string;
  weightUnit: WeightUnit;
  length: string;
  width: string;
  height: string;
  sizeUnit: SizeUnit;
  country: string;
  /** The item specific a listing gets when it has none for country yet. */
  countrySpecific: string;
  /** A list of photo URLs. */
  images: string;
}

export const DEFAULT_MAPPING: FieldMapping = {
  title: F.ebayItemTitle,
  price: F.ebayPrice,
  priceReady: F.ebayPriceReady,
  weight: 'Shipping Weight (Pounds)',
  weightUnit: 'lb',
  length: 'Shipping Length (Inches)',
  width: 'Shipping Width (Inches)',
  height: 'Shipping Height (Inches)',
  sizeUnit: 'in',
  country: OF.countryOfOrigin,
  countrySpecific: 'Country/Region of Manufacture',
  images: OF.marketplaceImages,
};

/** The mapping's property settings (not units), for forms and checks. */
export const MAPPING_PROPERTIES = [
  'title',
  'price',
  'priceReady',
  'weight',
  'length',
  'width',
  'height',
  'country',
  'images',
] as const satisfies readonly (keyof FieldMapping)[];
export type MappingProperty = (typeof MAPPING_PROPERTIES)[number];
/** May be left empty. */
export const OPTIONAL_PROPERTIES: MappingProperty[] = ['priceReady'];

export interface UpdateSettings {
  /** Fields the nightly check compares; a field turned off is never proposed. */
  fields: Record<UpdateField, boolean>;
  mapping: FieldMapping;
}

export const DEFAULT_UPDATE_SETTINGS: UpdateSettings = {
  fields: {
    title: true,
    description: true,
    price: true,
    package: true,
    country: true,
    images: true,
  },
  mapping: DEFAULT_MAPPING,
};

export function normalizeUpdateSettings(raw: unknown): UpdateSettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const f = (r.fields && typeof r.fields === 'object' ? r.fields : {}) as Record<string, unknown>;
  const m = (r.mapping && typeof r.mapping === 'object' ? r.mapping : {}) as Record<
    string,
    unknown
  >;
  // Settings saved before the mapping existed chose "Calculated Shipping" properties this way.
  const legacy = r.packageSource === 'Calculated Shipping' ? 'Calculated Shipping' : null;
  const base: FieldMapping = legacy
    ? {
        ...DEFAULT_MAPPING,
        weight: `${legacy} Weight (Pounds)`,
        length: `${legacy} Length (Inches)`,
        width: `${legacy} Width (Inches)`,
        height: `${legacy} Height (Inches)`,
      }
    : DEFAULT_MAPPING;
  const prop = (k: keyof FieldMapping) => {
    const v = m[k];
    if (typeof v !== 'string') return base[k] as string;
    const t = v.trim();
    return t || (OPTIONAL_PROPERTIES.includes(k as MappingProperty) ? '' : (base[k] as string));
  };
  return {
    fields: Object.fromEntries(
      UPDATE_FIELDS.map((k) => [k, typeof f[k] === 'boolean' ? f[k] : true]),
    ) as Record<UpdateField, boolean>,
    mapping: {
      title: prop('title'),
      price: prop('price'),
      priceReady: prop('priceReady'),
      weight: prop('weight'),
      weightUnit: WEIGHT_UNITS.includes(m.weightUnit as WeightUnit)
        ? (m.weightUnit as WeightUnit)
        : base.weightUnit,
      length: prop('length'),
      width: prop('width'),
      height: prop('height'),
      sizeUnit: SIZE_UNITS.includes(m.sizeUnit as SizeUnit)
        ? (m.sizeUnit as SizeUnit)
        : base.sizeUnit,
      country: prop('country'),
      countrySpecific: prop('countrySpecific'),
      images: prop('images'),
    },
  };
}

/** Item specifics eBay uses for where a product is made, in the order they are looked for. */
export const COUNTRY_SPECIFICS = ['Country/Region of Manufacture', 'Country of Origin'] as const;

// ---------------------------------------------------------------------------------------------
// Values

export type PriceValue = { prices: Record<string, number>; variation: boolean };
export type DescriptionValue = { html: string; text: string };
export type CountryValue = { name: string; value: string };
export type ImagesValue = { urls: string[] };

export interface Diff {
  field: UpdateField;
  /** What eBay has, for display. */
  current: unknown;
  /** What will be sent. */
  proposed: unknown;
}

export const hashOf = (v: unknown) =>
  createHash('sha256').update(canonicalJson(v)).digest('hex').slice(0, 32);

/** The fingerprint of a photo set, recorded as the listing's photos baseline. */
export const imagesHash = (urls: string[]) => hashOf(urls);

/**
 * Whether a recorded baseline is this photo set. Baselines written when a change was sent used to
 * be the fingerprint of the change ({ urls }) instead; those still count, and are rewritten.
 */
export const isImagesBaseline = (baseline: string, urls: string[]) =>
  baseline === imagesHash(urls) || baseline === hashOf({ urls } satisfies ImagesValue);

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

/** A description's words, without markup, for comparing and showing. */
export function htmlText(html: string): string {
  return (
    html
      .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ')
      // Inline tags join words ("<b>c</b>'s"); every other tag separates them.
      .replace(/<\/?(?:a|b|i|u|em|strong|span|font|small|sup|sub)\b[^>]*>/gi, '')
      .replace(/<[^>]*>/g, ' ')
      .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
        if (e[0] === '#') {
          const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1));
          return Number.isFinite(code) ? String.fromCodePoint(code) : m;
        }
        return ENTITIES[e.toLowerCase()] ?? m;
      })
      .replace(/\s+/g, ' ')
      .trim()
  );
}

const sameText = (a: string, b: string) =>
  a.replace(/\s+/g, ' ').trim() === b.replace(/\s+/g, ' ').trim();
const cents = (n: number) => Math.round(n * 100);
const isYes = (v: string | null) => ['yes', 'true', 'y', '1'].includes((v ?? '').toLowerCase());

/** The mapped price, when the price-ready property is Yes (or not used); otherwise null. */
export function salsifyPrice(raw: Raw, m: FieldMapping = DEFAULT_MAPPING): number | null {
  if (m.priceReady && !isYes(text(raw, m.priceReady))) return null;
  const n = Number((text(raw, m.price) ?? '').replace(/[$,\s]/g, ''));
  return n > 0 ? Math.round(n * 100) / 100 : null;
}

/**
 * The mapped package as eBay stores it: weight rounded up to the next ounce, sides rounded up to
 * whole inches (so postage is never under-estimated). Null if any value is missing.
 */
export function salsifyPackage(raw: Raw, m: FieldMapping = DEFAULT_MAPPING): PackageDetails | null {
  const n = (name: string) => {
    const v = Number(text(raw, name));
    return v > 0 ? v : null;
  };
  const w = n(m.weight);
  const l = n(m.length);
  const wd = n(m.width);
  const h = n(m.height);
  if (w === null || l === null || wd === null || h === null) return null;
  const up = (x: number) => Math.ceil(x - 1e-9);
  const oz = up(w * OUNCES[m.weightUnit]);
  const inch = (x: number) => up(x * INCHES[m.sizeUnit]);
  return {
    lbs: Math.floor(oz / 16),
    oz: oz % 16,
    length: inch(l),
    width: inch(wd),
    depth: inch(h),
  };
}

/** The mapped photos: https, no repeats, at most eBay's limit. */
export function salsifyImages(raw: Raw, m: FieldMapping = DEFAULT_MAPPING): string[] {
  // The default keeps Onboarding's fallback to the website images.
  const urls =
    m.images === DEFAULT_MAPPING.images
      ? picturesFor(raw)
      : [
          ...new Set(
            list(raw, m.images)
              .filter((u) => /^https?:\/\//i.test(u))
              .map((u) => u.replace(/^http:\/\//i, 'https://')),
          ),
        ];
  return urls.slice(0, EBAY_LIMITS.pictures);
}

/** The sides, longest first: eBay may store them in another order than they were sent. */
const sides = (p: PackageDetails) => [p.length, p.width, p.depth].sort((x, y) => y - x);

/** Same weight and the same three sides, in any order. */
export const samePackage = (a: PackageDetails | null, b: PackageDetails) =>
  !!a && a.lbs * 16 + a.oz === b.lbs * 16 + b.oz && sides(a).every((v, i) => v === sides(b)[i]);

export function packageLabel(p: PackageDetails | null | undefined): string {
  if (!p) return 'Not set';
  return `${p.length} × ${p.width} × ${p.depth} in, ${p.lbs} lb ${p.oz} oz`;
}

/** Which country specific the listing uses, and its value. */
export function listingCountry(
  specifics: Record<string, string[]>,
  preferred?: string,
): CountryValue | null {
  const names = [...new Set([...(preferred ? [preferred] : []), ...COUNTRY_SPECIFICS])];
  for (const name of names) {
    const value = specifics[name]?.[0];
    if (value) return { name, value };
  }
  return null;
}

/** What Salsify says each field should be on eBay; null where Salsify has nothing usable. */
export interface MappedContent {
  title: string | null;
  description: DescriptionValue | null;
  price: number | null;
  package: PackageDetails | null;
  country: string | null;
  images: string[];
  /** Onboarding's problems with the title or description (e.g. a template error). */
  problems: Problem[];
}

/** Map one Salsify product (merged with its parents) to listing content. */
export function mapContent(raw: Raw, settings: UpdateSettings, map: MapContext): MappedContent {
  const m = settings.mapping;
  const mapped = mapSingle(raw, map);
  const problems = mapped.problems.filter(
    (p) => p.severity === 'error' && (p.field === 'title' || p.field === 'description'),
  );
  const bad = (field: string) => problems.some((p) => p.field === field);
  const html = mapped.draft.descriptionHtml;
  return {
    // The mapped property, else what Onboarding would title the listing.
    title: text(raw, m.title)?.trim() || (bad('title') ? null : mapped.draft.title || null),
    description: html && !bad('description') ? { html, text: htmlText(html) } : null,
    price: salsifyPrice(raw, m),
    package: salsifyPackage(raw, m),
    country: text(raw, m.country)?.trim() || null,
    images: salsifyImages(raw, m),
    problems,
  };
}

export interface CompareContext {
  settings: UpdateSettings;
  /** For mapSingle: onboarding settings and related listings, so text matches new listings. */
  map: MapContext;
  /** Photos' last-known Salsify hash, per item; absent when never recorded. */
  imageBaseline?: string | null;
}

export interface CompareResult {
  diffs: Diff[];
  /** The Salsify photo set's hash when eBay already matches it (to record as the baseline). */
  imagesInStep?: string;
}

/**
 * Compare one single-item listing with its Salsify product (already merged with its parents).
 * Values Salsify doesn't have, or that aren't ready (price), are left alone.
 */
export function compareSingle(live: ListingContent, raw: Raw, ctx: CompareContext): CompareResult {
  const on = ctx.settings.fields;
  const m = ctx.settings.mapping;
  const want = mapContent(raw, ctx.settings, ctx.map);
  const diffs: Diff[] = [];

  if (on.title && want.title && !sameText(want.title, live.title))
    diffs.push({ field: 'title', current: live.title, proposed: want.title });

  if (on.description && want.description) {
    const have = htmlText(live.descriptionHtml);
    if (want.description.text !== have)
      diffs.push({
        field: 'description',
        current: { text: have.slice(0, 1500) },
        proposed: {
          html: want.description.html,
          text: want.description.text.slice(0, 1500),
        } satisfies DescriptionValue,
      });
  }

  const price = want.price;
  if (on.price && price !== null && (live.price === null || cents(live.price) !== cents(price))) {
    const key = live.sku ?? '';
    diffs.push({
      field: 'price',
      current: { prices: live.price === null ? {} : { [key]: live.price }, variation: false },
      proposed: { prices: { [key]: price }, variation: false } satisfies PriceValue,
    });
  }

  if (on.package && want.package && !samePackage(live.package, want.package))
    diffs.push({ field: 'package', current: live.package, proposed: want.package });

  if (on.country && want.country) {
    const have = listingCountry(live.specifics, m.countrySpecific);
    if (!have || have.value.trim().toLowerCase() !== want.country.toLowerCase())
      diffs.push({
        field: 'country',
        current: have,
        proposed: {
          name: have?.name ?? m.countrySpecific,
          value: want.country,
        } satisfies CountryValue,
      });
  }

  let imagesInStep: string | undefined;
  const urls = want.images;
  if (on.images && urls.length) {
    // eBay keeps its own copies of photos, so its URLs never match Salsify's. Compare with the
    // Salsify photos last known to be on the listing; the first time, by count.
    const hash = imagesHash(urls);
    const changed =
      ctx.imageBaseline != null
        ? !isImagesBaseline(ctx.imageBaseline, urls)
        : live.pictureUrls.length !== urls.length;
    if (changed)
      diffs.push({
        field: 'images',
        current: { count: live.pictureUrls.length },
        proposed: { urls } satisfies ImagesValue,
      });
    else imagesInStep = hash;
  }
  return { diffs, imagesInStep };
}

/** A variation listing: only prices, per variation SKU (the rest is shared by the family). */
export function compareVariationPrices(
  live: ListingContent,
  bySku: (sku: string) => Raw | undefined,
  settings: UpdateSettings,
): Diff[] {
  if (!settings.fields.price) return [];
  const current: Record<string, number> = {};
  const proposed: Record<string, number> = {};
  for (const v of live.variations) {
    const raw = bySku(v.sku);
    const price = raw ? salsifyPrice(raw, settings.mapping) : null;
    if (price === null) continue;
    if (v.price === null || cents(v.price) !== cents(price)) {
      if (v.price !== null) current[v.sku] = v.price;
      proposed[v.sku] = price;
    }
  }
  return Object.keys(proposed).length
    ? [
        {
          field: 'price',
          current: { prices: current, variation: true },
          proposed: { prices: proposed, variation: true } satisfies PriceValue,
        },
      ]
    : [];
}
