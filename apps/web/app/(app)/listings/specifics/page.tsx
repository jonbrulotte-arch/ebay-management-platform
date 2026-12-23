import Link from 'next/link';
import { ArrowLeft, Send, X } from 'lucide-react';
import {
  listingsMissingSpecifics,
  SPECIFICS_PATH,
  summarizeMissing,
  VALUE_SEPARATOR,
  type ListingMissing,
  type MissingSpecific,
} from '@emp/updates';
import { SubmitButton } from '@/components/form';
import { EmptyRow, Page, Table, Td, Th, Tr } from '@/components/page';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { can, requireUser } from '@/lib/auth';
import { db } from '@/lib/server';
import { cn } from '@/lib/utils';
import { SelectAll, TickedCount } from '../../onboarding/selection';
import { ListingsTabs } from '../tabs';
import { discardRefused, sendSpecifics } from './actions';
import { FillTicked } from './fill';

export const dynamic = 'force-dynamic';

const FORM = 'specifics-form';

export default async function SpecificsPage({
  searchParams,
}: {
  searchParams: Promise<{ name?: string; item?: string; ok?: string; error?: string }>;
}) {
  const user = await requireUser('listings.view');
  const { name, item, ok, error } = await searchParams;
  const canSend = can(user, 'listings.update');
  const all = await listingsMissingSpecifics(db(), item ? { itemIds: [item] } : {});

  let body;
  let title = 'Missing item specifics';
  if (item) {
    const l = all[0];
    title = l ? `Item specifics: ${l.sku ?? l.itemId}` : 'Item specifics';
    body = l ? (
      <ByListing listing={l} canSend={canSend} />
    ) : (
      <p className="text-sm text-gray-500">
        This listing isn&apos;t missing any item specifics now.
      </p>
    );
  } else if (name) {
    title = `Missing item specific: ${name}`;
    body = <BySpecific name={name} listings={all} canSend={canSend} />;
  } else body = <Overview listings={all} />;

  return (
    <Page
      title="Listings"
      description="Fill in the item specifics eBay asks for that live listings don't have, and send them to eBay. Values go to eBay only (not Salsify); the listing's other item specifics are kept."
      notice={{ ok, error }}
    >
      <ListingsTabs active="/listings" />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Link
            href={item || name ? SPECIFICS_PATH : '/listings?check=recommended-specifics'}
            className="flex items-center gap-1 text-sm text-blue-600 hover:underline"
          >
            <ArrowLeft className="h-4 w-4" />
            {item || name ? 'All missing item specifics' : 'Problems'}
          </Link>
          <h2 className="text-lg font-semibold text-gray-900">{title}</h2>
        </div>
      </div>
      {body}
    </Page>
  );
}

function Overview({ listings }: { listings: ListingMissing[] }) {
  const rows = summarizeMissing(listings);
  return (
    <>
      <p className="text-sm text-gray-700">
        {listings.length.toLocaleString('en-US')} listing{listings.length === 1 ? '' : 's'} miss
        item specifics. Pick one to fill it in on every listing that lacks it, or open a listing
        from Problems to fill in all of its own.
      </p>
      <Table>
        <thead>
          <tr>
            <Th>Item specific</Th>
            <Th>eBay</Th>
            <Th className="text-right">Listings missing it</Th>
            <Th>Status</Th>
            <Th />
          </tr>
        </thead>
        <tbody>
          {rows.length ? (
            rows.map((r) => (
              <Tr key={r.name}>
                <Td className="font-medium">{r.name}</Td>
                <Td>
                  <Badge variant={r.required ? 'warning' : 'default'}>
                    {r.required ? 'Required' : 'Recommended'}
                  </Badge>
                </Td>
                <Td className="text-right">{r.listings.toLocaleString('en-US')}</Td>
                <Td className="text-gray-500">
                  {[
                    r.queued ? `${r.queued} sending` : '',
                    r.failed ? `${r.failed} refused by eBay` : '',
                  ]
                    .filter(Boolean)
                    .join(' · ') || '—'}
                </Td>
                <Td className="text-right">
                  <Link
                    href={`${SPECIFICS_PATH}?name=${encodeURIComponent(r.name)}`}
                    className="text-blue-600 hover:underline"
                  >
                    Fill in
                  </Link>
                </Td>
              </Tr>
            ))
          ) : (
            <EmptyRow cols={5}>No live listing is missing item specifics.</EmptyRow>
          )}
        </tbody>
      </Table>
    </>
  );
}

/** One datalist per distinct list of eBay values, shared by the boxes that use it. */
function suggestionLists(specifics: MissingSpecific[]) {
  const ids = new Map<string, string>();
  const lists: { id: string; values: string[] }[] = [];
  for (const m of specifics) {
    if (m.selectionOnly || !m.values.length) continue;
    const key = m.values.join('\u0000');
    if (ids.has(key)) continue;
    const id = `values-${ids.size}`;
    ids.set(key, id);
    lists.push({ id, values: m.values });
  }
  const listFor = (m: MissingSpecific) =>
    m.selectionOnly || !m.values.length ? undefined : ids.get(m.values.join('\u0000'));
  return { lists, listFor };
}

function Suggestions({ lists }: { lists: { id: string; values: string[] }[] }) {
  return (
    <>
      {lists.map((l) => (
        <datalist key={l.id} id={l.id}>
          {l.values.map((v) => (
            <option key={v} value={v} />
          ))}
        </datalist>
      ))}
    </>
  );
}

function ValueBox({
  itemId,
  m,
  list,
  canSend,
  label,
}: {
  itemId: string;
  m: MissingSpecific;
  list?: string;
  canSend: boolean;
  label: string;
}) {
  const key = `v|${itemId}|${m.name}`;
  const sending = m.fix?.status === 'queued';
  const preset = m.fix ? m.fix.values.join(`${VALUE_SEPARATOR} `) : '';
  const disabled = !canSend || sending;
  if (m.selectionOnly)
    return (
      <select
        form={FORM}
        name={key}
        aria-label={label}
        defaultValue={m.values.find((v) => v === m.fix?.values[0]) ?? ''}
        disabled={disabled}
        className="h-8 w-72 rounded-md border border-gray-300 bg-white px-2 text-sm text-gray-900 focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 focus:outline-none disabled:bg-gray-50 disabled:text-gray-500"
      >
        <option value="">Choose…</option>
        {m.values.map((v) => (
          <option key={v} value={v}>
            {v}
          </option>
        ))}
      </select>
    );
  return (
    <Input
      form={FORM}
      name={key}
      aria-label={label}
      defaultValue={preset}
      list={list}
      disabled={disabled}
      placeholder={m.multiValued ? `One or more, separated by ${VALUE_SEPARATOR}` : 'Value'}
      className="h-8 w-72"
    />
  );
}

function Status({ itemId, m, canSend }: { itemId: string; m: MissingSpecific; canSend: boolean }) {
  if (!m.fix) return <span className="text-gray-400">—</span>;
  if (m.fix.status === 'queued') return <Badge variant="secondary">Sending…</Badge>;
  return (
    <div className="space-y-1">
      <Badge variant="destructive">Refused by eBay</Badge>
      <div className="max-w-xs text-xs text-red-700">{m.fix.error}</div>
      {canSend ? (
        <button
          type="submit"
          form={FORM}
          formAction={discardRefused.bind(null, itemId, m.name)}
          className="flex items-center gap-1 text-xs text-gray-500 hover:text-gray-900"
        >
          <X className="h-3 w-3" />
          Discard
        </button>
      ) : null}
    </div>
  );
}

function SendBar({ canSend, children }: { canSend: boolean; children?: React.ReactNode }) {
  if (!canSend) return null;
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-lg border border-gray-200 bg-white px-4 py-3">
      {children}
      <SubmitButton form={FORM} size="sm" formAction={sendSpecifics} pending="Sending…">
        <Send className="h-4 w-4" />
        Send filled to eBay
      </SubmitButton>
      <span className="text-xs text-gray-500">
        Only boxes with a value are sent; empty ones are left as they are.
      </span>
    </div>
  );
}

function BySpecific({
  name,
  listings,
  canSend,
}: {
  name: string;
  listings: ListingMissing[];
  canSend: boolean;
}) {
  const rows = listings
    .map((l) => ({ l, m: l.missing.find((m) => m.name === name) }))
    .filter((r): r is { l: ListingMissing; m: MissingSpecific } => !!r.m);
  const { lists, listFor } = suggestionLists(rows.map((r) => r.m));
  // The fill box suggests the most common list (one category usually dominates).
  const fillList = rows.length ? listFor(rows[0]!.m) : undefined;
  const required = rows.some((r) => r.m.required);
  const multi = rows.some((r) => r.m.multiValued);
  return (
    <form id={FORM} className="space-y-4">
      <input type="hidden" name="back-name" value={name} />
      <Suggestions lists={lists} />
      <p className="text-sm text-gray-700">
        {rows.length.toLocaleString('en-US')} listing{rows.length === 1 ? '' : 's'} miss{' '}
        <strong>{name}</strong> ({required ? 'required' : 'recommended'} by eBay). Type a value per
        listing, or tick listings and fill them together; eBay&apos;s suggestions appear as you
        type, and a pick-list means eBay accepts only those values.
        {multi ? ` Separate several values with ${VALUE_SEPARATOR}.` : ''}
      </p>
      <SendBar canSend={canSend}>
        <TickedCount form={FORM} idle="Tick listings to fill them together" />
        <FillTicked form={FORM} name={name} list={fillList} />
      </SendBar>
      <Table>
        <thead>
          <tr>
            {canSend ? (
              <Th className="w-10">
                <SelectAll form={FORM} />
              </Th>
            ) : null}
            <Th>Listing</Th>
            <Th>{name}</Th>
            <Th>Status</Th>
            <Th>Other missing</Th>
          </tr>
        </thead>
        <tbody>
          {rows.length ? (
            rows.map(({ l, m }) => (
              <Tr key={l.itemId}>
                {canSend ? (
                  <Td>
                    <input
                      type="checkbox"
                      name="id"
                      value={l.itemId}
                      form={FORM}
                      disabled={m.fix?.status === 'queued'}
                      aria-label={`Tick ${l.sku ?? l.itemId}`}
                      className="h-4 w-4 rounded border-gray-300 text-blue-600"
                    />
                  </Td>
                ) : null}
                <Td className="min-w-64">
                  <ListingCell l={l} />
                </Td>
                <Td>
                  <ValueBox
                    itemId={l.itemId}
                    m={m}
                    list={listFor(m)}
                    canSend={canSend}
                    label={`${name} for ${l.sku ?? l.itemId}`}
                  />
                </Td>
                <Td>
                  <Status itemId={l.itemId} m={m} canSend={canSend} />
                </Td>
                <Td className="text-gray-500">
                  {l.missing.length > 1 ? (
                    <Link
                      href={`${SPECIFICS_PATH}?item=${l.itemId}`}
                      className="text-blue-600 hover:underline"
                    >
                      {l.missing.length - 1} more
                    </Link>
                  ) : (
                    '—'
                  )}
                </Td>
              </Tr>
            ))
          ) : (
            <EmptyRow cols={canSend ? 5 : 4}>No live listing is missing {name} now.</EmptyRow>
          )}
        </tbody>
      </Table>
    </form>
  );
}

function ByListing({ listing: l, canSend }: { listing: ListingMissing; canSend: boolean }) {
  const { lists, listFor } = suggestionLists(l.missing);
  return (
    <form id={FORM} className="space-y-4">
      <input type="hidden" name="back-item" value={l.itemId} />
      <Suggestions lists={lists} />
      <div className="rounded-lg border border-gray-200 bg-white px-4 py-3">
        <ListingCell l={l} />
      </div>
      <SendBar canSend={canSend} />
      <Table>
        <thead>
          <tr>
            <Th>Item specific</Th>
            <Th>eBay</Th>
            <Th>Value</Th>
            <Th>Status</Th>
          </tr>
        </thead>
        <tbody>
          {l.missing.map((m) => (
            <Tr key={m.name}>
              <Td className="font-medium whitespace-nowrap">
                <Link
                  href={`${SPECIFICS_PATH}?name=${encodeURIComponent(m.name)}`}
                  className="hover:underline"
                  title="Fill this in on every listing that lacks it"
                >
                  {m.name}
                </Link>
              </Td>
              <Td>
                <Badge variant={m.required ? 'warning' : 'default'}>
                  {m.required ? 'Required' : 'Recommended'}
                </Badge>
              </Td>
              <Td>
                <ValueBox
                  itemId={l.itemId}
                  m={m}
                  list={listFor(m)}
                  canSend={canSend}
                  label={m.name}
                />
                {m.multiValued ? (
                  <div className="mt-1 text-xs text-gray-500">
                    Several allowed, separated by {VALUE_SEPARATOR}
                  </div>
                ) : null}
              </Td>
              <Td>
                <Status itemId={l.itemId} m={m} canSend={canSend} />
              </Td>
            </Tr>
          ))}
        </tbody>
      </Table>
    </form>
  );
}

function ListingCell({ l }: { l: ListingMissing }) {
  return (
    <>
      <a
        href={`https://www.ebay.com/itm/${l.itemId}`}
        target="_blank"
        rel="noreferrer"
        className={cn('text-blue-600 hover:underline')}
      >
        {l.title}
      </a>
      <div className="text-xs text-gray-500">
        {l.itemId}
        {l.sku ? ` · ${l.sku}` : ''}
      </div>
    </>
  );
}
