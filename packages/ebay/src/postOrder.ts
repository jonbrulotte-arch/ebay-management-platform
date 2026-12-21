/**
 * Post-Order API v2: returns and cases (not-received / not-as-described claims). Needs a client
 * built with `authScheme: 'IAF'`. Buyer names are deliberately not read.
 */
import type { EbayRestClient } from './rest';

type J = Record<string, unknown>;
const obj = (v: unknown): J => (v && typeof v === 'object' ? (v as J) : {});
const str = (v: unknown): string | null =>
  typeof v === 'string' && v.trim() ? v : typeof v === 'number' ? String(v) : null;
/** eBay dates come as { value: "2026-12-01T10:00:00.000Z" } or a plain string. */
const date = (v: unknown): string | null => str(obj(v).value) ?? str(v);
const amount = (v: unknown): { value: number | null; currency: string | null } => {
  const o = obj(v);
  const n = Number(o.value);
  return {
    value: o.value !== undefined && Number.isFinite(n) ? n : null,
    currency: str(o.currency),
  };
};

export interface ReturnRequest {
  returnId: string;
  orderId: string | null;
  itemId: string | null;
  transactionId: string | null;
  quantity: number | null;
  /** e.g. NOT_AS_DESCRIBED, DOES_NOT_FIT. */
  reason: string | null;
  /** e.g. SNAD (not as described) or REMORSE. */
  reasonType: string | null;
  /** e.g. MONEY_BACK, REPLACEMENT. */
  type: string | null;
  state: string | null;
  status: string | null;
  createdAt: string | null;
  /** What eBay is waiting for the seller to do, if anything. */
  sellerAction: string | null;
  respondBy: string | null;
  refund: number | null;
  currency: string | null;
  caseId: string | null;
}

/** Exported for tests. */
export function parseReturn(m: J): ReturnRequest {
  const ci = obj(m.creationInfo);
  const item = obj(ci.item);
  const due = obj(m.sellerResponseDue);
  const refund = obj(m.sellerTotalRefund);
  const actual = amount(refund.actualRefundAmount);
  const est = amount(refund.estimatedRefundAmount);
  const qty = Number(item.returnQuantity);
  return {
    returnId: String(m.returnId ?? ''),
    orderId: str(m.orderId),
    itemId: str(item.itemId),
    transactionId: str(item.transactionId),
    quantity: Number.isFinite(qty) && item.returnQuantity !== undefined ? qty : null,
    reason: str(ci.reason),
    reasonType: str(ci.reasonType),
    type: str(ci.type),
    state: str(m.state),
    status: str(m.status),
    createdAt: date(ci.creationDate),
    sellerAction: str(due.activityDue),
    respondBy: date(due.respondByDate),
    refund: actual.value ?? est.value,
    currency: actual.currency ?? est.currency,
    caseId: str(obj(m.escalationInfo).caseId),
  };
}

export interface CaseSummary {
  caseId: string;
  caseType: string | null;
  status: string | null;
  itemId: string | null;
  transactionId: string | null;
  claimAmount: number | null;
  currency: string | null;
  createdAt: string | null;
  respondBy: string | null;
}

/** Exported for tests. */
export function parseCase(m: J): CaseSummary {
  const claim = amount(m.claimAmount);
  return {
    caseId: String(m.caseId ?? ''),
    caseType: str(m.caseType),
    status: str(m.caseStatusEnum) ?? str(m.status),
    itemId: str(m.itemId),
    transactionId: str(m.transactionId),
    claimAmount: claim.value,
    currency: claim.currency,
    createdAt: date(m.creationDate),
    respondBy: date(m.respondByDate),
  };
}

const PAGE = 200;

export class PostOrderClient {
  constructor(private readonly rest: EbayRestClient) {}

  /** Returns created since `from` (eBay keeps 18 months), as the seller. */
  async searchReturns(from: Date, to: Date = new Date()): Promise<ReturnRequest[]> {
    const out: ReturnRequest[] = [];
    for (let offset = 1; ; offset++) {
      const body = await this.rest.getOptional<J>('api', '/post-order/v2/return/search', {
        creation_date_range_from: from.toISOString(),
        creation_date_range_to: to.toISOString(),
        role: 'SELLER',
        limit: String(PAGE),
        offset: String(offset),
      });
      const members = ((body?.members as J[] | undefined) ?? []).map(parseReturn);
      out.push(...members.filter((r) => r.returnId));
      const pages = Number(obj(body?.paginationOutput).totalPages ?? 1);
      if (!members.length || offset >= pages) return out;
    }
  }

  /** Cases (item not received / not as described claims) created since `from`. */
  async searchCases(from: Date, to: Date = new Date()): Promise<CaseSummary[]> {
    const out: CaseSummary[] = [];
    for (let offset = 1; ; offset++) {
      const body = await this.rest.getOptional<J>('api', '/post-order/v2/casemanagement/search', {
        case_creation_date_range_from: from.toISOString(),
        case_creation_date_range_to: to.toISOString(),
        limit: String(PAGE),
        offset: String(offset),
      });
      const members = ((body?.members as J[] | undefined) ?? []).map(parseCase);
      out.push(...members.filter((c) => c.caseId));
      const pages = Number(obj(body?.paginationOutput).totalPages ?? 1);
      if (!members.length || offset >= pages) return out;
    }
  }
}
