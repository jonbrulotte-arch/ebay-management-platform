import type { EbayRestClient } from './rest';

export type PolicyKind = 'fulfillment' | 'return' | 'payment';

export interface BusinessPolicy {
  kind: PolicyKind;
  id: string;
  name: string;
  description: string | null;
}

interface PolicyListResponse {
  fulfillmentPolicies?: RawPolicy[];
  returnPolicies?: RawPolicy[];
  paymentPolicies?: RawPolicy[];
}
interface RawPolicy {
  fulfillmentPolicyId?: string;
  returnPolicyId?: string;
  paymentPolicyId?: string;
  name: string;
  description?: string;
}

/** The seller's business policies (Account API), used as SellerProfiles on new listings. */
export class PoliciesClient {
  constructor(
    private readonly rest: EbayRestClient,
    private readonly marketplaceId = 'EBAY_US',
  ) {}

  async all(): Promise<BusinessPolicy[]> {
    const [f, r, p] = await Promise.all([
      this.list('fulfillment', '/sell/account/v1/fulfillment_policy'),
      this.list('return', '/sell/account/v1/return_policy'),
      this.list('payment', '/sell/account/v1/payment_policy'),
    ]);
    return [...f, ...r, ...p];
  }

  private async list(kind: PolicyKind, path: string): Promise<BusinessPolicy[]> {
    const res = await this.rest.get<PolicyListResponse>('api', path, {
      marketplace_id: this.marketplaceId,
    });
    return parsePolicies(kind, res);
  }
}

export function parsePolicies(kind: PolicyKind, res: PolicyListResponse): BusinessPolicy[] {
  const list =
    kind === 'fulfillment'
      ? res.fulfillmentPolicies
      : kind === 'return'
        ? res.returnPolicies
        : res.paymentPolicies;
  return (list ?? [])
    .map((p) => ({
      kind,
      id: String(p.fulfillmentPolicyId ?? p.returnPolicyId ?? p.paymentPolicyId ?? ''),
      name: p.name,
      description: p.description ?? null,
    }))
    .filter((p) => p.id);
}
