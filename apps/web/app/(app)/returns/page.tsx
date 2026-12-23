import Link from 'next/link';
import {
  humanize,
  isClosed,
  listCases,
  listReturns,
  needsSellerAction,
  nextStep,
  returnReasons,
  returnsSummary,
} from '@emp/insights';
import { EmptyRow, Page, Table, Td, Th, Tr } from '@/components/page';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { requireUser } from '@/lib/auth';
import { db } from '@/lib/server';
import { cn, formatDate, formatDateTime } from '@/lib/utils';

export const dynamic = 'force-dynamic';

const VIEWS = {
  action: 'Needs a response',
  open: 'Open returns',
  cases: 'Cases',
  reasons: 'Reasons by listing',
  all: 'All returns',
} as const;
type View = keyof typeof VIEWS;

const money = (v: string | number | null) =>
  v === null ? '—' : Number(v).toLocaleString('en-US', { style: 'currency', currency: 'USD' });

function Stat({ label, value, tone }: { label: string; value: string; tone?: 'bad' }) {
  return (
    <Card>
      <CardContent className="space-y-1 p-4">
        <div className="text-xs font-medium text-gray-500 uppercase">{label}</div>
        <div className={cn('text-2xl font-semibold', tone ? 'text-red-700' : 'text-gray-900')}>
          {value}
        </div>
      </CardContent>
    </Card>
  );
}

function Item({
  itemId,
  title,
  sku,
}: {
  itemId: string | null;
  title: string | null;
  sku: string | null;
}) {
  if (!itemId) return <span className="text-gray-400">—</span>;
  return (
    <>
      <a
        href={`https://www.ebay.com/itm/${itemId}`}
        target="_blank"
        rel="noreferrer"
        className="text-blue-600 hover:underline"
      >
        {title ?? itemId}
      </a>
      <div className="text-xs text-gray-500">
        {sku ? `${sku} · ` : ''}
        {itemId}
      </div>
    </>
  );
}

function Due({ at }: { at: Date | null }) {
  if (!at) return <span className="text-gray-400">—</span>;
  const hours = (at.getTime() - Date.now()) / 3_600_000;
  return (
    <span className={cn('whitespace-nowrap', hours < 24 && 'font-medium text-red-700')}>
      {formatDateTime(at)}
    </span>
  );
}

export default async function ReturnsPage({
  searchParams,
}: {
  searchParams: Promise<{ view?: string }>;
}) {
  await requireUser('returns.view');
  const { view: raw } = await searchParams;
  const view: View = raw && raw in VIEWS ? (raw as View) : 'action';
  const summary = await returnsSummary(db());
  const counts: Partial<Record<View, number>> = {
    action: summary.needsResponse,
    open: summary.open,
    cases: summary.openCases,
  };

  return (
    <Page
      title="Returns"
      description={
        <>
          Returns and cases from eBay, read every 4 hours
          {summary.lastRead ? ` (last ${formatDateTime(summary.lastRead)})` : ''}. Respond in Seller
          Hub; a return due within a day, or an open case, raises a critical alert.
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
        <Stat
          label="Need a response"
          value={String(summary.needsResponse)}
          tone={summary.needsResponse ? 'bad' : undefined}
        />
        <Stat
          label="Open cases"
          value={String(summary.openCases)}
          tone={summary.openCases ? 'bad' : undefined}
        />
        <Stat label="Open returns" value={String(summary.open)} />
        <Stat label="Returns, 30 days" value={String(summary.last30)} />
        <Stat label="Refunds, 30 days" value={money(summary.refunds30)} />
      </div>

      <nav className="flex flex-wrap gap-2 border-b border-gray-200 pb-3">
        {(Object.keys(VIEWS) as View[]).map((v) => (
          <Link
            key={v}
            href={`/returns?view=${v}`}
            className={cn(
              'rounded-md px-3 py-1.5 text-sm',
              view === v
                ? 'bg-gray-200 font-medium text-gray-900'
                : 'text-gray-600 hover:bg-gray-100',
            )}
          >
            {VIEWS[v]}
            {counts[v] !== undefined ? (
              <span
                className={cn(
                  'ml-2 rounded-full px-2 text-xs font-medium',
                  counts[v] && v !== 'open'
                    ? 'bg-red-100 text-red-800'
                    : 'bg-gray-100 text-gray-600',
                )}
              >
                {counts[v]}
              </span>
            ) : null}
          </Link>
        ))}
      </nav>

      {view === 'cases' ? (
        <CasesTable />
      ) : view === 'reasons' ? (
        <ReasonsTable />
      ) : (
        <ReturnsTable view={view} />
      )}
    </Page>
  );
}

async function ReturnsTable({ view }: { view: 'action' | 'open' | 'all' }) {
  const rows = await listReturns(db(), view);
  return (
    <Table>
      <thead>
        <tr>
          <Th>Return</Th>
          <Th>Listing</Th>
          <Th>Reason</Th>
          <Th>Status</Th>
          <Th>{view === 'action' ? 'Your next step' : 'Opened'}</Th>
          <Th>Respond by</Th>
          <Th className="text-right">Refund</Th>
        </tr>
      </thead>
      <tbody>
        {rows.length ? (
          rows.map(({ r, sku, title }) => (
            <Tr key={r.returnId}>
              <Td className="whitespace-nowrap">
                {r.returnId}
                <div className="text-xs text-gray-500">Order {r.orderId ?? '—'}</div>
              </Td>
              <Td className="min-w-64">
                <Item itemId={r.itemId} title={title} sku={sku} />
              </Td>
              <Td>
                {humanize(r.reason)}
                {r.reasonType === 'SNAD' ? (
                  <Badge variant="warning" className="ml-2">
                    Not as described
                  </Badge>
                ) : null}
                <div className="text-xs text-gray-500">
                  {r.quantity ?? 1} unit{(r.quantity ?? 1) === 1 ? '' : 's'} · {humanize(r.type)}
                </div>
              </Td>
              <Td>
                <Badge
                  variant={isClosed(r.state) ? 'secondary' : 'default'}
                  className="whitespace-nowrap"
                >
                  {humanize(r.state)}
                </Badge>
                {r.caseId ? <div className="text-xs text-red-700">Case {r.caseId}</div> : null}
              </Td>
              <Td className="whitespace-nowrap">
                {view === 'action'
                  ? needsSellerAction(r.sellerAction)
                    ? nextStep(r.sellerAction)
                    : '—'
                  : formatDate(r.createdAt)}
              </Td>
              <Td>
                {needsSellerAction(r.sellerAction) && !isClosed(r.state) ? (
                  <Due at={r.respondBy} />
                ) : (
                  <span className="text-gray-400">—</span>
                )}
              </Td>
              <Td className="text-right">{money(r.refund)}</Td>
            </Tr>
          ))
        ) : (
          <EmptyRow cols={7}>
            {view === 'action' ? 'Nothing is waiting on you.' : 'No returns.'}
          </EmptyRow>
        )}
      </tbody>
    </Table>
  );
}

async function CasesTable() {
  const rows = await listCases(db());
  return (
    <Table>
      <thead>
        <tr>
          <Th>Case</Th>
          <Th>Listing</Th>
          <Th>Type</Th>
          <Th>Status</Th>
          <Th>Opened</Th>
          <Th>Respond by</Th>
          <Th className="text-right">Claim</Th>
        </tr>
      </thead>
      <tbody>
        {rows.length ? (
          rows.map(({ c, sku, title }) => (
            <Tr key={c.caseId}>
              <Td className="whitespace-nowrap">{c.caseId}</Td>
              <Td className="min-w-64">
                <Item itemId={c.itemId} title={title} sku={sku} />
              </Td>
              <Td>{humanize(c.caseType)}</Td>
              <Td>
                <Badge variant={isClosed(c.status) ? 'secondary' : 'destructive'}>
                  {humanize(c.status)}
                </Badge>
              </Td>
              <Td className="whitespace-nowrap">{formatDate(c.createdAt)}</Td>
              <Td>{isClosed(c.status) ? '—' : <Due at={c.respondBy} />}</Td>
              <Td className="text-right">{money(c.claimAmount)}</Td>
            </Tr>
          ))
        ) : (
          <EmptyRow cols={7}>No cases in the last 120 days.</EmptyRow>
        )}
      </tbody>
    </Table>
  );
}

async function ReasonsTable() {
  const rows = await returnReasons(db());
  return (
    <>
      <p className="text-sm text-gray-500">
        Returns per listing over the last 90 days. Many “not as described” returns usually mean the
        title, photos or item specifics need fixing.
      </p>
      <Table>
        <thead>
          <tr>
            <Th>Listing</Th>
            <Th className="text-right">Returns</Th>
            <Th className="text-right">Units</Th>
            <Th className="text-right">Not as described</Th>
            <Th>Reasons</Th>
            <Th className="text-right">Refunds</Th>
          </tr>
        </thead>
        <tbody>
          {rows.length ? (
            rows.slice(0, 300).map((r) => (
              <Tr key={r.itemId}>
                <Td className="min-w-64">
                  <Item itemId={r.itemId} title={r.title} sku={r.sku} />
                </Td>
                <Td className="text-right">{r.returns}</Td>
                <Td className="text-right">{r.units}</Td>
                <Td className={cn('text-right', r.notAsDescribed && 'font-medium text-red-700')}>
                  {r.notAsDescribed}
                </Td>
                <Td className="text-gray-700">
                  {r.reasons.map((x) => `${x.reason} (${x.count})`).join(', ')}
                </Td>
                <Td className="text-right">{money(r.refunds)}</Td>
              </Tr>
            ))
          ) : (
            <EmptyRow cols={6}>No returns in the last 90 days.</EmptyRow>
          )}
        </tbody>
      </Table>
    </>
  );
}
