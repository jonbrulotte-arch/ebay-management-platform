import Link from 'next/link';
import { PencilLine, Search } from 'lucide-react';
import { CHECKS, checkNames, checkSummary, listChecks, type CheckName } from '@emp/insights';
import { SPECIFIC_CHECKS, SPECIFICS_PATH } from '@emp/updates';
import { EmptyRow, Page, Table, Td, Th, Tr } from '@/components/page';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { buttonVariants } from '@/components/ui/button-variants';
import { Input } from '@/components/ui/input';
import { requireUser } from '@/lib/auth';
import { db } from '@/lib/server';
import { cn, formatDate } from '@/lib/utils';
import { ListingsTabs } from './tabs';

export const dynamic = 'force-dynamic';

const LIMIT = 500;
const isSpecificsCheck = (c: string) => (SPECIFIC_CHECKS as readonly string[]).includes(c);

const SEVERITY = {
  critical: { label: 'Critical', variant: 'destructive' },
  warning: { label: 'Warning', variant: 'warning' },
  info: { label: 'Notice', variant: 'default' },
} as const;

export default async function ListingsPage({
  searchParams,
}: {
  searchParams: Promise<{ check?: string; q?: string }>;
}) {
  await requireUser('listings.view');
  const { check: rawCheck, q = '' } = await searchParams;
  const check = rawCheck && rawCheck in CHECKS ? (rawCheck as CheckName) : null;
  const [summary, rows] = await Promise.all([
    checkSummary(db()),
    listChecks(db(), { check, q, limit: LIMIT }),
  ]);
  const total = check
    ? summary.counts[check]
    : Object.values(summary.counts).reduce((a, b) => a + b, 0);
  const href = (c: string | null) => {
    const p = new URLSearchParams();
    if (c) p.set('check', c);
    if (q) p.set('q', q);
    const s = p.toString();
    return `/listings${s ? `?${s}` : ''}`;
  };

  return (
    <Page
      title="Listings"
      description={
        <>
          Problems found on live listings: missing item specifics, photos, SKUs and product IDs, and
          listings eBay ended for a policy violation. Each listing is read in detail about every
          five days: {summary.read.toLocaleString('en-US')} of{' '}
          {summary.active.toLocaleString('en-US')} live listings read so far
          {summary.oldest ? `, oldest read ${formatDate(summary.oldest)}` : ''}.
        </>
      }
    >
      <ListingsTabs active="/listings" />

      <nav className="flex flex-wrap gap-2 border-b border-gray-200 pb-3">
        <Link
          href={href(null)}
          className={cn(
            'rounded-md px-3 py-1.5 text-sm',
            !check ? 'bg-gray-200 font-medium text-gray-900' : 'text-gray-600 hover:bg-gray-100',
          )}
        >
          All problems
        </Link>
        {checkNames.map((c) => (
          <Link
            key={c}
            href={href(c)}
            className={cn(
              'flex items-center gap-2 rounded-md px-3 py-1.5 text-sm',
              check === c
                ? 'bg-gray-200 font-medium text-gray-900'
                : 'text-gray-600 hover:bg-gray-100',
            )}
          >
            {CHECKS[c].label}
            <span
              className={cn(
                'rounded-full px-2 text-xs font-medium',
                !summary.counts[c]
                  ? 'bg-gray-100 text-gray-500'
                  : CHECKS[c].severity === 'critical'
                    ? 'bg-red-100 text-red-800'
                    : CHECKS[c].severity === 'warning'
                      ? 'bg-yellow-100 text-yellow-800'
                      : 'bg-blue-100 text-blue-800',
              )}
            >
              {summary.counts[c].toLocaleString('en-US')}
            </span>
          </Link>
        ))}
      </nav>

      <form action="/listings" className="flex flex-wrap items-center gap-3">
        {check ? <input type="hidden" name="check" value={check} /> : null}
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
        {check && isSpecificsCheck(check) && summary.counts[check] ? (
          <Link href={SPECIFICS_PATH} className={buttonVariants({ size: 'sm' })}>
            <PencilLine className="h-4 w-4" />
            Fill in missing item specifics
          </Link>
        ) : null}
        {rows.length >= LIMIT ? (
          <span className="text-sm text-gray-500">
            Showing the first {LIMIT} of {total.toLocaleString('en-US')}; pick a problem or search
            to narrow it down.
          </span>
        ) : null}
      </form>

      <Table>
        <thead>
          <tr>
            <Th>Severity</Th>
            <Th>Problem</Th>
            <Th>Listing</Th>
            <Th>SKU</Th>
            <Th>Details</Th>
            <Th>Found</Th>
          </tr>
        </thead>
        <tbody>
          {rows.length ? (
            rows.map((r) => {
              const sev = SEVERITY[r.severity as keyof typeof SEVERITY] ?? SEVERITY.info;
              return (
                <Tr key={`${r.itemId}-${r.check}`}>
                  <Td>
                    <Badge variant={sev.variant}>{sev.label}</Badge>
                  </Td>
                  <Td className="whitespace-nowrap">
                    {CHECKS[r.check as CheckName]?.label ?? r.check}
                  </Td>
                  <Td className="min-w-64">
                    <a
                      href={`https://www.ebay.com/itm/${r.itemId}`}
                      target="_blank"
                      rel="noreferrer"
                      className="text-blue-600 hover:underline"
                    >
                      {r.title ?? r.itemId}
                    </a>
                    <div className="text-xs text-gray-500">{r.itemId}</div>
                  </Td>
                  <Td className="whitespace-nowrap">{r.sku ?? '—'}</Td>
                  <Td className="max-w-md text-gray-700">
                    {isSpecificsCheck(r.check) ? (
                      <>
                        {r.detail.split(', ').map((n, i) => (
                          <span key={n}>
                            {i ? ', ' : ''}
                            <Link
                              href={`${SPECIFICS_PATH}?name=${encodeURIComponent(n)}`}
                              className="hover:text-blue-600 hover:underline"
                              title={`Fill in ${n} on every listing that lacks it`}
                            >
                              {n}
                            </Link>
                          </span>
                        ))}
                        <div className="mt-1">
                          <Link
                            href={`${SPECIFICS_PATH}?item=${r.itemId}`}
                            className="text-xs font-medium text-blue-600 hover:underline"
                          >
                            Fill in for this listing
                          </Link>
                        </div>
                      </>
                    ) : (
                      r.detail
                    )}
                  </Td>
                  <Td className="whitespace-nowrap text-gray-500">{formatDate(r.foundAt)}</Td>
                </Tr>
              );
            })
          ) : (
            <EmptyRow cols={6}>
              {summary.read
                ? q
                  ? 'No problems match the search.'
                  : 'No problems found.'
                : 'No listings checked yet. The Listing checks job runs daily at 4:30 AM.'}
            </EmptyRow>
          )}
        </tbody>
      </Table>
    </Page>
  );
}
