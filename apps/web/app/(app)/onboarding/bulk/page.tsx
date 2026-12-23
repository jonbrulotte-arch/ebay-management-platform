import type { Metadata } from 'next';
import Link from 'next/link';
import type { CategoryAspect } from '@emp/ebay';
import {
  boardListings,
  cachedCategoryAspects,
  categoryDetails,
  EDITABLE_STATES,
  getOnboardingSettings,
  loadRaw,
} from '@emp/onboarding';
import { Alert } from '@/components/form';
import { Page } from '@/components/page';
import { can, requireUser } from '@/lib/auth';
import { db, shippingPolicies } from '@/lib/server';
import { saveBulk, saveSalsifyProperty, syncSalsify } from '../actions';
import { MAX_BULK_LISTINGS } from '../parse';
import { STATE_LABEL } from '../state';
import { BulkGrid } from './grid';
import type { BulkColumn, BulkRow } from './types';

export const metadata: Metadata = { title: 'Bulk edit listings' };
export const dynamic = 'force-dynamic';

/** Most of eBay's values to suggest per column (some item specifics have thousands). */
const MAX_SUGGESTIONS = 200;

const join = (v: string[] | undefined) => (v?.length ? v.join('; ') : '');

export default async function BulkEditPage({
  searchParams,
}: {
  searchParams: Promise<{ id?: string | string[]; ok?: string; error?: string }>;
}) {
  const user = await requireUser('listings.publish');
  const { id, ok, error } = await searchParams;
  const wanted = new Set(
    (Array.isArray(id) ? id : id ? [id] : [])
      .map(Number)
      .filter((n) => Number.isInteger(n) && n > 0)
      .slice(0, MAX_BULK_LISTINGS),
  );

  // In board order (by SKU); listings already sent to eBay can't be edited here.
  const all = (await boardListings(db())).filter((l) => wanted.has(l.id));
  const listings = all.filter((l) => EDITABLE_STATES.includes(l.state));
  const skipped = all.length - listings.length;

  const categories = [...new Set(listings.map((l) => l.draft?.categoryId ?? '').filter(Boolean))];
  const names = await categoryDetails(db(), categories);
  const aspectsBy = new Map<string, CategoryAspect[]>();
  for (const c of categories) aspectsBy.set(c, (await cachedCategoryAspects(db(), c)) ?? []);

  // One column per item specific in any of the listings' categories (merged by name).
  const specCols = new Map<string, BulkColumn>();
  for (const aspects of aspectsBy.values())
    for (const a of aspects) {
      const key = `spec:${a.name}`;
      const col = specCols.get(key) ?? {
        key,
        label: a.name,
        required: false,
        recommended: false,
        multiValued: false,
        values: [],
        main: false,
      };
      col.required ||= a.required;
      col.recommended ||= a.recommended;
      col.multiValued ||= a.multiValued;
      if (col.values.length < MAX_SUGGESTIONS)
        col.values = [...new Set([...col.values, ...a.values])].slice(0, MAX_SUGGESTIONS);
      specCols.set(key, col);
    }

  const rows: BulkRow[] = listings.map((l) => {
    const d = l.draft;
    const aspects = aspectsBy.get(d?.categoryId ?? '') ?? [];
    const inCategory = new Set(aspects.map((a) => `spec:${a.name}`));
    const axes = new Set((d?.variations?.axes ?? []).map((a) => `spec:${a.name}`));
    const current: Record<string, string> = {
      title: d?.title ?? '',
      categoryId: d?.categoryId ?? '',
      shippingPolicyId: d?.sellerProfiles.shippingProfileId ?? '',
    };
    const overrides: Record<string, string> = {
      title: l.overrides.title ?? '',
      categoryId: l.overrides.categoryId ?? '',
      shippingPolicyId: l.overrides.shippingPolicyId ?? '',
    };
    for (const [name, v] of Object.entries(d?.itemSpecifics ?? {}))
      current[`spec:${name}`] = join(v);
    for (const [name, v] of Object.entries(l.overrides.itemSpecifics ?? {}))
      overrides[`spec:${name}`] = join(v);
    const s = l.members.map((m) => m.partNumber ?? m.salsifyId);
    return {
      id: l.id,
      skus: s.length > 2 ? `${s[0]} … ${s.at(-1)} (${s.length})` : s.join(', '),
      title: l.overrides.title || d?.title || '',
      state: l.state,
      stateLabel: STATE_LABEL[l.state],
      categoryName: d?.categoryId ? (names.get(d.categoryId)?.name ?? null) : null,
      errors: l.problems
        .filter((p) => p.severity === 'error')
        .map((p) => ({ field: p.field, message: p.message })),
      current,
      overrides,
      locked: [...specCols.keys()].filter((k) => !inCategory.has(k) || axes.has(k)),
    };
  });

  const settings = await getOnboardingSettings(db());
  const propertyBySpecific = settings.salsifyPropertyBySpecific;
  // Salsify property IDs seen on these products (and their parents), to suggest when mapping.
  const raws = await loadRaw(
    db(),
    listings.flatMap((l) => l.members.map((m) => m.salsifyId)),
  );
  const propertyIds = [...new Set([...raws.values()].flatMap((r) => Object.keys(r)))]
    .filter((k) => !k.startsWith('salsify:'))
    .sort((a, b) => a.localeCompare(b))
    .slice(0, 3000);

  // Required and recommended first; columns that some listing has a value for are also shown.
  for (const col of specCols.values())
    col.main =
      col.required ||
      col.recommended ||
      !!propertyBySpecific[col.label] ||
      rows.some((r) => r.current[col.key] || r.overrides[col.key]);
  const specs = [...specCols.values()].sort(
    (a, b) =>
      Number(b.required) - Number(a.required) ||
      Number(b.recommended) - Number(a.recommended) ||
      a.label.localeCompare(b.label),
  );
  const policies = await shippingPolicies();
  const columns: BulkColumn[] = [
    {
      key: 'title',
      label: 'Title',
      required: false,
      recommended: false,
      multiValued: false,
      values: [],
      main: true,
    },
    {
      key: 'categoryId',
      label: 'eBay category',
      required: false,
      recommended: false,
      multiValued: false,
      values: [],
      main: true,
    },
    {
      key: 'shippingPolicyId',
      label: 'Shipping policy',
      required: false,
      recommended: false,
      multiValued: false,
      values: [],
      main: true,
      // Without eBay's list (not connected), the column takes policy IDs as text.
      ...(policies ? { options: policies.map((p) => ({ value: p.id, label: p.name })) } : {}),
    },
    ...specs,
  ];
  const missingAspects = categories.filter((c) => !aspectsBy.get(c)?.length);

  return (
    <Page
      title="Bulk edit listings"
      description={
        <>
          {listings.length} listing{listings.length === 1 ? '' : 's'} in {categories.length} eBay
          categor{categories.length === 1 ? 'y' : 'ies'}. A greyed value is what the listing has
          now; type to override it, clear a cell to go back to it.{' '}
          <Link href="/onboarding" className="text-blue-600 hover:underline">
            Back to the board
          </Link>
        </>
      }
      notice={{ ok, error }}
    >
      {skipped ? (
        <Alert kind="warning">
          {skipped} ticked listing{skipped === 1 ? ' has' : 's have'} been sent to eBay and{' '}
          {skipped === 1 ? 'is' : 'are'} not shown.
        </Alert>
      ) : null}
      {missingAspects.length ? (
        <Alert kind="warning">
          eBay&apos;s item specifics aren&apos;t loaded yet for categor
          {missingAspects.length === 1 ? 'y' : 'ies'} {missingAspects.join(', ')}. They load when a
          listing in the category is checked (Refresh on the board).
        </Alert>
      ) : null}
      {listings.length ? (
        <BulkGrid
          rows={rows}
          columns={columns}
          categoryNames={Object.fromEntries([...names].map(([k, v]) => [k, v.path]))}
          action={saveBulk}
          sync={syncSalsify}
          saveProperty={saveSalsifyProperty}
          canMap={can(user, 'onboarding.settings')}
          propertyBySpecific={propertyBySpecific}
          propertyIds={propertyIds}
        />
      ) : (
        <Alert kind="info">
          No listings to edit. Tick listings on the board, then choose Bulk edit ticked.
        </Alert>
      )}
    </Page>
  );
}
