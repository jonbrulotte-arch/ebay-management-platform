import type { LiveListing, ProductSnapshot } from './types';

export type IssueType =
  | 'SALSIFY_ACTIVE_NOT_LIVE'
  | 'LIVE_NOT_ACTIVE_IN_SALSIFY'
  | 'LIVE_UNMATCHED'
  | 'MISSING_EBAY_ID'
  | 'EBAY_ID_MISMATCH'
  | 'DUPLICATE_EBAY_ID'
  | 'DISCONTINUED_BUT_LIVE'
  | 'TITLE_DRIFT';

export type Severity = 'error' | 'warning';

export interface ReconciliationIssue {
  type: IssueType;
  severity: Severity;
  salsifyId: string | null;
  ebayItemId: string | null;
  detail: string;
  /** A machine-readable fix to apply to Salsify, when one is obvious. */
  suggestedFix: { property: string; value: string | null } | null;
}

export interface ReconciliationResult {
  summary: {
    salsifyProducts: number;
    salsifyMarkedActive: number;
    liveListings: number;
    matchedByEbayId: number;
    matchedBySku: number;
    issuesByType: Record<IssueType, number>;
  };
  issues: ReconciliationIssue[];
}

const SEVERITY: Record<IssueType, Severity> = {
  SALSIFY_ACTIVE_NOT_LIVE: 'error',
  LIVE_NOT_ACTIVE_IN_SALSIFY: 'error',
  LIVE_UNMATCHED: 'error',
  MISSING_EBAY_ID: 'error',
  EBAY_ID_MISMATCH: 'error',
  // Parent/child variation families (e.g. gloves) can legitimately share one eBay item ID.
  DUPLICATE_EBAY_ID: 'warning',
  DISCONTINUED_BUT_LIVE: 'warning',
  TITLE_DRIFT: 'warning',
};

const isActive = (status: string | null) => (status ?? '').trim().toLowerCase() === 'active';
const isDiscontinued = (statuses: string[]) =>
  statuses.some((s) => s.trim().toLowerCase() === 'discontinued');
const norm = (s: string | null) => (s ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

/**
 * Compare Salsify's view of eBay (eBay ID / eBay Status / eBay Item Title) with what is live on eBay.
 *
 * Matching: a live listing is matched to a Salsify product by `eBay ID` first, then by SKU = Part
 * Number / salsify:id. Pure function: no I/O, so it can be unit-tested and re-run on stored snapshots.
 */
export function reconcile(
  products: ProductSnapshot[],
  listings: LiveListing[],
): ReconciliationResult {
  const issues: ReconciliationIssue[] = [];
  const push = (i: Omit<ReconciliationIssue, 'severity'>) =>
    issues.push({ ...i, severity: SEVERITY[i.type] });

  const liveById = new Map(listings.map((l) => [l.itemId, l]));

  const productsByEbayId = new Map<string, ProductSnapshot[]>();
  const productsBySku = new Map<string, ProductSnapshot>();
  for (const p of products) {
    if (p.ebayId) {
      const list = productsByEbayId.get(p.ebayId) ?? [];
      list.push(p);
      productsByEbayId.set(p.ebayId, list);
    }
    productsBySku.set(p.salsifyId.toLowerCase(), p);
    if (p.partNumber) productsBySku.set(p.partNumber.toLowerCase(), p);
  }

  for (const [ebayId, ps] of productsByEbayId) {
    if (ps.length > 1) {
      for (const p of ps) {
        push({
          type: 'DUPLICATE_EBAY_ID',
          salsifyId: p.salsifyId,
          ebayItemId: ebayId,
          detail: `eBay ID ${ebayId} is also set on ${ps
            .filter((o) => o !== p)
            .map((o) => o.salsifyId)
            .join(', ')} (normal for a variation family such as sizes; otherwise a data error)`,
          suggestedFix: null,
        });
      }
    }
  }

  let matchedByEbayId = 0;
  let matchedBySku = 0;
  const matchedProducts = new Set<string>();

  for (const listing of listings) {
    let product = productsByEbayId.get(listing.itemId)?.[0];
    if (product) {
      matchedByEbayId++;
    } else {
      const skus = [listing.sku, ...listing.variationSkus].filter((s): s is string => !!s);
      const sku = skus.find((s) => productsBySku.has(s.toLowerCase()));
      product = sku ? productsBySku.get(sku.toLowerCase()) : undefined;
      if (product) {
        matchedBySku++;
        if (!product.ebayId) {
          push({
            type: 'MISSING_EBAY_ID',
            salsifyId: product.salsifyId,
            ebayItemId: listing.itemId,
            detail: `Live listing found by SKU ${sku}, but Salsify has no eBay ID`,
            suggestedFix: { property: 'eBay ID', value: listing.itemId },
          });
        } else if (!liveById.has(product.ebayId)) {
          push({
            type: 'EBAY_ID_MISMATCH',
            salsifyId: product.salsifyId,
            ebayItemId: listing.itemId,
            detail: `Salsify eBay ID ${product.ebayId} is not live; live listing for SKU ${sku} is ${listing.itemId}`,
            suggestedFix: { property: 'eBay ID', value: listing.itemId },
          });
        }
      }
    }

    if (!product) {
      push({
        type: 'LIVE_UNMATCHED',
        salsifyId: null,
        ebayItemId: listing.itemId,
        detail: `Live listing "${listing.title}" (SKU ${listing.sku ?? 'none'}) matches no Salsify product`,
        suggestedFix: null,
      });
      continue;
    }

    matchedProducts.add(product.salsifyId);
    // Every product carrying this item ID (variation children) is represented by the live listing.
    for (const sibling of productsByEbayId.get(listing.itemId) ?? []) {
      matchedProducts.add(sibling.salsifyId);
    }

    if (!isActive(product.ebayStatus)) {
      push({
        type: 'LIVE_NOT_ACTIVE_IN_SALSIFY',
        salsifyId: product.salsifyId,
        ebayItemId: listing.itemId,
        detail: `Listing is live but Salsify eBay Status is "${product.ebayStatus ?? ''}"`,
        suggestedFix: { property: 'eBay Status', value: 'Active' },
      });
    }
    if (isDiscontinued(product.inventoryStatuses)) {
      push({
        type: 'DISCONTINUED_BUT_LIVE',
        salsifyId: product.salsifyId,
        ebayItemId: listing.itemId,
        detail:
          'Inventory Status is Discontinued but the listing is live (sell-through or should end?)',
        suggestedFix: null,
      });
    }
    if (product.ebayItemTitle && norm(product.ebayItemTitle) !== norm(listing.title)) {
      push({
        type: 'TITLE_DRIFT',
        salsifyId: product.salsifyId,
        ebayItemId: listing.itemId,
        detail: `eBay title "${listing.title}" ≠ Salsify eBay Item Title "${product.ebayItemTitle}"`,
        suggestedFix: { property: 'eBay Item Title', value: listing.title },
      });
    }
  }

  for (const p of products) {
    // Discontinued products are expected to be off eBay even if eBay Status was never updated.
    if (
      isActive(p.ebayStatus) &&
      !matchedProducts.has(p.salsifyId) &&
      !isDiscontinued(p.inventoryStatuses)
    ) {
      push({
        type: 'SALSIFY_ACTIVE_NOT_LIVE',
        salsifyId: p.salsifyId,
        ebayItemId: p.ebayId,
        detail: p.ebayId
          ? `Salsify says Active, but eBay ID ${p.ebayId} is not a live listing`
          : 'Salsify says Active, but there is no eBay ID and no live listing for this SKU',
        // Exact ended status (Ended / Unsold / Sold out) is confirmed in Phase 0 before any write.
        suggestedFix: { property: 'eBay Status', value: 'Inactive' },
      });
    }
  }

  const issuesByType = Object.fromEntries(
    (Object.keys(SEVERITY) as IssueType[]).map((t) => [t, 0]),
  ) as Record<IssueType, number>;
  for (const i of issues) issuesByType[i.type]++;

  return {
    summary: {
      salsifyProducts: products.length,
      salsifyMarkedActive: products.filter((p) => isActive(p.ebayStatus)).length,
      liveListings: listings.length,
      matchedByEbayId,
      matchedBySku,
      issuesByType,
    },
    issues,
  };
}
