import { DEFAULT_DESCRIPTION_TEMPLATE } from './template';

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
    descriptionTemplate:
      typeof r.descriptionTemplate === 'string' && r.descriptionTemplate.trim()
        ? r.descriptionTemplate
        : d.descriptionTemplate,
  };
}
