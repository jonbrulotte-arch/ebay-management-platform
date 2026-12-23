import type { ReactNode } from 'react';
import Link from 'next/link';
import { inArray } from 'drizzle-orm';
import { RefreshCw, Send, SkipForward, Undo2 } from 'lucide-react';
import { appUser } from '@emp/db';
import {
  changeCounts,
  FIELD_LABELS,
  fieldCounts,
  getUpdateSettings,
  knownProperties,
  listChanges,
  mappingCoverage,
  packageLabel,
  previewMapping,
  recentUpdates,
  SIZE_UNITS,
  UNIT_LABELS,
  unknownProperties,
  UPDATE_FIELDS,
  UPDATES_PATH,
  WEIGHT_UNITS,
  type ChangeStatus,
  type FieldMapping,
  type UpdateField,
  type UpdateSettings,
} from '@emp/updates';
import type { PackageDetails } from '@emp/ebay';
import { EmptyRow, Page, Table, Td, Th, Tr } from '@/components/page';
import { Alert, SubmitButton } from '@/components/form';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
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
  {
    id: 'settings',
    label: 'Settings',
    help: 'Which Salsify property feeds each listing field. Check a product with Preview before saving a change.',
  },
];

const money = (n: number) => `$${n.toFixed(2)}`;

/** A field's value as people read it. */
function Value({ field, value }: { field: string; value: unknown }) {
  if (value === null || value === undefined) return <span className="text-gray-400">Not set</span>;
  const v = value as Record<string, unknown>;
  // Item specifics filled in under Listings → Missing item specifics.
  if (field === 'specifics')
    return (
      <ul className="space-y-0.5">
        {Object.entries(v as Record<string, string[]>).map(([name, values]) => (
          <li key={name}>
            <span className="text-gray-500">{name}:</span> {values.join(', ')}
          </li>
        ))}
      </ul>
    );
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
    preview?: string;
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
        <>
          <MappingCard />
          <PreviewCard query={sp.preview ?? ''} />
        </>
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
                  <Badge variant="outline">
                    {r.field === 'specifics'
                      ? 'Item specific'
                      : (FIELD_LABELS[r.field as UpdateField] ?? r.field)}
                  </Badge>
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

const PROPS_LIST = 'salsify-properties';

function PropertyInput({
  name,
  value,
  placeholder,
  className,
}: {
  name: keyof FieldMapping;
  value: string;
  placeholder?: string;
  className?: string;
}) {
  return (
    <Input
      name={name}
      defaultValue={value}
      list={PROPS_LIST}
      placeholder={placeholder}
      aria-label={name}
      className={cn('h-8 w-72 text-sm', className)}
    />
  );
}

function UnitSelect({
  name,
  value,
  units,
}: {
  name: 'weightUnit' | 'sizeUnit';
  value: string;
  units: readonly (keyof typeof UNIT_LABELS)[];
}) {
  return (
    <Select name={name} defaultValue={value}>
      <SelectTrigger aria-label={name} className="h-8 w-36 text-sm">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {units.map((u) => (
          <SelectItem key={u} value={u}>
            in {UNIT_LABELS[u]}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** "2,301 of 2,424", highlighted when many listed products have no value. */
function Filled({
  property,
  coverage,
}: {
  property: string;
  coverage: { listed: number; filled: Record<string, number> };
}) {
  if (!property) return <span className="text-gray-400">—</span>;
  const n = coverage.filled[property] ?? 0;
  const share = coverage.listed ? n / coverage.listed : 0;
  return (
    <span
      className={cn(
        'whitespace-nowrap',
        share < 0.5 ? 'text-red-700' : share < 0.9 ? 'text-yellow-700' : 'text-gray-700',
      )}
      title="Listed products (with an eBay ID) that have a value, their own or their parent’s"
    >
      {n.toLocaleString('en-US')} of {coverage.listed.toLocaleString('en-US')} filled
    </span>
  );
}

async function MappingCard() {
  const s = await getUpdateSettings(db());
  const [known, coverage] = await Promise.all([knownProperties(db()), mappingCoverage(db(), s)]);
  const unknown = unknownProperties(s, known);
  const m = s.mapping;
  const line = (input: ReactNode, property: string, extra?: ReactNode) => (
    <div className="flex flex-nowrap items-center gap-3">
      {input}
      {extra}
      <Filled property={property} coverage={coverage} />
    </div>
  );
  const row = (f: UpdateField, properties: ReactNode, ebay: ReactNode) => (
    <Tr>
      <Td className="w-10 align-top">
        <input
          type="checkbox"
          name={`field-${f}`}
          defaultChecked={s.fields[f]}
          aria-label={`Compare ${FIELD_LABELS[f]}`}
          className="mt-2 h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
        />
      </Td>
      <Td className="pt-5 align-top font-medium whitespace-nowrap text-gray-900">
        {FIELD_LABELS[f]}
      </Td>
      <Td className="align-top">{properties}</Td>
      <Td className="max-w-72 pt-5 align-top text-gray-500">{ebay}</Td>
    </Tr>
  );
  const note = (t: ReactNode) => <p className="text-xs text-gray-500">{t}</p>;
  const sub = (t: string) => <div className="mt-2 text-xs text-gray-600">{t}</div>;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Field mapping</CardTitle>
        <CardDescription>
          Untick a field to stop comparing it. Property names are Salsify’s and case-sensitive;
          start typing to pick one. The count beside each is how many listed products (with an eBay
          ID) have a value, their own or their parent’s: a low number usually means the wrong
          property.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {unknown.length ? (
          <Alert kind="error">
            No Salsify product has {unknown.map((u) => `“${u}”`).join(', ')}. Check the spelling.
          </Alert>
        ) : null}
        <datalist id={PROPS_LIST}>
          {known.map((k) => (
            <option key={k} value={k} />
          ))}
        </datalist>
        <form action={saveSettings} className="space-y-4">
          <Table>
            <thead>
              <tr>
                <Th>On</Th>
                <Th>Listing field</Th>
                <Th>Salsify property</Th>
                <Th>On eBay</Th>
              </tr>
            </thead>
            <tbody>
              {row(
                'title',
                <div className="space-y-1">
                  {line(<PropertyInput name="title" value={m.title} />, m.title)}
                  {note(
                    'When it’s empty: Brand + Item Name + Part Number, as Onboarding builds it.',
                  )}
                </div>,
                'Title (up to 80 characters)',
              )}
              {row(
                'description',
                <p className="py-1.5 text-gray-700">
                  The Onboarding description template, the same one new listings use.{' '}
                  <Link href="/onboarding/settings" className="text-blue-600 hover:underline">
                    Edit it in Onboarding settings
                  </Link>
                  .
                </p>,
                'Description',
              )}
              {row(
                'price',
                <div>
                  {line(<PropertyInput name="price" value={m.price} />, m.price)}
                  {sub('Only when this is Yes (leave empty for no check):')}
                  {line(
                    <PropertyInput
                      name="priceReady"
                      value={m.priceReady}
                      placeholder="(no check)"
                    />,
                    m.priceReady,
                  )}
                </div>,
                'Price; a variation listing’s by each variation’s SKU',
              )}
              {row(
                'package',
                <div>
                  {(
                    [
                      ['weight', 'Weight'],
                      ['length', 'Length'],
                      ['width', 'Width'],
                      ['height', 'Height'],
                    ] as const
                  ).map(([k, label], i) => (
                    <div key={k}>
                      {i ? sub(label) : <div className="text-xs text-gray-600">{label}</div>}
                      {line(
                        <PropertyInput name={k} value={m[k]} />,
                        m[k],
                        k === 'weight' ? (
                          <UnitSelect name="weightUnit" value={m.weightUnit} units={WEIGHT_UNITS} />
                        ) : k === 'length' ? (
                          <UnitSelect name="sizeUnit" value={m.sizeUnit} units={SIZE_UNITS} />
                        ) : (
                          <span className="w-36 text-xs text-gray-400">same unit</span>
                        ),
                      )}
                    </div>
                  ))}
                </div>,
                'Package weight and size (height is eBay’s depth), rounded up to the next ounce and whole inch. Sent only when all four have a value.',
              )}
              {row(
                'country',
                <div>
                  {line(<PropertyInput name="country" value={m.country} />, m.country)}
                  {sub('Into this eBay item specific:')}
                  <Input
                    name="countrySpecific"
                    defaultValue={m.countrySpecific}
                    aria-label="Country item specific"
                    className="h-8 w-72 text-sm"
                  />
                </div>,
                'The item specific above, or Country of Origin if the listing already uses that',
              )}
              {row(
                'images',
                <div className="space-y-1">
                  {line(<PropertyInput name="images" value={m.images} />, m.images)}
                  {note('A list of photo URLs; eBay takes the first 24.')}
                </div>,
                'Photos, in this order (replaces all of the listing’s photos)',
              )}
            </tbody>
          </Table>
          <div className="flex items-center gap-3">
            <SubmitButton pending="Saving…">Save mapping</SubmitButton>
            <span className="text-xs text-gray-500">
              The next check uses it, and re-checks changes already waiting.
            </span>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}

/** A Salsify value as people read it: text, lists joined, localized values in English. */
function rawText(v: unknown): string {
  if (v === null || v === undefined || v === '') return '';
  if (Array.isArray(v)) return v.map(rawText).filter(Boolean).join(', ');
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return rawText(o['en-US'] ?? Object.values(o)[0]);
  }
  return String(v);
}

async function PreviewCard({ query }: { query: string }) {
  const settings: UpdateSettings = await getUpdateSettings(db());
  const p = query ? await previewMapping(db(), query, settings) : null;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Preview</CardTitle>
        <CardDescription>
          See what the saved mapping makes of one product: the Salsify values it reads and what
          would be sent to eBay.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <form action={UPDATES_PATH} className="flex flex-wrap items-center gap-2">
          <input type="hidden" name="view" value="settings" />
          <Input
            name="preview"
            defaultValue={query}
            placeholder="Part Number or eBay item ID"
            aria-label="Part Number or eBay item ID"
            className="w-72"
          />
          <Button type="submit" variant="outline">
            Preview
          </Button>
        </form>
        {query && !p ? (
          <Alert kind="error">
            No Salsify product has Part Number or eBay ID “{query}”. Products come from the nightly
            Salsify sync.
          </Alert>
        ) : null}
        {p ? (
          <>
            <p className="text-sm text-gray-600">
              {p.partNumber ?? p.salsifyId}
              {p.ebayId ? (
                <>
                  {' · '}
                  <a
                    href={`https://www.ebay.com/itm/${p.ebayId}`}
                    target="_blank"
                    rel="noreferrer"
                    className="text-blue-600 hover:underline"
                  >
                    eBay {p.ebayId}
                  </a>
                </>
              ) : (
                ' · not on eBay'
              )}
            </p>
            <Table>
              <thead>
                <tr>
                  <Th>Field</Th>
                  <Th>Salsify</Th>
                  <Th>Sent to eBay</Th>
                </tr>
              </thead>
              <tbody>
                {p.rows.map((r) => (
                  <Tr key={r.field}>
                    <Td className="align-top font-medium whitespace-nowrap text-gray-900">
                      {FIELD_LABELS[r.field]}
                      {!settings.fields[r.field] ? (
                        <div className="text-xs font-normal text-gray-500">Not compared</div>
                      ) : null}
                    </Td>
                    <Td className="max-w-md align-top">
                      {r.sources.length ? (
                        <ul className="space-y-1">
                          {r.sources.map((s) => (
                            <li key={s.property}>
                              <span className="text-xs text-gray-500">{s.property}</span>
                              <div className="line-clamp-3 break-words text-gray-800">
                                {rawText(s.value) || <span className="text-gray-400">Empty</span>}
                              </div>
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <span className="text-gray-500">Template</span>
                      )}
                    </Td>
                    <Td className="max-w-md align-top">
                      {r.value === null ? (
                        <span className="text-gray-400">Nothing</span>
                      ) : (
                        <Value field={r.field} value={r.value} />
                      )}
                      {r.note ? <div className="mt-1 text-xs text-gray-500">{r.note}</div> : null}
                    </Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
          </>
        ) : null}
      </CardContent>
    </Card>
  );
}
