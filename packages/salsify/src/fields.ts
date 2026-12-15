/**
 * Salsify property names used by the platform. These are org-specific and case-sensitive; they were
 * confirmed against the live org in December 2026. A startup check (assertSchema) warns when any
 * of them disappears.
 */
export const F = {
  id: 'salsify:id',
  updatedAt: 'salsify:updated_at',
  version: 'salsify:version',
  partNumber: 'Part Number',
  brand: 'Brand',
  upc: 'UPC',
  itemName: 'Item Name', // localized
  productDescription: 'Product Description', // localized
  featureBullets: 'Feature Bullets', // localized, string[]
  jspCategory: 'JSP Category', // "A|B|C", single or multi-valued
  inventoryStatus: 'Inventory Status',
  availableInventory: 'Available Inventory',
  mainImage: 'Main Image',
  productImages: 'Product Images',
  detailImages: 'Detail Images',
  actionImages: 'Action Images',
  ebayId: 'eBay ID',
  ebayItemTitle: 'eBay Item Title',
  ebayStatus: 'eBay Status',
  ebayCategoryNumber: 'eBay Category Number',
  ebayCategoryName: 'eBay Category Name',
  ebayPrice: 'eBay Price',
  ebayPriceReady: 'eBay: Price Ready',
  ebayShipMethod: 'eBay Ship Method',
} as const;

/** Fields reported in the Phase 0 field-coverage report. */
export const COVERAGE_FIELDS = [
  F.itemName,
  F.productDescription,
  F.featureBullets,
  F.jspCategory,
  F.brand,
  F.upc,
  F.partNumber,
  F.mainImage,
  F.productImages,
  F.availableInventory,
  F.ebayId,
  F.ebayItemTitle,
  F.ebayStatus,
  F.ebayCategoryNumber,
  F.ebayPrice,
  F.ebayPriceReady,
  F.ebayShipMethod,
  'Color',
  'Material',
  'Country of Origin',
  'Warranty',
  "What's in the Box",
  'Item Weight (Pounds)',
] as const;
