import {
  draftProblems,
  EBAY_LIMITS,
  type CategoryAspect,
  type ListingDraft,
  type ListingVariation,
} from '@emp/ebay';
import { F, pickLocale } from '@emp/salsify';
import { AXIS_CANDIDATES, BLOCKING_STATUSES, OF } from './fields';
import type { OnboardingSettings } from './settings';
import { renderTemplate, templateFields, TemplateError } from './template';

export type Raw = Record<string, unknown>;

export interface Problem {
  /** What the problem is about, e.g. "price", "categoryId", "itemSpecifics.Type". */
  field: string;
  message: string;
  severity: 'error' | 'warning';
}

/** Changes a person made on the board. They win over Salsify values. */
export interface ListingOverrides {
  title?: string;
  categoryId?: string;
  /** eBay shipping (fulfillment) policy ID for this listing, instead of the ship-method mapping. */
  shippingPolicyId?: string;
  itemSpecifics?: Record<string, string[]>;
  /** Variation listings: axis names, e.g. ["Color", "Glove Size"]. */
  axes?: string[];
  /** Variation listings: SKU → axis → value, for products whose Salsify value is missing. */
  axisValues?: Record<string, Record<string, string>>;
}

export interface MapContext {
  settings: OnboardingSettings;
  /** eBay's aspects for the listing's category; null if not looked up (no required-aspect check). */
  aspects?: CategoryAspect[] | null;
  /** Variation listings: a name for the family, e.g. the Salsify parent's Item Name. */
  familyName?: string | null;
  /** Where the listing ships from, when warehouse inventory picked a site (else Settings). */
  shipFrom?: { postalCode: string; location: string } | null;
  /**
   * Free stock by Part Number (upper-cased) from the inventory database, for the starting
   * quantity. Null or absent: Salsify's Available Inventory is used.
   */
  quantities?: Map<string, number> | null;
  /** Live eBay listings of Salsify products, by Salsify ID, for "Related Items". */
  related?: Map<string, { title: string; url: string }>;
}

export interface MappedListing {
  draft: ListingDraft;
  problems: Problem[];
  /** Where the category came from, for the board. */
  categorySource: 'override' | 'salsify' | 'jsp-category' | null;
  shipMethod: string | null;
}

// ---------------------------------------------------------------------------------------------
// Reading Salsify values

export function value(raw: Raw, name: string): unknown {
  return pickLocale(raw[name]);
}

export function text(raw: Raw, name: string): string | null {
  const v = value(raw, name);
  if (v === null || v === undefined) return null;
  if (Array.isArray(v)) return v.length ? text({ x: v[0] }, 'x') : null;
  if (typeof v === 'object') return null;
  const s = String(v).trim();
  return s === '' ? null : s;
}

export function list(raw: Raw, name: string): string[] {
  const v = value(raw, name);
  if (v === null || v === undefined || v === '') return [];
  return (Array.isArray(v) ? v : [v])
    .filter((x) => typeof x === 'string' || typeof x === 'number')
    .map((x) => String(x).trim())
    .filter(Boolean);
}

const isEmpty = (v: unknown) =>
  v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0);

/**
 * A product with the values it inherits from its Salsify parents filled in. Salsify returns only
 * a variant's own values; brand, description and bullets often live on the parent.
 */
export function withInheritance(raw: Raw, byId: (id: string) => Raw | undefined): Raw {
  const chain: Raw[] = [raw];
  const seen = new Set<string>([String(raw[F.id])]);
  for (let cur = raw; chain.length < 6;) {
    const parentId = typeof cur[OF.parentId] === 'string' ? (cur[OF.parentId] as string) : null;
    if (!parentId || seen.has(parentId)) break;
    const parent = byId(parentId);
    if (!parent) break;
    seen.add(parentId);
    chain.push(parent);
    cur = parent;
  }
  const merged: Raw = {};
  for (const level of chain.reverse())
    for (const [k, v] of Object.entries(level)) if (!isEmpty(v)) merged[k] = v;
  // Asset IDs (Video, Sizing Chart…) may point at a parent's assets, so keep every level's.
  merged[OF.digitalAssets] = chain.flatMap((l) =>
    Array.isArray(l[OF.digitalAssets]) ? (l[OF.digitalAssets] as unknown[]) : [],
  );
  // Identity is always the product's own.
  for (const k of [F.id, OF.parentId, OF.level, F.ebayId, F.updatedAt, F.version])
    merged[k] = raw[k];
  return merged;
}

/** Why a product must not be listed, or null. */
export function skipReason(raw: Raw): string | null {
  const statuses = list(raw, F.inventoryStatus).map((s) => s.toLowerCase());
  for (const b of BLOCKING_STATUSES)
    if (statuses.some((s) => s.includes(b)))
      return `Inventory Status is ${list(raw, F.inventoryStatus).join(', ')}`;
  const ebayId = text(raw, F.ebayId);
  if (ebayId) return `Already on eBay (eBay ID ${ebayId})`;
  return null;
}

// ---------------------------------------------------------------------------------------------
// Field rules

export function displayBrand(raw: Raw, settings: OnboardingSettings): string | null {
  const brand = text(raw, F.brand);
  if (!brand) return null;
  return settings.brandNames[brand] ?? settings.brandNames[brand.toUpperCase()] ?? brand;
}

/** "{Brand} {name} {Part Number}", shortening the name at a word break to fit 80 characters. */
const DANGLING = /(?:[\s,;:\-–(&/]+|\s+(?:and|with|for|or|in|of|to|the|a|an|&))+$/i;

export function composeTitle(
  brand: string | null,
  name: string,
  partNumber: string | null,
): string {
  const head = brand && !name.toLowerCase().startsWith(brand.toLowerCase()) ? `${brand} ` : '';
  const tail = partNumber && !name.includes(partNumber) ? ` ${partNumber}` : '';
  const room = EBAY_LIMITS.titleLength - head.length - tail.length;
  let body = name.replace(/\s+/g, ' ').trim();
  if (body.length > room) {
    body = body.slice(0, room + 1);
    const cut = body.lastIndexOf(' ');
    body = cut > 0 ? body.slice(0, cut) : body.slice(0, room);
    // Don't end on a connecting word or punctuation ("…Handle and").
    for (let prev = ''; prev !== body;) {
      prev = body;
      body = body.replace(DANGLING, '');
    }
  }
  return `${head}${body}${tail}`.trim();
}

function titleFor(raw: Raw, ctx: MapContext, override: string | undefined, problems: Problem[]) {
  if (override?.trim()) return override.trim();
  const ebayTitle = text(raw, F.ebayItemTitle);
  if (ebayTitle) return ebayTitle;
  const name = text(raw, F.itemName);
  if (!name) {
    problems.push({
      field: 'title',
      message: 'No eBay Item Title or Item Name in Salsify',
      severity: 'error',
    });
    return '';
  }
  const brand = displayBrand(raw, ctx.settings);
  const title = composeTitle(brand, name, text(raw, F.partNumber));
  const full = `${brand ?? ''} ${name} ${text(raw, F.partNumber) ?? ''}`.trim();
  if (title.length < full.length)
    problems.push({
      field: 'title',
      message: 'Title was shortened to fit 80 characters; check it reads well',
      severity: 'warning',
    });
  return title;
}

export function picturesFor(raw: Raw): string[] {
  const marketplace = list(raw, OF.marketplaceImages);
  const urls = marketplace.length
    ? marketplace
    : [
        ...list(raw, OF.websiteMainImage),
        ...list(raw, OF.websiteProductImages),
        ...list(raw, OF.websiteDetailImages),
      ];
  return [...new Set(urls.map((u) => u.replace(/^http:\/\//, 'https://')))];
}

/** eBay category: board override, then Salsify, then the JSP Category table (most specific match). */
export function categoryFor(
  raw: Raw,
  settings: OnboardingSettings,
  override?: string,
): { categoryId: string | null; source: MappedListing['categorySource'] } {
  if (override?.trim()) return { categoryId: override.trim(), source: 'override' };
  const fromSalsify = text(raw, F.ebayCategoryNumber);
  if (fromSalsify) return { categoryId: fromSalsify, source: 'salsify' };
  const table = settings.categoryByJspCategory;
  for (const path of list(raw, F.jspCategory)) {
    const parts = path.split('|').map((p) => p.trim());
    for (let n = parts.length; n > 0; n--) {
      const hit = table[parts.slice(0, n).join('|')];
      if (hit) return { categoryId: hit, source: 'jsp-category' };
    }
  }
  return { categoryId: null, source: null };
}

export function shipMethodFor(raw: Raw): string | null {
  for (const name of OF.shipMethods) {
    const v = text(raw, name);
    if (v) return v;
  }
  return null;
}

function shippingPolicyFor(raw: Raw, settings: OnboardingSettings, override?: string) {
  const method = shipMethodFor(raw);
  const policy =
    override?.trim() ||
    (method && settings.shippingPolicyByShipMethod[method]) ||
    settings.defaultShippingPolicyId;
  return { method, policy };
}

function priceFor(raw: Raw, label: string, problems: Problem[]): number {
  const ready = (text(raw, F.ebayPriceReady) ?? '').toLowerCase() === 'yes';
  const price = Number(text(raw, F.ebayPrice));
  if (!(price > 0)) {
    problems.push({
      field: 'price',
      message: `${label}No eBay Price in Salsify`,
      severity: 'error',
    });
    return 0;
  }
  if (!ready)
    problems.push({
      field: 'price',
      message: `${label}eBay: Price Ready is not Yes`,
      severity: 'error',
    });
  return Math.round(price * 100) / 100;
}

/** Starting quantity from Salsify's Available Inventory. Written at creation only. */
export function quantityFor(raw: Raw): number {
  const q = Math.floor(Number(text(raw, F.availableInventory)));
  return Number.isFinite(q) && q > 0 ? q : 0;
}

/**
 * Starting quantity: free stock from the inventory database when it is set up, else Salsify's
 * Available Inventory. `missing` means the product is not in the inventory database.
 */
export function stockFor(raw: Raw, ctx: MapContext): { quantity: number; missing: boolean } {
  if (!ctx.quantities) return { quantity: quantityFor(raw), missing: false };
  const key = text(raw, F.partNumber)?.toUpperCase();
  const q = key ? ctx.quantities.get(key) : undefined;
  return { quantity: q ?? 0, missing: q === undefined };
}

const NOT_IN_INVENTORY = 'Not in the inventory database (current_inventory)';
const noStock = (ctx: MapContext) =>
  ctx.quantities ? 'No free stock in the inventory database' : 'Available Inventory is 0';

function baseSpecifics(raw: Raw, settings: OnboardingSettings): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  const put = (name: string, v: string | null) => {
    if (v) out[name] = [v];
  };
  put('Brand', displayBrand(raw, settings));
  put('MPN', text(raw, F.partNumber));
  put('Color', text(raw, OF.color));
  put('Material', text(raw, OF.material));
  put('Country/Region of Manufacture', text(raw, OF.countryOfOrigin));
  put('Size', text(raw, OF.size) ?? text(raw, OF.gloveSize) ?? text(raw, OF.apparelSize));
  return out;
}

/**
 * Item specifics: the standard ones (or the Salsify property chosen for the item specific), then
 * any eBay aspect that has a Salsify property of the same name, then category defaults, then the
 * board's overrides. Checks eBay's required aspects when they are known.
 */
function specificsFor(
  raw: Raw,
  ctx: MapContext,
  categoryId: string,
  overrides: ListingOverrides,
  exclude: string[],
  problems: Problem[],
): Record<string, string[]> {
  const specifics = baseSpecifics(raw, ctx.settings);
  // Salsify properties chosen for an item specific (bulk editor) win over the built-in sources.
  for (const [name, property] of Object.entries(ctx.settings.salsifyPropertyBySpecific)) {
    const aspect = ctx.aspects?.find((a) => a.name === name);
    if (ctx.aspects && !aspect) continue;
    const v = list(raw, property);
    if (v.length) specifics[name] = aspect?.multiValued ? v : [v[0]!];
  }
  for (const aspect of ctx.aspects ?? []) {
    if (specifics[aspect.name]) continue;
    const v = list(raw, aspect.name);
    if (v.length) specifics[aspect.name] = aspect.multiValued ? v : [v[0]!];
  }
  for (const [name, values] of Object.entries(
    ctx.settings.itemSpecificsByCategory[categoryId] ?? {},
  ))
    if (!specifics[name] && values.length) specifics[name] = [...values];
  for (const [name, values] of Object.entries(overrides.itemSpecifics ?? {})) {
    const clean = values.map((v) => v.trim()).filter(Boolean);
    if (clean.length) specifics[name] = clean;
    else delete specifics[name];
  }
  for (const name of exclude) delete specifics[name];
  for (const [name, values] of Object.entries(specifics))
    specifics[name] = values.map((v) => v.slice(0, EBAY_LIMITS.specificValueLength));

  for (const aspect of ctx.aspects ?? []) {
    if (exclude.includes(aspect.name)) continue;
    const have = specifics[aspect.name];
    if (aspect.required && !have)
      problems.push({
        field: `itemSpecifics.${aspect.name}`,
        message: `eBay requires the item specific "${aspect.name}" for this category`,
        severity: 'error',
      });
    if (have && aspect.selectionOnly && aspect.values.length) {
      const bad = have.filter((v) => !aspect.values.includes(v));
      if (bad.length)
        problems.push({
          field: `itemSpecifics.${aspect.name}`,
          message: `"${bad.join(', ')}" is not one of eBay's values for ${aspect.name}`,
          severity: 'warning',
        });
    }
  }
  return specifics;
}

/** URL of a Salsify digital asset by ID (values like Video hold asset IDs), or a URL as is. */
function assetUrl(raw: Raw, idOrUrl: string): string | null {
  if (/^https?:\/\//i.test(idOrUrl)) return idOrUrl;
  const assets = Array.isArray(raw[OF.digitalAssets]) ? (raw[OF.digitalAssets] as Raw[]) : [];
  const a = assets.find((x) => x && x['salsify:id'] === idOrUrl);
  return typeof a?.['salsify:url'] === 'string' ? a['salsify:url'] : null;
}

/** A Salsify image padded to 2000×2000, as SALSIFY_TRANSFORM_ASSET_URL(…, "c_pad,w_2000,h_2000"). */
export function padded2000(url: string): string {
  return url.replace(/(\/image\/upload\/(?:s--[^/]+--\/)?)/, '$1c_pad%2Cw_2000%2Ch_2000/');
}

/** "LARGE CAPACITY - holds 1,500 lb" → label "LARGE CAPACITY", text "holds 1,500 lb". */
export function splitBullet(bullet: string): { label: string; text: string } {
  const i = bullet.indexOf(' - ');
  return i > 0
    ? { label: bullet.slice(0, i).trim(), text: bullet.slice(i + 3).trim() }
    : { label: '', text: bullet.trim() };
}

const money = (n: number) => `$${n.toFixed(2)}`;

type DescribedDraft = Pick<ListingDraft, 'title' | 'price' | 'variations'>;

/** Values the description template can use besides Salsify properties (see template.ts). */
export function descriptionValues(
  raw: Raw,
  ctx: MapContext,
  draft: DescribedDraft,
): Record<string, unknown> {
  const prices = draft.variations
    ? draft.variations.items.map((i) => i.price).filter((p) => p > 0)
    : draft.price
      ? [draft.price]
      : [];
  const lo = Math.min(...prices);
  const hi = Math.max(...prices);
  const images = picturesFor(raw);
  const brand = text(raw, F.brand);
  const logos = ctx.settings.brandLogos;
  const logoKey = brand
    ? (Object.keys(logos).find((k) => k === brand) ??
      Object.keys(logos).find((k) => k.toLowerCase() === brand.toLowerCase()))
    : undefined;
  const chart = list(raw, OF.sizingChart)
    .map((v) => assetUrl(raw, v))
    .find((u): u is string => !!u);
  const prop65 = value(raw, OF.needsProp65);
  return {
    title: draft.title,
    brand: displayBrand(raw, ctx.settings),
    brandLogo: logoKey ? logos[logoKey] : '',
    price: !prices.length ? '' : lo === hi ? money(lo) : `${money(lo)} - ${money(hi)}`,
    ebayId: text(raw, F.ebayId) ?? '',
    image1: images[0] ?? '',
    image2: images[1] ?? '',
    image3: images[2] ?? '',
    sizingChart: chart ? padded2000(chart) : '',
    prop65: prop65 === true || String(prop65).toLowerCase() === 'yes',
    features: list(raw, OF.featureBullets).map(splitBullet),
    videos: list(raw, OF.video)
      .map((v) => assetUrl(raw, v))
      .filter((u): u is string => !!u),
    relatedProducts: list(raw, OF.relatedItems)
      .map((id) => ctx.related?.get(id))
      .filter((r): r is { title: string; url: string } => !!r),
  };
}

/** Render the description, then squish whitespace and force https, as the Salsify formula did. */
function descriptionFor(
  raw: Raw,
  ctx: MapContext,
  draft: DescribedDraft,
  problems: Problem[],
): string {
  const tpl = ctx.settings.descriptionTemplate;
  try {
    const own = descriptionValues(raw, ctx, draft);
    const html = renderTemplate(tpl, (name) =>
      Object.hasOwn(own, name) ? own[name] : value(raw, name),
    );
    if (!own.brandLogo && templateFields(tpl).includes('brandLogo'))
      problems.push({
        field: 'description',
        message: `No logo for brand "${text(raw, F.brand) ?? '(none)'}": add one under Brand logos in Settings`,
        severity: 'warning',
      });
    return html
      .replace(/\s+/g, ' ')
      .replace(/http:\/\//g, 'https://')
      .trim();
  } catch (e) {
    problems.push({
      field: 'description',
      message: `Description template: ${e instanceof TemplateError ? e.message : String(e)}`,
      severity: 'error',
    });
    return '';
  }
}

/** The Settings item location, or the first warehouse site when Settings has no ZIP code. */
function fallbackLocation(settings: OnboardingSettings): { postalCode: string; location: string } {
  if (settings.postalCode) return { postalCode: settings.postalCode, location: settings.location };
  const first = Object.values(settings.shipFromSites)[0];
  return first ?? { postalCode: '', location: settings.location };
}

function common(raw: Raw, ctx: MapContext, overrides: ListingOverrides, problems: Problem[]) {
  const { settings } = ctx;
  const { categoryId, source } = categoryFor(raw, settings, overrides.categoryId);
  if (!categoryId)
    problems.push({
      field: 'categoryId',
      message:
        'No eBay category: set eBay Category Number in Salsify, map its JSP Category in Settings, or choose one here',
      severity: 'error',
    });
  const { method, policy } = shippingPolicyFor(raw, settings, overrides.shippingPolicyId);
  if (!policy)
    problems.push({
      field: 'shippingPolicy',
      message: method
        ? `No eBay shipping policy is mapped for ship method "${method}"`
        : 'No ship method in Salsify and no default shipping policy',
      severity: 'error',
    });
  return {
    categoryId: categoryId ?? '',
    categorySource: source,
    shipMethod: method,
    sellerProfiles: {
      shippingProfileId: policy,
      returnProfileId: settings.returnPolicyId,
      paymentProfileId: settings.paymentPolicyId,
    },
    location: {
      postalCode: (ctx.shipFrom ?? fallbackLocation(settings)).postalCode,
      country: 'US',
      location: (ctx.shipFrom ?? fallbackLocation(settings)).location || undefined,
    },
  };
}

/** Merge eBay's hard-limit checks into the problem list (without repeating ones already found). */
function finish(draft: ListingDraft, problems: Problem[]): Problem[] {
  const errorFields = problems.filter((p) => p.severity === 'error').map((p) => p.field);
  for (const p of draftProblems(draft))
    if (!errorFields.some((f) => f === p.field || f.startsWith(`${p.field}.`)))
      problems.push({ ...p, severity: 'error' });
  return problems;
}

// ---------------------------------------------------------------------------------------------
// Listings

/** A single-item listing for one product (already merged with its parents). */
export function mapSingle(
  raw: Raw,
  ctx: MapContext,
  overrides: ListingOverrides = {},
): MappedListing {
  const problems: Problem[] = [];
  const title = titleFor(raw, ctx, overrides.title, problems);
  const c = common(raw, ctx, overrides, problems);
  const pictureUrls = picturesFor(raw);
  if (pictureUrls.length > EBAY_LIMITS.pictures)
    problems.push({
      field: 'pictures',
      message: `Using the first ${EBAY_LIMITS.pictures} of ${pictureUrls.length} pictures`,
      severity: 'warning',
    });
  const { quantity, missing } = stockFor(raw, ctx);
  if (missing) problems.push({ field: 'quantity', message: NOT_IN_INVENTORY, severity: 'error' });
  else if (quantity === 0)
    problems.push({ field: 'quantity', message: noStock(ctx), severity: 'error' });
  const draft: ListingDraft = {
    sku: text(raw, F.partNumber),
    title,
    descriptionHtml: '',
    categoryId: c.categoryId,
    conditionId: 1000,
    currency: 'USD',
    price: priceFor(raw, '', problems),
    quantity,
    pictureUrls: pictureUrls.slice(0, EBAY_LIMITS.pictures),
    itemSpecifics: specificsFor(raw, ctx, c.categoryId, overrides, [], problems),
    upc: text(raw, F.upc),
    sellerProfiles: c.sellerProfiles,
    location: c.location,
  };
  draft.descriptionHtml = descriptionFor(raw, ctx, draft, problems);
  if (!draft.upc)
    problems.push({
      field: 'upc',
      message: 'No UPC; listing as "Does not apply"',
      severity: 'warning',
    });
  return {
    draft,
    problems: finish(draft, problems),
    categorySource: c.categorySource,
    shipMethod: c.shipMethod,
  };
}

/**
 * Variation axes for a group: candidate properties that every product has and that differ between
 * them. When two candidates split the products the same way (Glove Size = Apparel Size = Size), the
 * first in AXIS_CANDIDATES is kept.
 */
export function detectAxes(raws: Raw[]): string[] {
  const axes: string[] = [];
  const partitions = new Set<string>();
  for (const name of AXIS_CANDIDATES) {
    const values = raws.map((r) => text(r, name));
    if (values.some((v) => v === null)) continue;
    if (new Set(values).size < 2) continue;
    const ids = new Map<string, number>();
    const partition = values
      .map((v) => ids.get(v!) ?? (ids.set(v!, ids.size), ids.size - 1))
      .join(',');
    if (partitions.has(partition)) continue;
    partitions.add(partition);
    axes.push(name);
  }
  // Only keep axes that are needed to tell products apart, in priority order.
  const needed: string[] = [];
  for (const a of axes) {
    needed.push(a);
    const combos = new Set(raws.map((r) => needed.map((n) => text(r, n)).join('\u0000')));
    if (combos.size === raws.length) break;
  }
  return needed;
}

/** Longest run of whole words that every name starts with. */
function commonWords(names: string[]): string {
  if (!names.length) return '';
  const split = names.map((n) => n.split(/\s+/));
  const out: string[] = [];
  for (let i = 0; ; i++) {
    const w = split[0]![i];
    if (!w || split.some((s) => s[i] !== w)) break;
    out.push(w);
  }
  return out.join(' ').replace(/[\s,;:\-–(]+$/, '');
}

/** One multi-variation listing for several products (each already merged with its parents). */
export function mapVariation(
  raws: Raw[],
  ctx: MapContext,
  overrides: ListingOverrides = {},
): MappedListing {
  const problems: Problem[] = [];
  const first = raws[0];
  if (!first) throw new Error('mapVariation needs at least one product');
  const axes = overrides.axes?.length ? overrides.axes : detectAxes(raws);
  if (!axes.length)
    problems.push({
      field: 'variations',
      message:
        'No property (Color, Glove Size, Apparel Size, Size) tells these products apart; choose the variation axes',
      severity: 'error',
    });

  const brand = displayBrand(first, ctx.settings);
  let title = overrides.title?.trim() ?? '';
  if (!title) {
    const name = ctx.familyName?.trim() || commonWords(raws.map((r) => text(r, F.itemName) ?? ''));
    if (name) {
      title = composeTitle(brand, name, null);
      problems.push({
        field: 'title',
        message: 'Title made from the family name; check it',
        severity: 'warning',
      });
    } else {
      problems.push({
        field: 'title',
        message: 'Enter a title for this variation listing',
        severity: 'error',
      });
    }
  }

  const c = common(first, ctx, overrides, problems);
  const policies = new Set(raws.map((r) => shippingPolicyFor(r, ctx.settings).policy));
  if (policies.size > 1)
    problems.push({
      field: 'shippingPolicy',
      message: 'These products use different shipping policies; one listing can have only one',
      severity: 'warning',
    });
  const categories = new Set(
    raws.map((r) => categoryFor(r, ctx.settings, overrides.categoryId).categoryId),
  );
  if (categories.size > 1)
    problems.push({
      field: 'categoryId',
      message: 'These products are in different eBay categories; using the first',
      severity: 'warning',
    });

  const items: ListingVariation[] = raws.map((r) => {
    const sku = text(r, F.partNumber) ?? String(r[F.id]);
    const own = overrides.axisValues?.[sku] ?? {};
    return {
      sku,
      price: priceFor(r, `${sku}: `, problems),
      quantity: stockFor(r, ctx).quantity,
      specifics: Object.fromEntries(axes.map((a) => [a, own[a]?.trim() || text(r, a) || ''])),
      upc: text(r, F.upc),
    };
  });
  for (const p of problems) if (p.field === 'price') p.field = 'variations.price';
  const notInInventory = raws
    .filter((r) => stockFor(r, ctx).missing)
    .map((r) => text(r, F.partNumber) ?? '?');
  if (notInInventory.length)
    problems.push({
      field: 'quantity',
      message: `${NOT_IN_INVENTORY}: ${notInInventory.join(', ')}`,
      severity: 'error',
    });
  else if (items.every((i) => i.quantity === 0))
    problems.push({
      field: 'quantity',
      message: `${noStock(ctx)} for every product`,
      severity: 'error',
    });

  const axisValues = axes.map((name) => ({
    name,
    values: [...new Set(items.map((i) => i.specifics[name]!).filter(Boolean))],
  }));

  // Main pictures: each product's first picture, then the rest of the first product's.
  const picturesPerProduct = raws.map(picturesFor);
  const pictureUrls = [
    ...new Set([
      ...picturesPerProduct.map((p) => p[0]).filter((u): u is string => !!u),
      ...picturesPerProduct[0]!,
    ]),
  ];
  const pictureAxis = axes.includes(OF.color) ? OF.color : null;
  const pictures = pictureAxis
    ? {
        axis: pictureAxis,
        byValue: Object.fromEntries(
          axisValues
            .find((a) => a.name === pictureAxis)!
            .values.map((v) => [
              v,
              picturesPerProduct[items.findIndex((i) => i.specifics[pictureAxis] === v)] ?? [],
            ]),
        ),
      }
    : undefined;

  // Item specifics that differ between the products (e.g. Size when Glove Size is the axis) are
  // per-variation facts; eBay rejects them at listing level.
  const perProduct = raws.map((r) => baseSpecifics(r, ctx.settings));
  const varying = [...new Set(perProduct.flatMap((s) => Object.keys(s)))].filter(
    (name) => new Set(perProduct.map((s) => JSON.stringify(s[name] ?? null))).size > 1,
  );

  const draft: ListingDraft = {
    sku: null,
    title,
    descriptionHtml: '',
    categoryId: c.categoryId,
    conditionId: 1000,
    currency: 'USD',
    pictureUrls: pictureUrls.slice(0, EBAY_LIMITS.pictures),
    itemSpecifics: specificsFor(
      first,
      ctx,
      c.categoryId,
      overrides,
      [...axes, ...varying, 'MPN'],
      problems,
    ),
    sellerProfiles: c.sellerProfiles,
    location: c.location,
    variations: { axes: axisValues, items, pictures },
  };
  draft.descriptionHtml = descriptionFor(first, ctx, draft, problems);
  return {
    draft,
    problems: finish(draft, problems),
    categorySource: c.categorySource,
    shipMethod: c.shipMethod,
  };
}

export const hasErrors = (problems: Problem[]) => problems.some((p) => p.severity === 'error');
