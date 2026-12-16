/** Parsers for the board's text fields. Kept apart from actions.ts so they can be unit tested. */

import type { OverrideEdit } from '@emp/onboarding';

/** "Name: value; value" per line → { Name: [value, value] }. "Name:" alone removes that specific. */
export function parseSpecifics(text: string): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const line of text.split('\n')) {
    const i = line.indexOf(':');
    if (i <= 0) continue;
    const name = line.slice(0, i).trim();
    if (!name) continue;
    out[name] = line
      .slice(i + 1)
      .split(';')
      .map((v) => v.trim())
      .filter(Boolean);
  }
  return out;
}

export function formatSpecifics(specifics: Record<string, string[]> | undefined): string {
  return Object.entries(specifics ?? {})
    .map(([k, v]) => `${k}: ${v.join('; ')}`)
    .join('\n');
}

/** "SKU: Color=Tan, Glove Size=Small" per line. */
export function parseAxisValues(text: string): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {};
  for (const line of text.split('\n')) {
    const i = line.indexOf(':');
    if (i <= 0) continue;
    const sku = line.slice(0, i).trim();
    const values: Record<string, string> = {};
    for (const pair of line.slice(i + 1).split(',')) {
      const j = pair.indexOf('=');
      if (j <= 0) continue;
      const k = pair.slice(0, j).trim();
      const v = pair.slice(j + 1).trim();
      if (k && v) values[k] = v;
    }
    if (sku && Object.keys(values).length) out[sku] = values;
  }
  return out;
}

export function formatAxisValues(v: Record<string, Record<string, string>> | undefined): string {
  return Object.entries(v ?? {})
    .map(
      ([sku, values]) =>
        `${sku}: ${Object.entries(values)
          .map(([k, x]) => `${k}=${x}`)
          .join(', ')}`,
    )
    .join('\n');
}

/** Most listings one bulk save may change. */
export const MAX_BULK_LISTINGS = 500;

/**
 * The bulk editor's changes: JSON of listing ID → column → text, where a column is "title",
 * "categoryId", "shippingPolicyId" or "spec:<item specific>". Text is what's in the cell; empty removes the override.
 * Several values in one cell are separated with ";".
 */
export function parseBulkChanges(json: string): Map<number, OverrideEdit> {
  let data: unknown;
  try {
    data = JSON.parse(json || '{}');
  } catch {
    throw new Error('The changes could not be read. Reload the page and try again.');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data))
    throw new Error('The changes could not be read. Reload the page and try again.');
  const out = new Map<number, OverrideEdit>();
  for (const [key, cells] of Object.entries(data as Record<string, unknown>)) {
    const id = Number(key);
    if (!Number.isInteger(id) || id <= 0 || !cells || typeof cells !== 'object') continue;
    const edit: OverrideEdit = {};
    for (const [col, raw] of Object.entries(cells as Record<string, unknown>)) {
      if (typeof raw !== 'string') continue;
      const value = raw.trim();
      if (col === 'title' || col === 'categoryId' || col === 'shippingPolicyId') {
        if (col === 'categoryId' && value && !/^\d+$/.test(value))
          throw new Error(`"${value}" is not an eBay category number (e.g. 179466).`);
        if (col === 'shippingPolicyId' && value && !/^\d+$/.test(value))
          throw new Error(`"${value}" is not an eBay shipping policy ID.`);
        edit[col] = value || null;
      } else if (col.startsWith('spec:') && col.length > 5) {
        const values = value
          .split(';')
          .map((v) => v.trim())
          .filter(Boolean);
        (edit.itemSpecifics ??= {})[col.slice(5)] = values.length ? values : null;
      }
    }
    if (Object.keys(edit).length) out.set(id, edit);
  }
  if (out.size > MAX_BULK_LISTINGS)
    throw new Error(`Save at most ${MAX_BULK_LISTINGS} listings at a time.`);
  return out;
}
