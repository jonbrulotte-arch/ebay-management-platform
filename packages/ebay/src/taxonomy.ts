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

/** The marketplace whose category tree holds eBay Motors (Parts & Accessories). */
export const MOTORS_MARKETPLACE = 'EBAY_MOTORS_US';

/** eBay Taxonomy API: the US category tree (0) unless another tree ID is given. */
export class TaxonomyClient {
  constructor(
    private readonly rest: EbayRestClient,
    private readonly categoryTreeId = '0',
  ) {}

  /** The category tree ID for a marketplace, e.g. EBAY_MOTORS_US. */
  async defaultTreeId(marketplaceId: string): Promise<string> {
    const res = await this.rest.get<{ categoryTreeId?: string }>(
      'api',
      '/commerce/taxonomy/v1/get_default_category_tree_id',
      { marketplace_id: marketplaceId },
    );
    if (!res.categoryTreeId) throw new Error(`eBay gave no category tree for ${marketplaceId}`);
    return res.categoryTreeId;
  }

  async aspects(categoryId: string, treeId = this.categoryTreeId): Promise<CategoryAspect[]> {
    const res = await this.rest.get<AspectResponse>(
      'api',
      `/commerce/taxonomy/v1/category_tree/${treeId}/get_item_aspects_for_category`,
      { category_id: categoryId },
    );
    return parseAspects(res);
  }

  /** The whole category tree, flattened (about 20,000 categories on the US site). */
  async categories(
    treeId = this.categoryTreeId,
  ): Promise<{ version: string; categories: EbayCategory[] }> {
    const res = await this.rest.get<{ categoryTreeVersion?: string; rootCategoryNode: TreeNode }>(
      'api',
      `/commerce/taxonomy/v1/category_tree/${treeId}`,
    );
    return {
      version: res.categoryTreeVersion ?? '',
      categories: flattenCategoryTree(res.rootCategoryNode),
    };
  }

  /** eBay's suggested categories for a phrase such as a product name. */
  async suggest(q: string, treeId = this.categoryTreeId): Promise<CategorySuggestion[]> {
    const res = await this.rest.get<SuggestionResponse>(
      'api',
      `/commerce/taxonomy/v1/category_tree/${treeId}/get_category_suggestions`,
      { q },
    );
    return parseSuggestions(res);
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

/** One eBay category, flattened from the category tree. */
export interface EbayCategory {
  categoryId: string;
  name: string;
  /** Names from the top level down, e.g. "eBay Motors > Tools & Supplies > Tire Repair Kits & Tools". */
  path: string;
  parentId: string | null;
  /** Only leaf categories can hold listings. */
  leaf: boolean;
  level: number;
}

interface TreeNode {
  category: { categoryId: string; categoryName: string };
  categoryTreeNodeLevel?: number;
  leafCategoryTreeNode?: boolean;
  childCategoryTreeNodes?: TreeNode[];
}

interface SuggestionResponse {
  categorySuggestions?: {
    category: { categoryId: string; categoryName: string };
    categoryTreeNodeAncestors?: {
      categoryId: string;
      categoryName: string;
      categoryTreeNodeLevel: number;
    }[];
  }[];
}

export interface CategorySuggestion {
  categoryId: string;
  name: string;
  path: string;
}

/** Flatten eBay's nested category tree (the root node itself is not a category). Exported for tests. */
export function flattenCategoryTree(root: TreeNode): EbayCategory[] {
  const out: EbayCategory[] = [];
  const walk = (node: TreeNode, parent: EbayCategory | null) => {
    for (const child of node.childCategoryTreeNodes ?? []) {
      const c: EbayCategory = {
        categoryId: child.category.categoryId,
        name: child.category.categoryName,
        path: parent
          ? `${parent.path} > ${child.category.categoryName}`
          : child.category.categoryName,
        parentId: parent?.categoryId ?? null,
        leaf: child.leafCategoryTreeNode === true || !child.childCategoryTreeNodes?.length,
        level: child.categoryTreeNodeLevel ?? (parent ? parent.level + 1 : 1),
      };
      out.push(c);
      walk(child, c);
    }
  };
  walk(root, null);
  return out;
}

export function parseSuggestions(res: SuggestionResponse): CategorySuggestion[] {
  return (res.categorySuggestions ?? []).map((s) => {
    const ancestors = [...(s.categoryTreeNodeAncestors ?? [])]
      .sort((a, b) => a.categoryTreeNodeLevel - b.categoryTreeNodeLevel)
      .map((a) => a.categoryName);
    return {
      categoryId: s.category.categoryId,
      name: s.category.categoryName,
      path: [...ancestors, s.category.categoryName].join(' > '),
    };
  });
}
