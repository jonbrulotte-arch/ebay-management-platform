/** A Salsify product reduced to the fields the platform cares about (see @emp/salsify normalize). */
export interface ProductSnapshot {
  salsifyId: string;
  partNumber: string | null;
  ebayId: string | null;
  ebayStatus: string | null;
  ebayItemTitle: string | null;
  ebayCategoryNumber: string | null;
  /** Inventory Status values; the property is multi-valued (e.g. ["Case Pack Program", "Discontinued"]). */
  inventoryStatuses: string[];
  jspCategories: string[];
  updatedAt: string | null;
}

/** A live eBay listing as returned by the Trading API (see @emp/ebay). */
export interface LiveListing {
  itemId: string;
  sku: string | null;
  /** SKUs of the variations, for multi-variation listings (empty otherwise). */
  variationSkus: string[];
  title: string;
  price: number | null;
  currency: string | null;
  quantityAvailable: number | null;
  categoryId: string | null;
  /** When the listing went live (ISO time), if eBay said. */
  startTime?: string | null;
}
