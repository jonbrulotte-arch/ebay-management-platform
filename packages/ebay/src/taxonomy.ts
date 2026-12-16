import type { EbayRestClient } from './rest';

/** An item specific ("aspect") eBay defines for a category. */
export interface CategoryAspect {
  name: string;
  required: boolean;
  /** RECOMMENDED aspects improve search; eBay may require them later. */
  recommended: boolean;
  /** SELECTION_ONLY aspects accept only `values`. */
  selectionOnly: boolean;
  multiValued: boolean;
  /** Can be a variation axis. */
  variationAllowed: boolean;
  values: string[];
}

interface AspectResponse {
  aspects?: {
    localizedAspectName: string;
    aspectConstraint?: {
      aspectRequired?: boolean;
      aspectUsage?: string;
      aspectMode?: string;
      itemToAspectCardinality?: string;
      aspectEnabledForVariations?: boolean;
    };
    aspectValues?: { localizedValue: string }[];
  }[];
}

/** eBay Taxonomy API, US category tree (0). */
export class TaxonomyClient {
  constructor(
    private readonly rest: EbayRestClient,
    private readonly categoryTreeId = '0',
  ) {}

  async aspects(categoryId: string): Promise<CategoryAspect[]> {
    const res = await this.rest.get<AspectResponse>(
      'api',
      `/commerce/taxonomy/v1/category_tree/${this.categoryTreeId}/get_item_aspects_for_category`,
      { category_id: categoryId },
    );
    return parseAspects(res);
  }
}

export function parseAspects(res: AspectResponse): CategoryAspect[] {
  return (res.aspects ?? []).map((a) => ({
    name: a.localizedAspectName,
    required: a.aspectConstraint?.aspectRequired === true,
    recommended: a.aspectConstraint?.aspectUsage === 'RECOMMENDED',
    selectionOnly: a.aspectConstraint?.aspectMode === 'SELECTION_ONLY',
    multiValued: a.aspectConstraint?.itemToAspectCardinality === 'MULTI',
    variationAllowed: a.aspectConstraint?.aspectEnabledForVariations === true,
    values: (a.aspectValues ?? []).map((v) => v.localizedValue),
  }));
}
