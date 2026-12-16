import type { Metadata } from 'next';
import Link from 'next/link';
import { RefreshCw, Settings2, Table2 } from 'lucide-react';
import {
  boardListings,
  categoryDetails,
  EDITABLE_STATES,
  getOnboardingSettings,
  jspCategoriesByListing,
  skippedProducts,
  type BoardListing,
  type ListingState,
} from '@emp/onboarding';
import { Alert, SubmitButton } from '@/components/form';
import { EmptyRow, Page, Table, Td, Th, Tr } from '@/components/page';
import { buttonVariants } from '@/components/ui/button-variants';
import { Badge } from '@/components/ui/badge';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { can, requireUser } from '@/lib/auth';
import { db } from '@/lib/server';
import { cn } from '@/lib/utils';
import {
  groupFamily,
  groupSelected,
  publishSelected,
  recheckSelected,
  refreshBoard,
} from './actions';
import { PublishTicked, SelectAll, TickedCount } from './selection';
import { errorsOf, money, StateBadge, warningsOf } from './state';

export const metadata: Metadata = { title: 'Onboarding' };
export const dynamic = 'force-dynamic';

/** Filter values for "any" and "not set" (Radix Select can't hold an empty value). */
const ALL = 'all';
const NONE = 'none';

const VIEWS: { key: string; label: string; states: ListingState[] | null }[] = [
  { key: 'attention', label: 'Needs attention', states: ['error', 'failed'] },
  { key: 'ready', label: 'Ready', states: ['ready'] },
  { key: 'held', label: 'On hold', states: ['held'] },
  { key: 'ebay', label: 'On eBay', states: ['publishing', 'published', 'live'] },
  { key: 'all', label: 'All', states: null },
];

function skus(l: BoardListing) {
  const s = l.members.map((m) => m.partNumber ?? m.salsifyId);
  return s.length > 3 ? `${s.slice(0, 3).join(', ')} +${s.length - 3}` : s.join(', ');
}

function priceRange(l: BoardListing) {
  const d = l.draft;
  if (!d) return '—';
  if (!d.variations) return money(d.price);
  const p = d.variations.items.map((i) => i.price).filter((x) => x > 0);
  if (!p.length) return '—';
  const lo = Math.min(...p);
  const hi = Math.max(...p);
  return lo === hi ? money(lo) : `${money(lo)}–${money(hi)}`;
}

function quantity(l: BoardListing) {
  const d = l.draft;
  if (!d) return '—';
  return d.variations
    ? d.variations.items.reduce((a, i) => a + i.quantity, 0)
    : (d.quantity ?? '—');
}

export default async function OnboardingPage({
  searchParams,
}: {
  searchParams: Promise<{
    view?: string;
    cat?: string;
    jsp?: string;
    ok?: string;
    error?: string;
  }>;
}) {
  const user = await requireUser('onboarding.view');
  const { view = 'attention', cat = ALL, jsp = ALL, ok, error } = await searchParams;
  const canPublish = can(user, 'listings.publish');
  // Publishing also writes the eBay ID back to Salsify.
  const canPublishNow = canPublish && can(user, 'salsify.writeback');
  const [listings, skipped, settings] = await Promise.all([
    boardListings(db()),
    skippedProducts(db()),
    getOnboardingSettings(db()),
  ]);

  // Category filters: the eBay category of the listing, and its products' JSP Category (a path
  // matches itself and everything under it).
  const jspOf = await jspCategoriesByListing(db(), listings);
  const ebayCats = [
    ...new Set(listings.map((l) => l.draft?.categoryId).filter(Boolean)),
  ] as string[];
  const catNames = await categoryDetails(db(), ebayCats);
  const jspPaths = [
    ...new Set(
      [...jspOf.values()]
        .flat()
        .flatMap((p) => p.split('|').map((_, i, a) => a.slice(0, i + 1).join('|'))),
    ),
  ].sort();
  const inCategory = (l: BoardListing) =>
    (cat === ALL || (cat === NONE ? !l.draft?.categoryId : l.draft?.categoryId === cat)) &&
    (jsp === ALL ||
      (jsp === NONE
        ? !jspOf.get(l.id)?.length
        : (jspOf.get(l.id) ?? []).some((p) => p === jsp || p.startsWith(`${jsp}|`))));
  const filtered = listings.filter(inCategory);
  const filtering = cat !== ALL || jsp !== ALL;
  const query = (v: string) => {
    const q = new URLSearchParams({ view: v });
    if (cat !== ALL) q.set('cat', cat);
    if (jsp !== ALL) q.set('jsp', jsp);
    return `/onboarding?${q}`;
  };

  const current = VIEWS.find((v) => v.key === view);
  const shown =
    view === 'skipped'
      ? []
      : filtered.filter((l) => !current?.states || current.states.includes(l.state));
  const count = (states: ListingState[] | null) =>
    states ? filtered.filter((l) => states.includes(l.state)).length : filtered.length;

  // Families split across separate single listings that could be grouped.
  const families = new Map<string, BoardListing[]>();
  for (const l of listings)
    if (l.kind === 'single' && EDITABLE_STATES.includes(l.state))
      for (const m of l.members)
        if (m.parentId) families.set(m.familyKey, [...(families.get(m.familyKey) ?? []), l]);
  const groupable = [...families].filter(([, ls]) => ls.length > 1);

  const missing = [
    // The item location comes from the warehouse with the most stock; a fixed ZIP is a fallback.
    !settings.postalCode &&
      !Object.keys(settings.shipFromSites).length &&
      'item location (a warehouse site or a ZIP code)',
    !settings.returnPolicyId && 'return policy',
    !settings.paymentPolicyId && 'payment policy',
    !settings.defaultShippingPolicyId &&
      !Object.keys(settings.shippingPolicyByShipMethod).length &&
      'shipping policies',
  ].filter(Boolean);

  return (
    <Page
      title="Onboarding"
      description={
        <>
          New eBay listings from the Salsify onboarding list. Checked every 15 minutes.{' '}
          {settings.autoPublish
            ? `Auto-publish is on (up to ${settings.autoPublishPerRun} per run).`
            : 'Auto-publish is off: listings wait here until someone publishes them.'}
        </>
      }
      notice={{ ok, error }}
      actions={
        <>
          {can(user, 'onboarding.settings') ? (
            <Link href="/onboarding/settings" className={buttonVariants({ variant: 'outline' })}>
              <Settings2 className="h-4 w-4" />
              Settings
            </Link>
          ) : null}
          {canPublish ? (
            <form action={refreshBoard}>
              <SubmitButton pending="Checking…">
                <RefreshCw className="h-4 w-4" />
                Check list now
              </SubmitButton>
            </form>
          ) : null}
        </>
      }
    >
      {missing.length ? (
        <Alert kind="warning">
          Nothing can be published until onboarding settings have: {missing.join(', ')}.
        </Alert>
      ) : null}

      <nav className="flex flex-wrap gap-2 border-b border-gray-200 pb-3">
        {[...VIEWS, { key: 'skipped', label: 'Skipped', states: null }].map((v) => (
          <Link
            key={v.key}
            href={query(v.key)}
            className={cn(
              'rounded-md px-3 py-1.5 text-sm font-medium',
              v.key === view ? 'bg-blue-600 text-white' : 'text-gray-700 hover:bg-gray-100',
            )}
          >
            {v.label}{' '}
            <span className={v.key === view ? 'text-blue-100' : 'text-gray-400'}>
              {v.key === 'skipped' ? skipped.length : count(v.states)}
            </span>
          </Link>
        ))}
      </nav>

      {view !== 'skipped' ? (
        <form action="/onboarding" className="flex flex-wrap items-end gap-3">
          <input type="hidden" name="view" value={view} />
          <div>
            <label htmlFor="cat" className="mb-1 block text-xs font-medium text-gray-500">
              eBay category
            </label>
            <Select name="cat" defaultValue={cat}>
              <SelectTrigger id="cat" className="w-80 [&>span]:truncate">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>All eBay categories</SelectItem>
                <SelectItem value={NONE}>No eBay category yet</SelectItem>
                {ebayCats
                  // The last two levels of the path keep the trigger readable.
                  .map((c) => ({
                    id: c,
                    name: (catNames.get(c)?.path ?? c).split(' > ').slice(-2).join(' › '),
                  }))
                  .sort((a, b) => a.name.localeCompare(b.name))
                  .map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.name} · {c.id}
                    </SelectItem>
                  ))}
              </SelectContent>
            </Select>
          </div>
          <div>
            <label htmlFor="jsp" className="mb-1 block text-xs font-medium text-gray-500">
              JSP Category
            </label>
            <Select name="jsp" defaultValue={jsp}>
              <SelectTrigger id="jsp" className="w-80 [&>span]:truncate">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>All JSP Categories</SelectItem>
                <SelectItem value={NONE}>No JSP Category</SelectItem>
                {jspPaths.map((p) => (
                  <SelectItem key={p} value={p}>
                    {p.split('|').join(' › ')}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <button type="submit" className={buttonVariants({ variant: 'outline' })}>
            Filter
          </button>
          {filtering ? (
            <Link
              href={`/onboarding?view=${view}`}
              className="pb-2 text-sm text-blue-600 hover:underline"
            >
              Clear filters
            </Link>
          ) : null}
        </form>
      ) : null}

      {view === 'skipped' ? (
        <Table>
          <thead>
            <tr>
              <Th>Part number</Th>
              <Th>Why it is not listed</Th>
            </tr>
          </thead>
          <tbody>
            {skipped.length ? (
              skipped.map((p) => (
                <Tr key={p.salsifyId}>
                  <Td className="font-mono">{p.partNumber ?? p.salsifyId}</Td>
                  <Td className="text-gray-700">{p.skipReason}</Td>
                </Tr>
              ))
            ) : (
              <EmptyRow cols={2}>No skipped products.</EmptyRow>
            )}
          </tbody>
        </Table>
      ) : (
        <>
          {canPublish && groupable.length && view !== 'ebay' ? (
            <div className="rounded-lg border border-gray-200 bg-white p-4">
              <h2 className="text-sm font-semibold text-gray-900">Families listed separately</h2>
              <p className="mt-1 text-sm text-gray-500">
                Each product gets its own listing by default. Group a family to sell it as one
                listing with variations, or tick listings below to group products from different
                families.
              </p>
              <ul className="mt-3 divide-y divide-gray-100">
                {groupable.slice(0, 15).map(([family, ls]) => (
                  <li key={family} className="flex items-center justify-between gap-4 py-2">
                    <span className="text-sm text-gray-700">
                      <span className="font-mono">{family}</span> · {ls.length} listings
                    </span>
                    <form action={groupFamily}>
                      <input type="hidden" name="family" value={family} />
                      <SubmitButton size="sm" variant="outline" pending="Grouping…">
                        Group into one listing
                      </SubmitButton>
                    </form>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {canPublish ? (
            <form
              id="selected"
              action="/onboarding/bulk"
              method="get"
              className="flex flex-wrap items-center justify-end gap-3"
            >
              <TickedCount form="selected" />
              <SubmitButton
                size="sm"
                variant="outline"
                formAction={groupSelected}
                pending="Grouping…"
              >
                Group ticked listings
              </SubmitButton>
              <button
                type="submit"
                className={buttonVariants({
                  size: 'sm',
                  variant: view === 'ready' && canPublishNow ? 'outline' : 'default',
                })}
              >
                <Table2 className="h-4 w-4" />
                Bulk edit ticked
              </button>
              {view === 'attention' ? (
                <SubmitButton
                  size="sm"
                  variant="outline"
                  formAction={recheckSelected}
                  pending="Checking…"
                >
                  <RefreshCw className="h-4 w-4" />
                  Check ticked again
                </SubmitButton>
              ) : null}
              {view === 'ready' && canPublishNow ? (
                <PublishTicked form="selected" action={publishSelected} />
              ) : null}
            </form>
          ) : null}

          <Table>
            <thead>
              <tr>
                {canPublish ? (
                  <Th className="w-8">
                    <SelectAll form="selected" />
                  </Th>
                ) : null}
                <Th>Listing</Th>
                <Th>SKU</Th>
                <Th className="text-right">Price</Th>
                <Th className="text-right">Qty</Th>
                <Th>Status</Th>
                <Th>Problems</Th>
              </tr>
            </thead>
            <tbody>
              {shown.length ? (
                shown.map((l) => {
                  const errors = errorsOf(l.problems);
                  const warnings = warningsOf(l.problems);
                  const pickable = EDITABLE_STATES.includes(l.state);
                  return (
                    <Tr key={l.id}>
                      {canPublish ? (
                        <Td>
                          {pickable ? (
                            <input
                              type="checkbox"
                              name="id"
                              value={l.id}
                              form="selected"
                              aria-label={`Select ${l.title}`}
                              className="h-4 w-4 rounded border-gray-300 text-blue-600"
                            />
                          ) : null}
                        </Td>
                      ) : null}
                      <Td className="max-w-md">
                        <Link
                          href={`/onboarding/${l.id}`}
                          className="font-medium text-blue-600 hover:underline"
                        >
                          {l.title || '(untitled)'}
                        </Link>
                        {l.kind === 'variation' ? (
                          <Badge variant="purple" className="ml-2">
                            {l.members.length} variations
                          </Badge>
                        ) : null}
                      </Td>
                      <Td className="font-mono text-xs text-gray-700">{skus(l)}</Td>
                      <Td className="text-right">{priceRange(l)}</Td>
                      <Td className="text-right">{quantity(l)}</Td>
                      <Td>
                        <StateBadge state={l.state} />
                        {l.ebayItemId ? (
                          <a
                            href={`https://www.ebay.com/itm/${l.ebayItemId}`}
                            target="_blank"
                            rel="noreferrer"
                            className="ml-2 text-xs text-blue-600 hover:underline"
                          >
                            {l.ebayItemId}
                          </a>
                        ) : null}
                      </Td>
                      <Td className="max-w-sm text-gray-700">
                        {l.state === 'failed' && l.lastError ? (
                          <span className="text-red-700">{l.lastError.split('\n')[0]}</span>
                        ) : errors.length ? (
                          <span className="text-red-700">
                            {errors[0]!.message}
                            {errors.length > 1 ? ` (+${errors.length - 1} more)` : ''}
                          </span>
                        ) : warnings.length ? (
                          <span className="text-amber-700">
                            {warnings.length} warning{warnings.length > 1 ? 's' : ''}
                          </span>
                        ) : (
                          <span className="text-gray-400">—</span>
                        )}
                      </Td>
                    </Tr>
                  );
                })
              ) : (
                <EmptyRow cols={canPublish ? 7 : 6}>
                  {listings.length
                    ? filtering
                      ? 'No listings in this view match the filters.'
                      : 'Nothing here.'
                    : 'No listings yet. They appear after the Salsify onboarding list is checked.'}
                </EmptyRow>
              )}
            </tbody>
          </Table>
        </>
      )}
    </Page>
  );
}
