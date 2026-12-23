import type { ProductSnapshot } from './types';

export interface CategoryCount {
  path: string;
  products: number;
}

/**
 * Count products per JSP Category path, at a given depth (1 = top level).
 * A product with several category paths counts once per distinct path at that depth.
 */
export function categoryBreakdown(products: ProductSnapshot[], depth = 1): CategoryCount[] {
  const counts = new Map<string, number>();
  for (const p of products) {
    const paths = p.jspCategories.length ? p.jspCategories : ['(none)'];
    const atDepth = new Set(paths.map((c) => c.split('|').slice(0, depth).join('|')));
    for (const c of atDepth) counts.set(c, (counts.get(c) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([path, n]) => ({ path, products: n }))
    .sort((a, b) => b.products - a.products || a.path.localeCompare(b.path));
}

export interface FieldCoverage {
  field: string;
  present: number;
  total: number;
  pct: number;
}

/** Percentage of raw Salsify products that have a non-empty value for each property. */
export function fieldCoverage(
  rawProducts: Record<string, unknown>[],
  fields: readonly string[],
): FieldCoverage[] {
  const total = rawProducts.length;
  return fields.map((field) => {
    const present = rawProducts.filter((p) => !isEmpty(p[field])).length;
    return { field, present, total, pct: total ? Math.round((present / total) * 1000) / 10 : 0 };
  });
}

function isEmpty(v: unknown): boolean {
  if (v === null || v === undefined || v === '') return true;
  if (Array.isArray(v)) return v.length === 0;
  if (typeof v === 'object') return Object.values(v as object).every(isEmpty);
  return false;
}
