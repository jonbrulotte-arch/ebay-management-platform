/** Returns and cases from eBay's Post-Order API: what needs a response, and why items come back. */
import { and, desc, eq, gte, isNotNull, sql } from 'drizzle-orm';
import { ebayCase, ebayListing, ebayReturn, type Db } from '@emp/db';
import type { PostOrderClient } from '@emp/ebay';
import { syncAlerts, type AlertInput } from '@emp/ops';

export const RETURNS_LOOKBACK_DAYS = 120;

export interface ReturnsDeps {
  db: Db;
  postOrder: Pick<PostOrderClient, 'searchReturns' | 'searchCases'>;
  now?: () => Date;
}

/** "DOES_NOT_FIT" → "Does not fit". */
export const humanize = (s: string | null | undefined) =>
  s
    ? s
        .toLowerCase()
        .replace(/_/g, ' ')
        .replace(/^./, (c) => c.toUpperCase())
    : '—';

/** eBay's next step for the seller, e.g. SELLER_ISSUE_REFUND → "Issue refund". */
export const nextStep = (action: string | null) => humanize(action?.replace(/^SELLER_/, ''));

const NO_ACTION = new Set(['', 'NONE', 'NO_ACTION']);
export const needsSellerAction = (action: string | null) =>
  !!action && !NO_ACTION.has(action.toUpperCase());
export const isClosed = (state: string | null) => /CLOSED/i.test(state ?? '');

const easternDay = (d: Date) =>
  d.toLocaleString('en-US', {
    timeZone: 'America/New_York',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
const money = (v: number | null, cur: string | null) =>
  v === null ? null : `${cur && cur !== 'USD' ? `${cur} ` : '$'}${v.toFixed(2)}`;

/** Every few hours: store returns and cases from the last 120 days and sync their alerts. */
export async function refreshReturns(deps: ReturnsDeps) {
  const now = deps.now?.() ?? new Date();
  const from = new Date(now.getTime() - RETURNS_LOOKBACK_DAYS * 86_400_000);
  const returns = await deps.postOrder.searchReturns(from, now);
  const cases = await deps.postOrder.searchCases(from, now);
  const d = (s: string | null) => (s ? new Date(s) : null);
  for (const r of returns) {
    const set = {
      orderId: r.orderId,
      itemId: r.itemId,
      quantity: r.quantity,
      reason: r.reason,
      reasonType: r.reasonType,
      type: r.type,
      state: r.state,
      status: r.status,
      createdAt: d(r.createdAt),
      sellerAction: r.sellerAction,
      respondBy: d(r.respondBy),
      refund: r.refund === null ? null : r.refund.toFixed(2),
      currency: r.currency,
      caseId: r.caseId,
      updatedAt: now,
    };
    await deps.db
      .insert(ebayReturn)
      .values({ returnId: r.returnId, ...set })
      .onConflictDoUpdate({ target: ebayReturn.returnId, set });
  }
  for (const c of cases) {
    const set = {
      caseType: c.caseType,
      status: c.status,
      itemId: c.itemId,
      claimAmount: c.claimAmount === null ? null : c.claimAmount.toFixed(2),
      currency: c.currency,
      createdAt: d(c.createdAt),
      respondBy: d(c.respondBy),
      updatedAt: now,
    };
    await deps.db
      .insert(ebayCase)
      .values({ caseId: c.caseId, ...set })
      .onConflictDoUpdate({ target: ebayCase.caseId, set });
  }
  const titles = new Map(
    (
      await deps.db
        .select({ itemId: ebayListing.itemId, title: ebayListing.title, sku: ebayListing.sku })
        .from(ebayListing)
    ).map((l) => [l.itemId, l.sku ? `${l.title} (${l.sku})` : l.title]),
  );
  const alerts: AlertInput[] = [];
  let action = 0;
  for (const r of returns) {
    if (isClosed(r.state) || !needsSellerAction(r.sellerAction)) continue;
    action++;
    const due = r.respondBy ? new Date(r.respondBy) : null;
    const urgent = !!due && due.getTime() - now.getTime() < 24 * 3_600_000;
    alerts.push({
      key: `returns:return:${r.returnId}`,
      category: 'returns',
      severity: urgent ? 'critical' : 'warning',
      title: `Return ${r.returnId} needs a response${due ? ` by ${easternDay(due)} ET` : ''}`,
      detail: [
        titles.get(r.itemId ?? '') ?? (r.itemId ? `Item ${r.itemId}` : null),
        humanize(r.reason),
        nextStep(r.sellerAction),
        money(r.refund, r.currency),
      ]
        .filter(Boolean)
        .join(' · '),
      link: '/returns?view=action',
    });
  }
  let open = 0;
  for (const c of cases) {
    if (isClosed(c.status)) continue;
    open++;
    alerts.push({
      key: `returns:case:${c.caseId}`,
      category: 'returns',
      severity: 'critical',
      title: `Open case ${c.caseId}${c.caseType ? ` (${humanize(c.caseType)})` : ''}`,
      detail: [
        titles.get(c.itemId ?? '') ?? (c.itemId ? `Item ${c.itemId}` : null),
        money(c.claimAmount, c.currency) ? `claim ${money(c.claimAmount, c.currency)}` : null,
        c.respondBy ? `respond by ${easternDay(new Date(c.respondBy))} ET` : null,
      ]
        .filter(Boolean)
        .join(' · '),
      link: '/returns?view=cases',
    });
  }
  await syncAlerts(deps.db, 'returns:', alerts, now);
  return { returns: returns.length, needsResponse: action, cases: cases.length, openCases: open };
}

export type ReturnView = 'action' | 'open' | 'all';

const listingCols = {
  sku: sql<string | null>`${ebayListing.sku}`,
  title: sql<string | null>`${ebayListing.title}`,
};

export async function listReturns(db: Db, view: ReturnView) {
  const rows = await db
    .select({ r: ebayReturn, ...listingCols })
    .from(ebayReturn)
    .leftJoin(ebayListing, eq(ebayListing.itemId, ebayReturn.itemId))
    .orderBy(desc(ebayReturn.createdAt))
    .limit(1000);
  return rows
    .filter(({ r }) =>
      view === 'all'
        ? true
        : view === 'open'
          ? !isClosed(r.state)
          : !isClosed(r.state) && needsSellerAction(r.sellerAction),
    )
    .sort((a, b) =>
      view === 'action'
        ? (a.r.respondBy?.getTime() ?? Infinity) - (b.r.respondBy?.getTime() ?? Infinity)
        : 0,
    );
}

export async function listCases(db: Db) {
  const rows = await db
    .select({ c: ebayCase, ...listingCols })
    .from(ebayCase)
    .leftJoin(ebayListing, eq(ebayListing.itemId, ebayCase.itemId))
    .orderBy(desc(ebayCase.createdAt))
    .limit(500);
  // Open cases first.
  return [
    ...rows.filter((x) => !isClosed(x.c.status)),
    ...rows.filter((x) => isClosed(x.c.status)),
  ];
}

export interface ReasonRow {
  itemId: string;
  sku: string | null;
  title: string | null;
  returns: number;
  units: number;
  refunds: number;
  notAsDescribed: number;
  reasons: { reason: string; count: number }[];
}

/** Returns per listing over the last `days`, most returned first. */
export async function returnReasons(db: Db, days = 90, now = new Date()): Promise<ReasonRow[]> {
  const rows = await db
    .select({ r: ebayReturn, ...listingCols })
    .from(ebayReturn)
    .leftJoin(ebayListing, eq(ebayListing.itemId, ebayReturn.itemId))
    .where(
      and(
        isNotNull(ebayReturn.itemId),
        gte(ebayReturn.createdAt, new Date(now.getTime() - days * 86_400_000)),
      ),
    );
  const by = new Map<string, ReasonRow & { counts: Map<string, number> }>();
  for (const { r, sku, title } of rows) {
    const row =
      by.get(r.itemId!) ??
      ({
        itemId: r.itemId!,
        sku,
        title,
        returns: 0,
        units: 0,
        refunds: 0,
        notAsDescribed: 0,
        reasons: [],
        counts: new Map(),
      } as ReasonRow & { counts: Map<string, number> });
    row.returns++;
    row.units += r.quantity ?? 1;
    row.refunds += r.refund ? Number(r.refund) : 0;
    if (r.reasonType === 'SNAD') row.notAsDescribed++;
    const reason = humanize(r.reason);
    row.counts.set(reason, (row.counts.get(reason) ?? 0) + 1);
    by.set(r.itemId!, row);
  }
  return [...by.values()]
    .map(({ counts, ...row }) => ({
      ...row,
      reasons: [...counts]
        .map(([reason, count]) => ({ reason, count }))
        .sort((a, b) => b.count - a.count),
    }))
    .sort((a, b) => b.returns - a.returns || b.refunds - a.refunds);
}

/** Headline numbers for the Returns page and the weekly email. */
export async function returnsSummary(db: Db, now = new Date()) {
  const since = new Date(now.getTime() - 30 * 86_400_000);
  const returns = await db.select().from(ebayReturn);
  const cases = await db.select().from(ebayCase);
  const recent = returns.filter((r) => r.createdAt && r.createdAt >= since);
  return {
    open: returns.filter((r) => !isClosed(r.state)).length,
    needsResponse: returns.filter((r) => !isClosed(r.state) && needsSellerAction(r.sellerAction))
      .length,
    openCases: cases.filter((c) => !isClosed(c.status)).length,
    last30: recent.length,
    refunds30: recent.reduce((a, r) => a + (r.refund ? Number(r.refund) : 0), 0),
    cases30: cases.filter((c) => c.createdAt && c.createdAt >= since).length,
    lastRead:
      returns.concat().sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())[0]
        ?.updatedAt ?? null,
  };
}
