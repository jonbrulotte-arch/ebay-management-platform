import Link from 'next/link';
import { Download, RefreshCw, Search } from 'lucide-react';
import {
  competitorCoverage,
  competitorRows,
  isUndercut,
  ROTATION_DAYS,
  UNDERCUT_PERCENT,
  type CompetitorRow,
} from '@emp/insights';
import { SubmitButton } from '@/components/form';
import { EmptyRow, Page, Table, Td, Th, Tr } from '@/components/page';
import { Button } from '@/components/ui/button';
import { buttonVariants } from '@/components/ui/button-variants';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { can, requireUser } from '@/lib/auth';
import { db } from '@/lib/server';
import { cn, formatDate } from '@/lib/utils';
import { checkNow } from './actions';

export const dynamic = 'force-dynamic';

const VIEWS = {
  undercut: {
    label: 'Undercut',
    test: isUndercut,
    help: `Another seller is more than ${UNDERCUT_PERCENT}% cheaper (their price + shipping vs your price).`,
  },
  close: {
    label: 'Within 5%',
    test: (r: CompetitorRow) => r.gap !== null && r.gap > 0 && r.gap <= UNDERCUT_PERCENT,
    help: 'Another seller is slightly cheaper.',
  },
  cheapest: {
    label: 'You’re cheapest',
    test: (r: CompetitorRow) => r.gap !== null && r.gap <= 0,
    help: 'No other seller is cheaper.',
  },
  alone: {
    label: 'No other sellers',
    test: (r: CompetitorRow) => !r.error && r.competitors === 0,
    help: 'eBay found no other new, fixed-price listing for the UPC.',
  },
  all: { label: 'All', test: () => true, help: '' },
} as const;
type View = keyof typeof VIEWS;

const money = (v: number | null) =>
  v === null ? '—' : v.toLocaleString('en-US', { style: 'currency', currency: 'USD' });

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <Card>
      <CardContent className="space-y-1 p-4">
        <div className="text-xs font-medium text-gray-500 uppercase">{label}</div>
        <div className="text-2xl font-semibold text-gray-900">{value}</div>
      </CardContent>
    </Card>
  );
}

export default async function CompetitorsPage({
  searchParams,
}: {
  searchParams: Promise<{ view?: string; q?: string; ok?: string; error?: string }>;
}) {
  const user = await requireUser('competitors.view');
  const { view: raw, q = '', ok, error } = await searchParams;
  const view: View = raw && raw in VIEWS ? (raw as View) : 'undercut';
  const [all, coverage] = await Promise.all([competitorRows(db()), competitorCoverage(db())]);
  const counts = Object.fromEntries(
    (Object.keys(VIEWS) as View[]).map((v) => [v, all.filter(VIEWS[v].test).length]),
  ) as Record<View, number>;
  const needle = q.trim().toLowerCase();
  const rows = all
    .filter(VIEWS[view].test)
    .filter(
      (r) =>
        !needle ||
        r.itemId.includes(needle) ||
        (r.sku ?? '').toLowerCase().includes(needle) ||
        r.title.toLowerCase().includes(needle),
    )
    .sort((a, b) => (b.gap ?? -1e9) - (a.gap ?? -1e9));

  return (
    <Page
      title="Competitor prices"
      description={
        <>
          The cheapest other seller on eBay for each live listing with a UPC or EAN: new,
          fixed-price listings, price + shipping. Checked nightly at 1:30 AM: every listing not
          checked in the last {ROTATION_DAYS} days. Your price is the item price only.
        </>
      }
      notice={{ ok, error }}
      actions={
        <div className="flex flex-wrap gap-2">
          <a
            href="/api/competitors/export"
            download
            className={buttonVariants({ variant: 'outline' })}
          >
            <Download className="h-4 w-4" />
            Export report
          </a>
          {can(user, 'jobs.run') ? (
            <form action={checkNow}>
              <SubmitButton variant="outline" pending="Asking…">
                <RefreshCw className="h-4 w-4" />
                Check now
              </SubmitButton>
            </form>
          ) : null}
        </div>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="Listings with a UPC" value={coverage.withGtin.toLocaleString('en-US')} />
        <Stat
          label={`Checked in the last ${ROTATION_DAYS} days`}
          value={coverage.checked.toLocaleString('en-US')}
        />
        <Stat label={`Undercut > ${UNDERCUT_PERCENT}%`} value={String(counts.undercut)} />
        <Stat label="You’re cheapest" value={String(counts.cheapest)} />
      </div>
      {coverage.withGtin > coverage.checked ? (
        <p className="text-sm text-gray-500">
          {(coverage.withGtin - coverage.checked).toLocaleString('en-US')} listing
          {coverage.withGtin - coverage.checked === 1 ? ' hasn’t' : 's haven’t'} been checked in the
          last {ROTATION_DAYS} days; the next run checks them.
        </p>
      ) : null}

      <nav className="flex flex-wrap gap-2 border-b border-gray-200 pb-3">
        {(Object.keys(VIEWS) as View[]).map((v) => (
          <Link
            key={v}
            href={`/competitors?view=${v}${q ? `&q=${encodeURIComponent(q)}` : ''}`}
            className={cn(
              'rounded-md px-3 py-1.5 text-sm',
              view === v
                ? 'bg-gray-200 font-medium text-gray-900'
                : 'text-gray-600 hover:bg-gray-100',
            )}
          >
            {VIEWS[v].label}
            <span
              className={cn(
                'ml-2 rounded-full px-2 text-xs font-medium',
                v === 'undercut' && counts[v]
                  ? 'bg-yellow-100 text-yellow-800'
                  : 'bg-gray-100 text-gray-600',
              )}
            >
              {counts[v]}
            </span>
          </Link>
        ))}
      </nav>
      {VIEWS[view].help ? <p className="text-sm text-gray-500">{VIEWS[view].help}</p> : null}

      <form action="/competitors" className="flex flex-wrap items-center gap-3">
        <input type="hidden" name="view" value={view} />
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
      </form>

      <Table>
        <thead>
          <tr>
            <Th>Your listing</Th>
            <Th className="text-right">Your price</Th>
            <Th>Cheapest other seller</Th>
            <Th className="text-right">Their price</Th>
            <Th className="text-right">Shipping</Th>
            <Th className="text-right">Gap</Th>
            <Th className="text-right">Sellers</Th>
            <Th>Checked</Th>
          </tr>
        </thead>
        <tbody>
          {rows.length ? (
            rows.slice(0, 500).map((r) => (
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
                  <div className="text-xs text-gray-500">
                    {r.sku ? `${r.sku} · ` : ''}UPC {r.gtin}
                  </div>
                </Td>
                <Td className="text-right">{money(r.ourPrice)}</Td>
                <Td className="min-w-64">
                  {r.error ? (
                    <span className="text-red-700">{r.error}</span>
                  ) : r.lowestItemId ? (
                    <>
                      <a
                        href={`https://www.ebay.com/itm/${r.lowestItemId}`}
                        target="_blank"
                        rel="noreferrer"
                        className="text-blue-600 hover:underline"
                      >
                        {r.lowestTitle ?? r.lowestItemId}
                      </a>
                      <div className="text-xs text-gray-500">{r.lowestSeller ?? ''}</div>
                    </>
                  ) : (
                    <span className="text-gray-400">None found</span>
                  )}
                </Td>
                <Td className="text-right">{money(r.lowestPrice)}</Td>
                <Td className="text-right">
                  {r.lowestItemId
                    ? r.lowestShipping === null
                      ? 'Calculated'
                      : r.lowestShipping === 0
                        ? 'Free'
                        : money(r.lowestShipping)
                    : '—'}
                </Td>
                <Td
                  className={cn(
                    'text-right font-medium',
                    r.gap !== null && r.gap > UNDERCUT_PERCENT && 'text-red-700',
                    r.gap !== null && r.gap <= 0 && 'text-green-700',
                  )}
                >
                  {r.gap === null
                    ? '—'
                    : r.gap > 0
                      ? `${r.gap.toFixed(1)}% cheaper`
                      : `${Math.abs(r.gap).toFixed(1)}% dearer`}
                  {r.gap !== null && r.gap > 40 ? (
                    <div className="text-xs font-normal text-gray-500">Same item? Check it</div>
                  ) : null}
                </Td>
                <Td className="text-right">{r.competitors}</Td>
                <Td className="whitespace-nowrap text-gray-500">
                  {r.checkedAt.getTime() > 0 ? formatDate(r.checkedAt) : 'Not yet'}
                </Td>
              </Tr>
            ))
          ) : (
            <EmptyRow cols={8}>
              {all.length
                ? 'No listings here.'
                : 'Nothing checked yet. The Competitor prices job runs nightly at 1:30 AM; it needs the Listing checks job to have read the listings’ UPCs first.'}
            </EmptyRow>
          )}
        </tbody>
      </Table>
    </Page>
  );
}
