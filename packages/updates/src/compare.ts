import { createHash } from 'node:crypto';
import { EBAY_LIMITS, type ListingContent, type PackageDetails } from '@emp/ebay';
import {
  canonicalJson,
  mapSingle,
  picturesFor,
  text,
  type MapContext,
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

/** Where the package weight and size come from in Salsify. */
export const PACKAGE_SOURCES = ['Shipping', 'Calculated Shipping'] as const;
export type PackageSource = (typeof PACKAGE_SOURCES)[number];

export interface UpdateSettings {
  /** Fields the nightly check compares; a field turned off is never proposed. */
  fields: Record<UpdateField, boolean>;
  /** "Shipping" reads Shipping Weight (Pounds), Shipping Length (Inches)… */
  packageSource: PackageSource;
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
  packageSource: 'Shipping',
};

export function normalizeUpdateSettings(raw: unknown): UpdateSettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<UpdateSettings>;
  const f = (r.fields && typeof r.fields === 'object' ? r.fields : {}) as Partial<
    Record<UpdateField, unknown>
  >;
  return {
    fields: Object.fromEntries(
      UPDATE_FIELDS.map((k) => [k, typeof f[k] === 'boolean' ? f[k] : true]),
    ) as Record<UpdateField, boolean>,
    packageSource: PACKAGE_SOURCES.includes(r.packageSource as PackageSource)
      ? (r.packageSource as PackageSource)
      : DEFAULT_UPDATE_SETTINGS.packageSource,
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

/** Salsify's eBay Price, when eBay: Price Ready is Yes; otherwise null (not ready to change). */
export function salsifyPrice(raw: Raw): number | null {
  if ((text(raw, F.ebayPriceReady) ?? '').toLowerCase() !== 'yes') return null;
  const n = Number(text(raw, F.ebayPrice));
  return n > 0 ? Math.round(n * 100) / 100 : null;
}

/**
 * The package from Salsify as eBay stores it: weight rounded up to the next ounce, sides rounded
 * up to whole inches (so postage is never under-estimated). Null if any value is missing.
 */
export function salsifyPackage(raw: Raw, source: PackageSource): PackageDetails | null {
  const n = (name: string) => {
    const v = Number(text(raw, `${source} ${name}`));
    return v > 0 ? v : null;
  };
  const w = n('Weight (Pounds)');
  const l = n('Length (Inches)');
  const wd = n('Width (Inches)');
  const h = n('Height (Inches)');
  if (w === null || l === null || wd === null || h === null) return null;
  const up = (x: number) => Math.ceil(x - 1e-9);
  const oz = up(w * 16);
  return { lbs: Math.floor(oz / 16), oz: oz % 16, length: up(l), width: up(wd), depth: up(h) };
}

const samePackage = (a: PackageDetails | null, b: PackageDetails) =>
  !!a &&
  a.lbs * 16 + a.oz === b.lbs * 16 + b.oz &&
  a.length === b.length &&
  a.width === b.width &&
  a.depth === b.depth;

export function packageLabel(p: PackageDetails | null | undefined): string {
  if (!p) return 'Not set';
  return `${p.length} × ${p.width} × ${p.depth} in, ${p.lbs} lb ${p.oz} oz`;
}

/** Which country specific the listing uses, and its value. */
export function listingCountry(specifics: Record<string, string[]>): CountryValue | null {
  for (const name of COUNTRY_SPECIFICS) {
    const value = specifics[name]?.[0];
    if (value) return { name, value };
  }
  return null;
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
  const diffs: Diff[] = [];
  const mapped = mapSingle(raw, ctx.map);
  const bad = (field: string) =>
    mapped.problems.some((p) => p.severity === 'error' && p.field === field);
  const d = mapped.draft;

  if (on.title && d.title && !bad('title') && !sameText(d.title, live.title))
    diffs.push({ field: 'title', current: live.title, proposed: d.title });

  if (on.description && d.descriptionHtml && !bad('description')) {
    const want = htmlText(d.descriptionHtml);
    const have = htmlText(live.descriptionHtml);
    if (want !== have)
      diffs.push({
        field: 'description',
        current: { text: have.slice(0, 1500) },
        proposed: { html: d.descriptionHtml, text: want.slice(0, 1500) } satisfies DescriptionValue,
      });
  }

  const price = salsifyPrice(raw);
  if (on.price && price !== null && (live.price === null || cents(live.price) !== cents(price))) {
    const key = live.sku ?? '';
    diffs.push({
      field: 'price',
      current: { prices: live.price === null ? {} : { [key]: live.price }, variation: false },
      proposed: { prices: { [key]: price }, variation: false } satisfies PriceValue,
    });
  }

  const pkg = salsifyPackage(raw, ctx.settings.packageSource);
  if (on.package && pkg && !samePackage(live.package, pkg))
    diffs.push({ field: 'package', current: live.package, proposed: pkg });

  const country = text(raw, 'Country of Origin');
  if (on.country && country) {
    const have = listingCountry(live.specifics);
    if (!have || have.value.trim().toLowerCase() !== country.trim().toLowerCase())
      diffs.push({
        field: 'country',
        current: have,
        proposed: {
          name: have?.name ?? COUNTRY_SPECIFICS[0],
          value: country.trim(),
        } satisfies CountryValue,
      });
  }

  let imagesInStep: string | undefined;
  const urls = picturesFor(raw).slice(0, EBAY_LIMITS.pictures);
  if (on.images && urls.length) {
    // eBay keeps its own copies of photos, so its URLs never match Salsify's. Compare with the
    // Salsify photos last known to be on the listing; the first time, by count.
    const hash = hashOf(urls);
    const changed =
      ctx.imageBaseline != null
        ? ctx.imageBaseline !== hash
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
    const price = raw ? salsifyPrice(raw) : null;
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
