import { DEFAULT_DESCRIPTION_TEMPLATE } from './description-template';
import { PLACEHOLDER_DESCRIPTION_TEMPLATE } from './template';

/** Where a warehouse ships from. */
export interface ShipFromSite {
  postalCode: string;
  /** City, state, e.g. "Waukesha, WI". Optional. */
  location: string;
}

const LOGO = 'https://salsify.exavault.com/p/Customers/Steelman/logos/750x140/';
/** From the LOGOS.xlsx lookup the Salsify template used (750x140 column). */
export const DEFAULT_BRAND_LOGOS: Record<string, string> = {
  BOUNDARY: `${LOGO}LOGO_Boundary_logo_750x140.png`,
  STEELMAN: `${LOGO}LOGO_Steelman_logo_TM_Black_750x140.png`,
  Illuminator: `${LOGO}LOGO_Illuminator_logo_750x140.png`,
  'Steelman Select': `${LOGO}LOGO_SteelmanSelect-TPMS-750x140.png`,
  'J. HANLON': `${LOGO}LOGO_JHanlon_logo_750x140.png`,
  SPEEDJAW: `${LOGO}LOGO_SpeedJaw-Logo_Official-750x140.png`,
  FLARESQUARE: `${LOGO}LOGO_FlareSquare_logo_750x140.png`,
  PROLOCK: `${LOGO}LOGO_ProLock_logo_750x140.png`,
  'STEELMAN PRO': `${LOGO}LOGO_SteelmanPro-TM-750x140.png`,
  'PROTOCOL Equipment': `${LOGO}LOGO_Protocol_logo_750x140.png`,
  MAXILLA: `${LOGO}LOGO_Maxilla_Logo_750x140.png`,
  '212 Performance': `${LOGO}LOGO_212_logo_750x140.png`,
  DEWALT: `${LOGO}LOGO_DeWalt_fullcolor_logo_750x140.png`,
  Dickies: `${LOGO}LOGO_Dickies_logo_750x140.png`,
  REDLEG: `${LOGO}LOGO_REDLEG_logo_750x140.png`,
  Estwing: `${LOGO}LOGO_Estwing_logo_750x140.png`,
  MOAB: `${LOGO}LOGO_MOAB_logo_750x140.png`,
  'Porter-Cable': `${LOGO}LOGO_Porter-Cable_logo_750x140.png`,
  Hamaton: `${LOGO}LOGO_Hamaton_logo_750x140.png`,
};

/** Onboarding settings (app_setting "onboarding"), edited on the Settings page. */
export interface OnboardingSettings {
  /** Publish listings that pass validation without waiting for someone to click Publish. */
  autoPublish: boolean;
  /** Most listings auto-publish may create per run (the worker runs every 15 minutes). */
  autoPublishPerRun: number;
  postalCode: string;
  /** City, state shown on the listing, e.g. "Waukesha, WI". Optional. */
  location: string;
  returnPolicyId: string;
  paymentPolicyId: string;
  /** Shipping policy used when the product's ship method has no entry below. */
  defaultShippingPolicyId: string;
  /** Salsify ship method (e.g. "UPS Surepost") → eBay shipping (fulfillment) policy ID. */
  shippingPolicyByShipMethod: Record<string, string>;
  /** JSP Category path (e.g. "Automotive Tools|Tire Shop|Tire Repair") → eBay category number. */
  categoryByJspCategory: Record<string, string>;
  /** Brand as written in Salsify → as written in titles, e.g. STEELMAN → Steelman. */
  brandNames: Record<string, string>;
  /** Brand as written in Salsify → logo image URL for the description header. */
  brandLogos: Record<string, string>;
  /**
   * Warehouse inventory site number (quantitysite0, quantitysite1…) → where it ships from. A
   * listing ships from the site with the most available stock; postalCode/location above are the
   * fallback when inventory can't be read or no listed site has stock.
   */
  shipFromSites: Record<string, ShipFromSite>;
  /**
   * Item specifics to use for every listing in an eBay category, when Salsify has no value:
   * eBay category number → item specific → values. Set from a listing page.
   */
  itemSpecificsByCategory: Record<string, Record<string, string[]>>;
  /**
   * Item specific → the Salsify property ID that holds it, for every category (set from the bulk
   * editor). Takes precedence over the built-in sources and same-name properties.
   */
  salsifyPropertyBySpecific: Record<string, string>;
  descriptionTemplate: string;
}

export const DEFAULT_ONBOARDING_SETTINGS: OnboardingSettings = {
  autoPublish: false,
  autoPublishPerRun: 25,
  postalCode: '',
  location: '',
  returnPolicyId: '',
  paymentPolicyId: '',
  defaultShippingPolicyId: '',
  shippingPolicyByShipMethod: {},
  categoryByJspCategory: {},
  brandNames: { STEELMAN: 'Steelman', '212 PERFORMANCE': '212 Performance' },
  brandLogos: DEFAULT_BRAND_LOGOS,
  shipFromSites: {
    '0': { postalCode: '89113', location: 'Las Vegas, NV' },
    '1': { postalCode: '89113', location: 'Las Vegas, NV' },
    '3': { postalCode: '43125', location: 'Groveport, OH' },
  },
  itemSpecificsByCategory: {},
  salsifyPropertyBySpecific: {},
  descriptionTemplate: DEFAULT_DESCRIPTION_TEMPLATE,
};

const strMap = (v: unknown): Record<string, string> =>
  v && typeof v === 'object' && !Array.isArray(v)
    ? Object.fromEntries(
        Object.entries(v as Record<string, unknown>)
          .filter(([k, x]) => k.trim() && typeof x === 'string' && x.trim())
          .map(([k, x]) => [k.trim(), (x as string).trim()]),
      )
    : {};

const sites = (v: unknown): Record<string, ShipFromSite> => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
  const out: Record<string, ShipFromSite> = {};
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    const o = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
    const postalCode = typeof o.postalCode === 'string' ? o.postalCode.trim() : '';
    if (!/^\d+$/.test(k.trim()) || !postalCode) continue;
    out[k.trim()] = {
      postalCode,
      location: typeof o.location === 'string' ? o.location.trim() : '',
    };
  }
  return out;
};

const specificsByCategory = (v: unknown): Record<string, Record<string, string[]>> => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
  const out: Record<string, Record<string, string[]>> = {};
  for (const [cat, specs] of Object.entries(v as Record<string, unknown>)) {
    if (!/^\d+$/.test(cat) || !specs || typeof specs !== 'object' || Array.isArray(specs)) continue;
    const clean: Record<string, string[]> = {};
    for (const [name, values] of Object.entries(specs as Record<string, unknown>)) {
      const vals = (Array.isArray(values) ? values : [])
        .filter((x): x is string => typeof x === 'string' && !!x.trim())
        .map((x) => x.trim());
      if (name.trim() && vals.length) clean[name.trim()] = vals;
    }
    if (Object.keys(clean).length) out[cat] = clean;
  }
  return out;
};

/** Fill in defaults and drop malformed values from a stored settings object. */
export function normalizeOnboardingSettings(raw: unknown): OnboardingSettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<
    Record<keyof OnboardingSettings, unknown>
  >;
  const d = DEFAULT_ONBOARDING_SETTINGS;
  const s = (v: unknown, def: string) => (typeof v === 'string' ? v.trim() : def);
  const perRun = Number(r.autoPublishPerRun);
  return {
    autoPublish: r.autoPublish === true,
    autoPublishPerRun: Number.isInteger(perRun)
      ? Math.min(Math.max(perRun, 1), 200)
      : d.autoPublishPerRun,
    postalCode: s(r.postalCode, d.postalCode),
    location: s(r.location, d.location),
    returnPolicyId: s(r.returnPolicyId, d.returnPolicyId),
    paymentPolicyId: s(r.paymentPolicyId, d.paymentPolicyId),
    defaultShippingPolicyId: s(r.defaultShippingPolicyId, d.defaultShippingPolicyId),
    shippingPolicyByShipMethod: strMap(r.shippingPolicyByShipMethod),
    categoryByJspCategory: strMap(r.categoryByJspCategory),
    brandNames: r.brandNames === undefined ? { ...d.brandNames } : strMap(r.brandNames),
    brandLogos: r.brandLogos === undefined ? { ...d.brandLogos } : strMap(r.brandLogos),
    shipFromSites:
      r.shipFromSites === undefined ? structuredClone(d.shipFromSites) : sites(r.shipFromSites),
    itemSpecificsByCategory: specificsByCategory(r.itemSpecificsByCategory),
    salsifyPropertyBySpecific: strMap(r.salsifyPropertyBySpecific),
    // The placeholder shipped before the store's own template existed counts as unset.
    descriptionTemplate:
      typeof r.descriptionTemplate === 'string' &&
      r.descriptionTemplate.trim() &&
      r.descriptionTemplate.trim() !== PLACEHOLDER_DESCRIPTION_TEMPLATE.trim()
        ? r.descriptionTemplate
        : d.descriptionTemplate,
  };
}
