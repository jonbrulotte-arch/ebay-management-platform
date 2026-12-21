import Link from 'next/link';
import { Search } from 'lucide-react';
import {
  conversion,
  ctr,
  listingPerformance,
  SEGMENTS,
  segmentNames,
  type PerformanceRow,
  type Segment,
  type Traffic,
} from '@emp/insights';
import { EmptyRow, Page, Table, Td, Th, Tr } from '@/components/page';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { requireUser } from '@/lib/auth';
import { db } from '@/lib/server';
import { cn, formatDate, formatDateTime } from '@/lib/utils';
import { ListingsTabs } from '../tabs';

export const dynamic = 'force-dynamic';

const LIMIT = 500;
const SORTS = {
  sold: { label: 'Sold', key: (r: PerformanceRow) => r.sold, desc: true },
  views: { label: 'Views', key: (r: PerformanceRow) => r.views, desc: true },
  impressions: { label: 'Impressions', key: (r: PerformanceRow) => r.impressions, desc: true },
  ctr: { label: 'Click-through', key: (r: PerformanceRow) => r.ctr ?? -1, desc: false },
  change: { label: 'Views change', key: (r: PerformanceRow) => r.viewsChange ?? 0, desc: false },
} as const;
type Sort = keyof typeof SORTS;
const DEFAULT_SORT: Record<Segment | 'all', Sort> = {
  all: 'sold',
  'not-seen': 'impressions',
  'low-ctr': 'ctr',
  'no-sales': 'views',
  falling: 'change',
  top: 'sold',
};

const int = (v: number) => v.toLocaleString('en-US');
const pct = (v: number | null, digits = 1) => (v === null ? '—' : `${v.toFixed(digits)}%`);
const money = (v: number | null) =>
  v === null ? '—' : v.toLocaleString('en-US', { style: 'currency', currency: 'USD' });

function Change({ now, before }: { now: number | null; before: number | null }) {
  if (now === null || before === null || before === 0) return null;
  const c = (100 * (now - before)) / before;
  return (
    <span className={cn('text-xs', c >= 0 ? 'text-green-700' : 'text-red-700')}>
      {c >= 0 ? '+' : ''}
      {c.toFixed(0)}% vs previous 30 days
    </span>
  );
}

function Stat({
  label,
  value,
  now,
  before,
}: {
  label: string;
  value: string;
  now: number | null;
  before: number | null;
}) {
  return (
    <Card>
      <CardContent className="space-y-1 p-4">
        <div className="text-xs font-medium text-gray-500 uppercase">{label}</div>
        <div className="text-2xl font-semibold text-gray-900">{value}</div>
        <Change now={now} before={before} />
      </CardContent>
    </Card>
  );
}

export default async function PerformancePage({
  searchParams,
}: {
  searchParams: Promise<{ segment?: string; sort?: string; q?: string }>;
}) {
  await requireUser('listings.view');
  const { segment: rawSegment, sort: rawSort, q = '' } = await searchParams;
  const segment = rawSegment && rawSegment in SEGMENTS ? (rawSegment as Segment) : null;
  const sort: Sort =
    rawSort && rawSort in SORTS ? (rawSort as Sort) : DEFAULT_SORT[segment ?? 'all'];
  const perf = await listingPerformance(db());
  const counts = Object.fromEntries(
    segmentNames.map((s) => [s, perf.rows.filter((r) => r.segments.includes(s)).length]),
  ) as Record<Segment, number>;
  const needle = q.trim().toLowerCase();
  const s = SORTS[sort];
  const rows = perf.rows
    .filter((r) => !segment || r.segments.includes(segment))
    .filter(
      (r) =>
        !needle ||
        r.itemId.includes(needle) ||
        (r.sku ?? '').toLowerCase().includes(needle) ||
        r.title.toLowerCase().includes(needle),
    )
    .sort((a, b) => (s.desc ? s.key(b) - s.key(a) : s.key(a) - s.key(b)));
  const href = (over: { segment?: string | null; sort?: string | null }) => {
    const p = new URLSearchParams();
    const seg = over.segment === undefined ? segment : over.segment;
    if (seg) p.set('segment', seg);
    const so = over.sort === undefined ? rawSort : over.sort;
    if (so) p.set('sort', so);
    if (q) p.set('q', q);
    const str = p.toString();
    return `/listings/performance${str ? `?${str}` : ''}`;
  };
  const t: Traffic = perf.totals;
  const pt: Traffic = perf.previousTotals;
  const SortTh = ({ k, children }: { k: Sort; children: React.ReactNode }) => (
    <Th className="text-right">
      <Link
        href={href({ sort: k })}
        className={cn('hover:text-gray-900', sort === k && 'text-blue-600')}
      >
        {children}
      </Link>
    </Th>
  );

  return (
    <Page
      title="Listings"
      description={
        perf.from ? (
          <>
            Impressions, views and sales per live listing, {formatDate(perf.from)} –{' '}
            {formatDate(perf.to)}, compared with the 30 days before. Read daily from eBay; last read{' '}
            {formatDateTime(perf.fetchedAt)}.
          </>
        ) : (
          'Impressions, views and sales per live listing for the last 30 days.'
        )
      }
    >
      <ListingsTabs active="/listings/performance" />

      {!perf.rows.length ? (
        <Card>
          <CardContent className="py-8 text-center text-sm text-gray-500">
            Nothing read from eBay yet. The Listing performance job runs daily at 5:15 AM, or start
            it from Scheduled jobs.
          </CardContent>
        </Card>
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
            <Stat
              label="Impressions"
              value={int(t.impressions)}
              now={t.impressions}
              before={pt.impressions}
            />
            <Stat label="Views" value={int(t.views)} now={t.views} before={pt.views} />
            <Stat
              label="Search click-through"
              value={pct(ctr(t), 2)}
              now={ctr(t)}
              before={ctr(pt)}
            />
            <Stat label="Sold" value={int(t.sold)} now={t.sold} before={pt.sold} />
            <Stat
              label="Conversion"
              value={pct(conversion(t), 2)}
              now={conversion(t)}
              before={conversion(pt)}
            />
          </div>

          <nav className="flex flex-wrap gap-2 border-b border-gray-200 pb-3">
            <Link
              href={href({ segment: null, sort: null })}
              className={cn(
                'rounded-md px-3 py-1.5 text-sm',
                !segment
                  ? 'bg-gray-200 font-medium text-gray-900'
                  : 'text-gray-600 hover:bg-gray-100',
              )}
            >
              All listings
              <span className="ml-2 rounded-full bg-gray-100 px-2 text-xs text-gray-600">
                {int(perf.rows.length)}
              </span>
            </Link>
            {segmentNames.map((k) => (
              <Link
                key={k}
                href={href({ segment: k, sort: null })}
                title={SEGMENTS[k].help}
                className={cn(
                  'rounded-md px-3 py-1.5 text-sm',
                  segment === k
                    ? 'bg-gray-200 font-medium text-gray-900'
                    : 'text-gray-600 hover:bg-gray-100',
                )}
              >
                {SEGMENTS[k].label}
                <span
                  className={cn(
                    'ml-2 rounded-full px-2 text-xs font-medium',
                    k === 'top' ? 'bg-green-100 text-green-800' : 'bg-yellow-100 text-yellow-800',
                  )}
                >
                  {int(counts[k])}
                </span>
              </Link>
            ))}
          </nav>
          {segment ? <p className="text-sm text-gray-500">{SEGMENTS[segment].help}</p> : null}

          <form action="/listings/performance" className="flex flex-wrap items-center gap-3">
            {segment ? <input type="hidden" name="segment" value={segment} /> : null}
            {rawSort ? <input type="hidden" name="sort" value={rawSort} /> : null}
            <Input
              name="q"
              defaultValue={q}
              placeholder="Search SKU, title or item ID"
              className="w-80"
              aria-label="Search listings"
            />
            <Button type="submit" variant="outline">
              <Search className="h-4 w-4" />
              Search
            </Button>
            {rows.length > LIMIT ? (
              <span className="text-sm text-gray-500">
                Showing {LIMIT} of {int(rows.length)}.
              </span>
            ) : null}
          </form>

          <Table>
            <thead>
              <tr>
                <Th>Listing</Th>
                <Th>SKU</Th>
                <Th className="text-right">Price</Th>
                <SortTh k="impressions">Impressions</SortTh>
                <SortTh k="views">Views</SortTh>
                <SortTh k="ctr">Click-through</SortTh>
                <SortTh k="sold">Sold</SortTh>
                <Th className="text-right">Conversion</Th>
                <SortTh k="change">Views vs before</SortTh>
              </tr>
            </thead>
            <tbody>
              {rows.length ? (
                rows.slice(0, LIMIT).map((r) => (
                  <Tr key={r.itemId}>
                    <Td className="min-w-64">
                      <a
                        href={`https://www.ebay.com/itm/${r.itemId}`}
                        target="_blank"
                        rel="noreferrer"
                        className="text-blue-600 hover:underline"
                      >
                        {r.title}
                      </a>
                      <div className="text-xs text-gray-500">{r.itemId}</div>
                    </Td>
                    <Td className="whitespace-nowrap">{r.sku ?? '—'}</Td>
                    <Td className="text-right">{money(r.price)}</Td>
                    <Td className="text-right">{int(r.impressions)}</Td>
                    <Td className="text-right">{int(r.views)}</Td>
                    <Td className="text-right">{pct(r.ctr)}</Td>
                    <Td className="text-right">{int(r.sold)}</Td>
                    <Td className="text-right">{pct(r.conversion)}</Td>
                    <Td
                      className={cn(
                        'text-right',
                        r.viewsChange !== null && r.viewsChange < 0 && 'text-red-700',
                        r.viewsChange !== null && r.viewsChange > 0 && 'text-green-700',
                      )}
                    >
                      {r.viewsChange === null
                        ? '—'
                        : `${r.viewsChange > 0 ? '+' : ''}${r.viewsChange.toFixed(0)}%`}
                    </Td>
                  </Tr>
                ))
              ) : (
                <EmptyRow cols={9}>No listings match.</EmptyRow>
              )}
            </tbody>
          </Table>
        </>
      )}
    </Page>
  );
}
