import type { ShipFromSite } from './settings';

/**
 * Warehouse stock, read from the inventory database's `current_inventory` table. It sets each
 * listing's starting quantity (free stock) and where it ships from (the warehouse with the most).
 */

/** Available stock of one product at one site: quantitysiteN − allocatedsiteN. */
export interface SiteStock {
  site: string;
  available: number;
}

export interface ProductStock {
  /** Free stock across the company: quantity_on_hand − allocated_quantity, never below 0. */
  free: number;
  sites: SiteStock[];
}

export interface InventoryReader {
  /**
   * Stock of each product number found (keys upper-cased). `sites` are the site numbers to read
   * per-site stock for, e.g. ["0", "1", "3"]; it may be empty.
   */
  stock(productNumbers: string[], sites: string[]): Promise<Map<string, ProductStock>>;
}

export interface ShipFromChoice extends ShipFromSite {
  /** The sites at this ZIP code, e.g. ["0", "1"]. */
  sites: string[];
  /** Units available there, summed over those sites and the listing's products. */
  available: number;
}

/**
 * Where to ship from: the location (ZIP code) with the most available stock, adding up the
 * sites that share it and the listing's products. Ties go to the location of the lowest site
 * number. Null when no configured site has stock.
 */
export function pickShipFrom(
  stock: SiteStock[][],
  sites: Record<string, ShipFromSite>,
): ShipFromChoice | null {
  const bySite = new Map<string, number>();
  for (const product of stock)
    for (const s of product)
      if (sites[s.site]) bySite.set(s.site, (bySite.get(s.site) ?? 0) + Math.max(0, s.available));
  // Object.keys lists numeric keys in ascending order, so groups follow the lowest site number.
  const groups = new Map<string, ShipFromChoice>();
  for (const site of Object.keys(sites)) {
    const where = sites[site]!;
    const g = groups.get(where.postalCode) ?? { ...where, sites: [], available: 0 };
    g.sites.push(site);
    g.available += bySite.get(site) ?? 0;
    groups.set(where.postalCode, g);
  }
  let best: ShipFromChoice | null = null;
  for (const g of groups.values())
    if (g.available > 0 && (!best || g.available > best.available)) best = g;
  return best;
}
