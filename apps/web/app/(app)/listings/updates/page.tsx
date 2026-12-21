import Link from 'next/link';
import { inArray } from 'drizzle-orm';
import { RefreshCw, Send, SkipForward, Undo2 } from 'lucide-react';
import { appUser } from '@emp/db';
import {
  changeCounts,
  FIELD_LABELS,
  fieldCounts,
  getUpdateSettings,
  listChanges,
  PACKAGE_SOURCES,
  packageLabel,
  recentUpdates,
  UPDATE_FIELDS,
  UPDATES_PATH,
  type ChangeStatus,
  type UpdateField,
} from '@emp/updates';
import type { PackageDetails } from '@emp/ebay';
import { EmptyRow, Page, Table, Td, Th, Tr } from '@/components/page';
import { Label, SubmitButton } from '@/components/form';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { can, requireUser } from '@/lib/auth';
import { db } from '@/lib/server';
import { cn, formatDateTime } from '@/lib/utils';
import { SelectAll, TickedCount } from '../../onboarding/selection';
import { ListingsTabs } from '../tabs';
import { checkNow, saveSettings, sendChanges, skipChanges, unskipChanges } from './actions';

export const dynamic = 'force-dynamic';

const FORM = 'listing-updates';
const PER_PAGE = 100;

type View = 'review' | 'failed' | 'sending' | 'skipped' | 'sent' | 'settings';
const VIEWS: { id: View; label: string; statuses?: ChangeStatus[]; help: string }[] = [
  {
    id: 'review',
    label: 'To review',
    statuses: ['pending'],
    help: 'Live listings where Salsify has a different value. Tick the changes to send to eBay, or skip the ones to leave as they are.',
  },
  {
    id: 'failed',
    label: 'Refused',
    statuses: ['failed'],
    help: 'eBay refused these. Fix the cause (usually in Salsify) and send them again, or skip them.',
  },
  {
    id: 'sending',
    label: 'Sending',
    statuses: ['queued'],
    help: 'Approved and waiting to be sent; the worker sends them within a minute or so.',
  },
  {
    id: 'skipped',
    label: 'Skipped',
    statuses: ['skipped'],
    help: 'Left as they are on eBay. A skipped change comes back if Salsify changes again.',
  },
  { id: 'sent', label: 'Sent', help: 'The latest updates sent to eBay.' },
  { id: 'settings', label: 'Settings', help: 'What the nightly check compares.' },
];

const money = (n: number) => `$${n.toFixed(2)}`;

/** A field's value as people read it. */
function Value({ field, value }: { field: string; value: unknown }) {
  if (value === null || value === undefined) return <span className="text-gray-400">Not set</span>;
  const v = value as Record<string, unknown>;
  switch (field as UpdateField) {
    case 'title':
      return <span>{String(value)}</span>;
    case 'description':
      return (
        <span className="line-clamp-4 text-gray-700" title={String(v.text ?? '')}>
          {String(v.text ?? '') || <span className="text-gray-400">Empty</span>}
        </span>
      );
    case 'price': {
      const prices = Object.entries((v.prices ?? {}) as Record<string, number>);
      if (!prices.length) return <span className="text-gray-400">Not set</span>;
      if (!v.variation) return <span>{money(prices[0]![1])}</span>;
      return (
        <ul className="space-y-0.5">
          {prices.map(([sku, p]) => (
            <li key={sku}>
              <span className="text-gray-500">{sku}</span> {money(p)}
            </li>
          ))}
        </ul>
      );
    }
    case 'package':
      return <span className="whitespace-nowrap">{packageLabel(value as PackageDetails)}</span>;
    case 'country':
      return <span>{String(v.value ?? '')}</span>;
    case 'images': {
      if (typeof v.count === 'number')
        return <span>{v.count === 1 ? '1 photo' : `${v.count} photos`}</span>;
      const urls = (v.urls ?? []) as string[];
      return (
        <span>
          {urls.length === 1 ? '1 photo' : `${urls.length} photos`}:{' '}
          {urls.map((u, i) => (
            <a
              key={u}
              href={u}
              target="_blank"
              rel="noreferrer"
              className="text-blue-600 hover:underline"
            >
              {i + 1}
              {i < urls.length - 1 ? ' ' : ''}
            </a>
          ))}
        </span>
      );
    }
  }
  return <span>{JSON.stringify(value)}</span>;
}

function ListingCell({
  itemId,
  title,
  sku,
}: {
  itemId: string;
  title: string | null;
  sku: string | null;
}) {
  return (
    <>
      <a
        href={`https://www.ebay.com/itm/${itemId}`}
        target="_blank"
        rel="noreferrer"
        className="text-blue-600 hover:underline"
      >
        {title || itemId}
      </a>
      <div className="text-xs text-gray-500">
        {itemId}
        {sku ? ` · ${sku}` : ''}
      </div>
    </>
  );
}

export default async function ListingUpdatesPage({
  searchParams,
}: {
  searchParams: Promise<{
    view?: string;
    field?: string;
    page?: string;
    ok?: string;
    error?: string;
  }>;
}) {
  const user = await requireUser('listings.view');
  const sp = await searchParams;
  const view = VIEWS.find((v) => v.id === sp.view) ?? VIEWS[0]!;
  const field = UPDATE_FIELDS.includes(sp.field as UpdateField) ? (sp.field as UpdateField) : null;
  const page = Math.max(1, Number(sp.page) || 1);
  const canSend = can(user, 'listings.update');
  const counts = await changeCounts(db());
  const countFor: Record<View, number | null> = {
    review: counts.pending,
    failed: counts.failed,
    sending: counts.queued,
    skipped: counts.skipped,
    sent: null,
    settings: null,
  };
  const href = (o: { view?: View; field?: UpdateField | null; page?: number }) => {
    const q = new URLSearchParams();
    const v = o.view ?? view.id;
    if (v !== 'review') q.set('view', v);
    const f = o.field === undefined ? field : o.field;
    if (f) q.set('field', f);
    if (o.page && o.page > 1) q.set('page', String(o.page));
    const s = q.toString();
    return s ? `${UPDATES_PATH}?${s}` : UPDATES_PATH;
  };

  return (
    <Page
      title="Listings"
      description="Keeps live listings’ title, description, price, package, country of origin and photos in step with Salsify. Checked nightly at 4:10 AM; nothing changes on eBay until someone sends it."
      notice={{ ok: sp.ok, error: sp.error }}
      actions={
        canSend ? (
          <form action={checkNow}>
            <SubmitButton variant="outline" pending="Asking…">
              <RefreshCw className="h-4 w-4" />
              Check now
            </SubmitButton>
          </form>
        ) : null
      }
    >
      <ListingsTabs active={UPDATES_PATH} />

      <nav className="flex flex-wrap gap-2 border-b border-gray-200 pb-3">
        {VIEWS.filter((v) => v.id !== 'settings' || canSend).map((v) => (
          <Link
            key={v.id}
            href={href({ view: v.id, field: v.statuses ? field : null })}
            className={cn(
              'rounded-md px-3 py-1.5 text-sm',
              view.id === v.id
                ? 'bg-gray-200 font-medium text-gray-900'
                : 'text-gray-600 hover:bg-gray-100',
            )}
          >
            {v.label}
            {countFor[v.id] !== null ? (
              <span
                className={cn(
                  'ml-2 rounded-full px-2 text-xs font-medium',
                  v.id === 'failed' && countFor[v.id]
                    ? 'bg-red-100 text-red-800'
                    : v.id === 'review' && countFor[v.id]
                      ? 'bg-yellow-100 text-yellow-800'
                      : 'bg-gray-100 text-gray-600',
                )}
              >
                {countFor[v.id]!.toLocaleString('en-US')}
              </span>
            ) : null}
          </Link>
        ))}
      </nav>
      <p className="text-sm text-gray-500">{view.help}</p>

      {view.id === 'settings' && canSend ? (
        <SettingsCard />
      ) : view.id === 'sent' ? (
        <SentLog />
      ) : (
        <ChangesTable
          statuses={view.statuses!}
          view={view.id}
          field={field}
          page={page}
          canSend={canSend}
          href={href}
        />
      )}
    </Page>
  );
}

async function ChangesTable({
  statuses,
  view,
  field,
  page,
  canSend,
  href,
}: {
  statuses: ChangeStatus[];
  view: View;
  field: UpdateField | null;
  page: number;
  canSend: boolean;
  href: (o: { field?: UpdateField | null; page?: number }) => string;
}) {
  const [byField, { rows, total }] = await Promise.all([
    fieldCounts(db(), statuses),
    listChanges(db(), { statuses, field, limit: PER_PAGE, offset: (page - 1) * PER_PAGE }),
  ]);
  const all = Object.values(byField).reduce((a, b) => a + b, 0);
  const tickable = canSend && view !== 'sending';
  const pages = Math.max(1, Math.ceil(total / PER_PAGE));
  const returnTo = href({ page });

  return (
    <>
      <div className="flex flex-wrap gap-2">
        {[null, ...UPDATE_FIELDS].map((f) => {
          const n = f ? byField[f] : all;
          return (
            <Link
              key={f ?? 'all'}
              href={href({ field: f, page: 1 })}
              className={cn(
                'rounded-full border px-3 py-1 text-xs font-medium',
                field === f
                  ? 'border-blue-600 bg-blue-600 text-white'
                  : 'border-gray-200 bg-white text-gray-700 hover:bg-gray-50',
                f && !n && field !== f && 'opacity-50',
              )}
            >
              {f ? FIELD_LABELS[f] : 'All'} {n.toLocaleString('en-US')}
            </Link>
          );
        })}
      </div>

      {tickable && rows.length ? (
        <form
          id={FORM}
          className="flex flex-wrap items-center gap-3 rounded-lg border border-gray-200 bg-white p-4"
        >
          <input type="hidden" name="returnTo" value={returnTo} />
          <TickedCount form={FORM} idle="Tick the changes to send" />
          {view === 'skipped' ? (
            <SubmitButton formAction={unskipChanges} variant="outline" pending="Putting back…">
              <Undo2 className="h-4 w-4" />
              Put back for review
            </SubmitButton>
          ) : (
            <>
              <SubmitButton formAction={sendChanges} pending="Sending…">
                <Send className="h-4 w-4" />
                Send to eBay
              </SubmitButton>
              <SubmitButton formAction={skipChanges} variant="outline" pending="Skipping…">
                <SkipForward className="h-4 w-4" />
                Skip
              </SubmitButton>
            </>
          )}
          <span className="text-xs text-gray-500">
            Changes to one listing are sent together, in one revision.
          </span>
        </form>
      ) : null}

      <Table>
        <thead>
          <tr>
            {tickable ? (
              <Th className="w-10">
                <SelectAll form={FORM} />
              </Th>
            ) : null}
            <Th>Listing</Th>
            <Th>Field</Th>
            <Th>On eBay now</Th>
            <Th>From Salsify</Th>
            <Th>{view === 'failed' ? 'eBay said' : 'Found'}</Th>
          </tr>
        </thead>
        <tbody>
          {rows.length ? (
            rows.map((r) => (
              <Tr key={r.id}>
                {tickable ? (
                  <Td>
                    <input
                      type="checkbox"
                      name="id"
                      value={r.id}
                      form={FORM}
                      aria-label={`Select ${FIELD_LABELS[r.field as UpdateField]} for ${r.listingTitle}`}
                      className="h-4 w-4"
                    />
                  </Td>
                ) : null}
                <Td className="min-w-56 max-w-72">
                  <ListingCell itemId={r.itemId} title={r.listingTitle} sku={r.sku} />
                </Td>
                <Td className="whitespace-nowrap">
                  <Badge variant="outline">{FIELD_LABELS[r.field as UpdateField] ?? r.field}</Badge>
                </Td>
                <Td className="max-w-sm text-gray-500">
                  <Value field={r.field} value={r.current} />
                </Td>
                <Td className="max-w-sm text-gray-900">
                  <Value field={r.field} value={r.proposed} />
                </Td>
                <Td
                  className={cn(
                    'max-w-xs text-xs',
                    view === 'failed' ? 'text-red-700' : 'whitespace-nowrap text-gray-500',
                  )}
                >
                  {view === 'failed' ? r.error : formatDateTime(r.detectedAt)}
                </Td>
              </Tr>
            ))
          ) : (
            <EmptyRow cols={tickable ? 6 : 5}>
              {view === 'review' ? 'Everything matches Salsify.' : 'Nothing here.'}
            </EmptyRow>
          )}
        </tbody>
      </Table>

      {pages > 1 ? (
        <div className="flex items-center justify-between text-sm text-gray-600">
          <span>
            {((page - 1) * PER_PAGE + 1).toLocaleString('en-US')}–
            {Math.min(page * PER_PAGE, total).toLocaleString('en-US')} of{' '}
            {total.toLocaleString('en-US')}
          </span>
          <div className="flex gap-3">
            {page > 1 ? (
              <Link href={href({ page: page - 1 })} className="text-blue-600 hover:underline">
                Previous
              </Link>
            ) : null}
            {page < pages ? (
              <Link href={href({ page: page + 1 })} className="text-blue-600 hover:underline">
                Next
              </Link>
            ) : null}
          </div>
        </div>
      ) : null}
    </>
  );
}

async function SentLog() {
  const rows = await recentUpdates(db(), 200);
  const userIds = [...new Set(rows.map((r) => r.userId).filter((x): x is number => !!x))];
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
  return (
    <Table>
      <thead>
        <tr>
          <Th>Sent</Th>
          <Th>Listing</Th>
          <Th>Field</Th>
          <Th>Was</Th>
          <Th>Now</Th>
          <Th>By</Th>
        </tr>
      </thead>
      <tbody>
        {rows.length ? (
          rows.map((r) => (
            <Tr key={r.id}>
              <Td className="whitespace-nowrap text-gray-500">{formatDateTime(r.sentAt)}</Td>
              <Td className="min-w-56 max-w-72">
                <ListingCell itemId={r.itemId} title={r.listingTitle} sku={r.sku} />
              </Td>
              <Td className="whitespace-nowrap">
                <Badge variant={r.ok ? 'success' : 'destructive'}>
                  {FIELD_LABELS[r.field as UpdateField] ?? r.field}
                  {r.ok ? '' : ' · refused'}
                </Badge>
              </Td>
              <Td className="max-w-sm text-gray-500">
                <Value field={r.field} value={r.before} />
              </Td>
              <Td className="max-w-sm">
                <Value field={r.field} value={r.after} />
                {r.error ? <div className="mt-1 text-xs text-red-700">{r.error}</div> : null}
              </Td>
              <Td className="whitespace-nowrap text-gray-500">{names.get(r.userId ?? 0) ?? '—'}</Td>
            </Tr>
          ))
        ) : (
          <EmptyRow cols={6}>Nothing sent yet.</EmptyRow>
        )}
      </tbody>
    </Table>
  );
}

async function SettingsCard() {
  const s = await getUpdateSettings(db());
  return (
    <Card>
      <CardHeader>
        <CardTitle>What the nightly check compares</CardTitle>
        <CardDescription>
          Title and description are built the same way as new listings from Onboarding (eBay Item
          Title, and the description template in Onboarding settings). Price is eBay Price, only
          when eBay: Price Ready is Yes. Photos come from Marketplace Image URLs. Country of origin
          goes in the listing’s Country/Region of Manufacture item specific.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form action={saveSettings} className="space-y-5">
          <fieldset className="space-y-2">
            <legend className="mb-1 text-sm font-medium text-gray-900">Fields</legend>
            {UPDATE_FIELDS.map((f) => (
              <label key={f} className="flex items-center gap-2 text-sm text-gray-700">
                <input
                  type="checkbox"
                  name={`field-${f}`}
                  defaultChecked={s.fields[f]}
                  className="h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                />
                {FIELD_LABELS[f]}
              </label>
            ))}
          </fieldset>
          <div className="w-80">
            <Label htmlFor="packageSource">Package weight and size from</Label>
            <Select name="packageSource" defaultValue={s.packageSource}>
              <SelectTrigger id="packageSource">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {PACKAGE_SOURCES.map((p) => (
                  <SelectItem key={p} value={p}>
                    {p} Weight / Length / Width / Height
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="mt-1 text-xs text-gray-500">
              Weight is rounded up to the next ounce and sides to whole inches.
            </p>
          </div>
          <SubmitButton pending="Saving…">Save</SubmitButton>
        </form>
      </CardContent>
    </Card>
  );
}
