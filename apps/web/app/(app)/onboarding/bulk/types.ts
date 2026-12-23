/** Data the bulk editor page hands to the grid (plain JSON, no functions). */

export interface BulkColumn {
  /** "title", "categoryId", "shippingPolicyId" or "spec:<item specific>". */
  key: string;
  label: string;
  required: boolean;
  recommended: boolean;
  multiValued: boolean;
  /** eBay's values to suggest (capped). */
  values: string[];
  /** Shown without "Show all item specifics". */
  main: boolean;
  /** A drop-down column: its choices (an empty value means automatic). */
  options?: { value: string; label: string }[];
}

export interface BulkRow {
  id: number;
  skus: string;
  /** The listing's title as it stands (override, else from Salsify). */
  title: string;
  state: string;
  stateLabel: string;
  categoryName: string | null;
  /** Problems still to fix, e.g. { field: "itemSpecifics.Type", message: "…" }. */
  errors: { field: string; message: string }[];
  /** Column key → the value the listing has now (shown greyed when there is no override). */
  current: Record<string, string>;
  /** Column key → the override saved on the platform (what the cell holds). */
  overrides: Record<string, string>;
  /** Column keys that can't be set on this listing (not in its category, or a variation axis). */
  locked: string[];
}
