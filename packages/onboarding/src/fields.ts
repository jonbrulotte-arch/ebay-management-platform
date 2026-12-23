/** Salsify properties read by onboarding (in addition to @emp/salsify's F). Case-sensitive. */
export const OF = {
  parentId: 'salsify:parent_id',
  level: 'DATA_INHERITANCE_HIERARCHY_LEVEL',
  marketplaceImages: 'Marketplace Image URLs',
  websiteMainImage: 'JSP Website Asset: Main Image',
  websiteProductImages: 'JSP Website Asset: Product Images',
  websiteDetailImages: 'JSP Website Asset: Detail Images',
  /** Ship-method properties, in the order they are tried. */
  shipMethods: [
    'eBay: Ship Method',
    'eBay Ship Method',
    'Shipping: Method Override',
    'Ship Method',
  ],
  color: 'Color',
  material: 'Material',
  size: 'Size',
  gloveSize: 'Glove Size',
  apparelSize: 'Apparel Size',
  countryOfOrigin: 'Country of Origin',
  warranty: 'Warranty',
  whatsInTheBox: "What's in the Box",
  prop65Text: 'Prop 65 Text',
  needsProp65: 'Needs Prop 65 Warning?',
  featureBullets: 'Feature Bullets',
  video: 'Video',
  sizingChart: 'Sizing Chart',
  relatedItems: 'Related Items',
  digitalAssets: 'salsify:digital_assets',
} as const;

/** Properties that can be a variation axis, in priority order (the first of equivalent axes wins). */
export const AXIS_CANDIDATES = [OF.color, OF.gloveSize, OF.apparelSize, OF.size] as const;

/** Inventory Status values that keep a product off eBay. */
export const BLOCKING_STATUSES = ['discontinued', 'customer restricted'] as const;
