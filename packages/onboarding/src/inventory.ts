import type { ShipFromSite } from './settings';

/**
 * Warehouse stock, read from the inventory database's `current_inventory` table, so a listing
 * ships from the site that has the most of the product.
 */

/** Available stock of one product at one site: quantitysiteN − allocatedsiteN. */
export interface SiteStock {
  site: string;
  available: number;
}

export interface InventoryReader {
  /** Stock per site for each product number (keys upper-cased). Sites are digits, e.g. "0". */
  stockBySite(productNumbers: string[], sites: string[]): Promise<Map<string, SiteStock[]>>;
}

export interface ShipFromChoice extends ShipFromSite {
  site: string;
  /** Units available at the site, summed over the listing's products. */
  available: number;
}

/**
 * The configured site with the most available stock, summed over the listing's products. Ties
 * go to the lower site number. Null when no configured site has stock.
 */
export function pickShipFrom(
  stock: SiteStock[][],
  sites: Record<string, ShipFromSite>,
): ShipFromChoice | null {
  const totals = new Map<string, number>();
  for (const product of stock)
    for (const s of product)
      if (sites[s.site]) totals.set(s.site, (totals.get(s.site) ?? 0) + Math.max(0, s.available));
  let best: ShipFromChoice | null = null;
  for (const site of Object.keys(sites)) {
    const available = totals.get(site) ?? 0;
    if (available > 0 && (!best || available > best.available))
      best = { site, available, ...sites[site]! };
  }
  return best;
}
