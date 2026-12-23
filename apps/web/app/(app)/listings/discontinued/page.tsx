import Link from 'next/link';
import { inArray } from 'drizzle-orm';
import { Ban } from 'lucide-react';
import { appUser } from '@emp/db';
import {
  DISCONTINUED_STATUSES,
  discontinuedCounts,
  listDiscontinued,
  type DiscontinuedStatus,
} from '@emp/insights';
import { EmptyRow, Page, Table, Td, Th, Tr } from '@/components/page';
import { SubmitButton } from '@/components/form';
import { can, requireUser } from '@/lib/auth';
import { db } from '@/lib/server';
import { cn, formatDate, formatDateTime } from '@/lib/utils';
import { SelectAll, TickedCount } from '../../onboarding/selection';
import { ListingsTabs } from '../tabs';
import { endListings } from './actions';

export const dynamic = 'force-dynamic';

const FORM = 'end-listings';
const VIEWS: Record<DiscontinuedStatus, { label: string; help: string }> = {
  ready: {
    label: 'Ready to end',
    help: 'Discontinued in Salsify, live on eBay, and no free stock in the warehouse. Tick the ones to end; eBay is told the item is no longer available.',
  },
  'in-stock': {
    label: 'Selling through',
    help: 'Discontinued but still in stock: they move to Ready to end once the stock is gone.',
  },
  'cannot-end': {
    label: 'Can’t end here',
    help: 'Discontinued, but the platform can’t safely end them: see the reason on each.',
  },
  ended: { label: 'Ended', help: 'Listings ended from this page.' },
};

export default async function DiscontinuedPage({
  searchParams,
}: {
  searchParams: Promise<{ view?: string; ok?: string; error?: string }>;
}) {
  const user = await requireUser('listings.view');
  const { view: rawView, ok, error } = await searchParams;
  const view: DiscontinuedStatus = DISCONTINUED_STATUSES.includes(rawView as DiscontinuedStatus)
    ? (rawView as DiscontinuedStatus)
    : 'ready';
  const canEnd = can(user, 'listings.end') && view === 'ready';
  const [counts, rows] = await Promise.all([
    discontinuedCounts(db()),
    listDiscontinued(db(), view),
  ]);
  const userIds = [...new Set(rows.map((r) => r.endedBy).filter((x): x is number => !!x))];
  const names = new Map(
    userIds.length
      ? (
          await db()
            .select({ id: appUser.id, name: appUser.name, email: appUser.email })
            .from(appUser)
            .where(inArray(appUser.id, userIds))
        ).map((u) => [u.id, u.name || u.email])
      : [],
  );
  const lastChecked = rows.reduce<Date | null>(
    (a, r) => (!a || r.checkedAt > a ? r.checkedAt : a),
    null,
  );
  const cols = canEnd ? 8 : 7;

  return (
    <Page
      title="Listings"
      description={
        <>
          Live listings whose products are discontinued in Salsify, checked daily after the Salsify
          ↔ eBay check
          {lastChecked ? ` (last ${formatDateTime(lastChecked)})` : ''}.
        </>
      }
      notice={{ ok, error }}
    >
      <ListingsTabs active="/listings/discontinued" />

      <nav className="flex flex-wrap gap-2 border-b border-gray-200 pb-3">
        {DISCONTINUED_STATUSES.map((s) => (
          <Link
            key={s}
            href={`/listings/discontinued?view=${s}`}
            className={cn(
              'rounded-md px-3 py-1.5 text-sm',
              view === s
                ? 'bg-gray-200 font-medium text-gray-900'
                : 'text-gray-600 hover:bg-gray-100',
            )}
          >
            {VIEWS[s].label}
            <span
              className={cn(
                'ml-2 rounded-full px-2 text-xs font-medium',
                s === 'ready' && counts[s]
                  ? 'bg-yellow-100 text-yellow-800'
                  : 'bg-gray-100 text-gray-600',
              )}
            >
              {counts[s].toLocaleString('en-US')}
            </span>
          </Link>
        ))}
      </nav>
      <p className="text-sm text-gray-500">{VIEWS[view].help}</p>

      {canEnd && rows.length ? (
        <form
          id={FORM}
          action={endListings}
          className="flex flex-wrap items-center gap-4 rounded-lg border border-gray-200 bg-white p-4"
        >
          <TickedCount form={FORM} idle="Tick the listings to end" />
          <label className="flex items-center gap-2 text-sm text-gray-700">
            <input type="checkbox" name="confirm" value="yes" className="h-4 w-4" />
            End these listings on eBay (this can’t be undone here)
          </label>
          <SubmitButton variant="destructive" pending="Ending…">
            <Ban className="h-4 w-4" />
            End listings
          </SubmitButton>
        </form>
      ) : null}

      <Table>
        <thead>
          <tr>
            {canEnd ? (
              <Th className="w-10">
                <SelectAll form={FORM} />
              </Th>
            ) : null}
            <Th>Listing</Th>
            <Th>SKU</Th>
            <Th>Part numbers</Th>
            <Th className="text-right">eBay qty</Th>
            <Th className="text-right">Free stock</Th>
            <Th>{view === 'ended' ? 'Ended' : 'Note'}</Th>
            <Th>{view === 'ended' ? 'By' : 'On the list since'}</Th>
          </tr>
        </thead>
        <tbody>
          {rows.length ? (
            rows.map((r) => (
              <Tr key={r.itemId}>
                {canEnd ? (
                  <Td>
                    <input
                      type="checkbox"
                      name="id"
                      value={r.itemId}
                      form={FORM}
                      aria-label={`Select ${r.title}`}
                      className="h-4 w-4"
                    />
                  </Td>
                ) : null}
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
                <Td className="max-w-48 text-gray-700">{r.partNumbers.join(', ') || '—'}</Td>
                <Td className="text-right">{r.ebayQuantity ?? '—'}</Td>
                <Td className="text-right">{r.freeStock ?? '—'}</Td>
                <Td className={cn('max-w-md', r.note?.startsWith('Last try') && 'text-red-700')}>
                  {view === 'ended' ? formatDateTime(r.endedAt) : (r.note ?? '')}
                </Td>
                <Td className="whitespace-nowrap text-gray-500">
                  {view === 'ended'
                    ? (names.get(r.endedBy ?? 0) ?? '—')
                    : formatDate(r.firstSeenAt)}
                </Td>
              </Tr>
            ))
          ) : (
            <EmptyRow cols={cols}>Nothing here.</EmptyRow>
          )}
        </tbody>
      </Table>
    </Page>
  );
}
