import type { OnboardingSettings, ShipFromSite } from '@emp/onboarding';

/** Radix Select cannot hold an empty value, so "no policy" is sent as this. */
export const NONE = '__none__';

const policy = (v: FormDataEntryValue | null) => {
  const s = String(v ?? '').trim();
  return s === NONE ? '' : s;
};

/** "LEFT = right" per line. */
export function parsePairs(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const i = line.indexOf('=');
    if (i <= 0) continue;
    const k = line.slice(0, i).trim();
    const v = line.slice(i + 1).trim();
    if (k && v) out[k] = v;
  }
  return out;
}

export function formatPairs(m: Record<string, string>): string {
  return Object.entries(m)
    .map(([k, v]) => `${k} = ${v}`)
    .join('\n');
}

/** "0 = 53186, Waukesha, WI" per line: warehouse site number = ZIP code, then city and state. */
export function parseSites(text: string): Record<string, ShipFromSite> | { error: string } {
  const out: Record<string, ShipFromSite> = {};
  for (const [site, rest] of Object.entries(parsePairs(text))) {
    if (!/^\d{1,2}$/.test(site))
      return { error: `Warehouse site "${site}" must be a site number, e.g. 0 for quantitysite0.` };
    const [zip = '', ...place] = rest.split(',').map((x) => x.trim());
    if (!/^\d{5}(-\d{4})?$/.test(zip))
      return {
        error: `Warehouse site ${site}: start with its ZIP code, e.g. ${site} = 53186, Waukesha, WI.`,
      };
    out[site] = { postalCode: zip, location: place.filter(Boolean).join(', ') };
  }
  return out;
}

export function formatSites(m: Record<string, ShipFromSite>): string {
  return Object.entries(m)
    .map(([k, v]) => `${k} = ${[v.postalCode, v.location].filter(Boolean).join(', ')}`)
    .join('\n');
}

/** Read the settings form. Fields named ship:<method> and cat:<JSP path> hold the two maps. */
export function parseSettingsForm(
  form: FormData,
): { settings: Partial<OnboardingSettings> } | { error: string } {
  const postalCode = String(form.get('postalCode') ?? '').trim();
  if (postalCode && !/^\d{5}(-\d{4})?$/.test(postalCode))
    return { error: 'Postal code must be a US ZIP code, e.g. 53186.' };
  const perRun = Number(form.get('autoPublishPerRun'));
  if (!Number.isInteger(perRun) || perRun < 1 || perRun > 200)
    return { error: 'Auto-publish per run must be 1 to 200.' };

  const shippingPolicyByShipMethod: Record<string, string> = {};
  const categoryByJspCategory: Record<string, string> = {};
  for (const [key, value] of form.entries()) {
    if (key.startsWith('ship:')) {
      const p = policy(value);
      if (p) shippingPolicyByShipMethod[key.slice(5)] = p;
    } else if (key.startsWith('cat:')) {
      const c = String(value).trim();
      if (!c) continue;
      if (!/^\d+$/.test(c)) return { error: `eBay category for ${key.slice(4)} must be a number.` };
      categoryByJspCategory[key.slice(4)] = c;
    }
  }
  const extra = parsePairs(String(form.get('moreCategories') ?? ''));
  for (const [k, v] of Object.entries(extra)) {
    if (!/^\d+$/.test(v)) return { error: `eBay category for ${k} must be a number.` };
    categoryByJspCategory[k] = v;
  }

  const shipFromSites = parseSites(String(form.get('shipFromSites') ?? ''));
  if ('error' in shipFromSites) return { error: String(shipFromSites.error) };
  const brandLogos = parsePairs(String(form.get('brandLogos') ?? ''));
  for (const [brand, url] of Object.entries(brandLogos))
    if (!/^https?:\/\//i.test(url)) return { error: `Logo for ${brand} must be a web address.` };

  return {
    settings: {
      autoPublish: form.get('autoPublish') === 'on',
      autoPublishPerRun: perRun,
      postalCode,
      location: String(form.get('location') ?? '').trim(),
      shipFromSites: shipFromSites as Record<string, ShipFromSite>,
      returnPolicyId: policy(form.get('returnPolicyId')),
      paymentPolicyId: policy(form.get('paymentPolicyId')),
      defaultShippingPolicyId: policy(form.get('defaultShippingPolicyId')),
      shippingPolicyByShipMethod,
      categoryByJspCategory,
      brandNames: parsePairs(String(form.get('brandNames') ?? '')),
      brandLogos,
      descriptionTemplate: String(form.get('descriptionTemplate') ?? ''),
    },
  };
}
