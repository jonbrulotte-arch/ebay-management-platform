import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ArrowLeft } from 'lucide-react';
import { loadEnv } from '@emp/config';
import {
  boardListing,
  cachedCategoryAspects,
  categoryDetails,
  EDITABLE_STATES,
  getOnboardingSettings,
} from '@emp/onboarding';
import { CategoryPicker } from '@/components/category-picker';
import { Alert, Label, SubmitButton } from '@/components/form';
import { Page, Table, Td, Th, Tr } from '@/components/page';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { can, requireUser } from '@/lib/auth';
import { db, shippingPolicies } from '@/lib/server';
import {
  dryRun,
  hold,
  publish,
  resubmit,
  retry,
  retryWriteBack,
  saveOverrides,
  ungroup,
} from '../actions';
import { formatAxisValues, formatSpecifics } from '../parse';
import { ItemSpecificsFields } from './item-specifics';
import { policyName, ShippingPolicyField } from '../shipping-policy';
import { errorsOf, money, StateBadge, warningsOf } from '../state';

export const metadata: Metadata = { title: 'Onboarding listing' };
export const dynamic = 'force-dynamic';

const CATEGORY_SOURCE: Record<string, string> = {
  override: 'set on this page',
  salsify: 'from eBay Category Number in Salsify',
  'jsp-category': 'from the JSP Category map in onboarding settings',
};

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs font-medium text-gray-500">{label}</dt>
      <dd className="mt-0.5 text-sm text-gray-900">{children}</dd>
    </div>
  );
}

export default async function ListingPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ ok?: string; error?: string }>;
}) {
  const user = await requireUser('onboarding.view');
  const { id } = await params;
  const notice = await searchParams;
  const l = Number.isInteger(Number(id)) ? await boardListing(db(), Number(id)) : null;
  if (!l) notFound();

  const categoryNames = await categoryDetails(db(), [
    l.draft?.categoryId ?? '',
    l.overrides.categoryId ?? '',
  ]);
  const editable = EDITABLE_STATES.includes(l.state);
  const listingCategory = l.draft?.categoryId ?? '';
  const aspects = await cachedCategoryAspects(db(), listingCategory);
  const categoryDefaults =
    (await getOnboardingSettings(db())).itemSpecificsByCategory[listingCategory] ?? {};
  const aspectNames = new Set((aspects ?? []).map((a) => a.name));
  const perVariation = l.draft?.variations?.axes.map((a) => a.name) ?? [];
  // Overrides for names eBay doesn't list stay in the free-text box.
  const otherOverrides = Object.fromEntries(
    Object.entries(l.overrides.itemSpecifics ?? {}).filter(([k]) => !aspectNames.has(k)),
  );
  const canPublish = can(user, 'listings.publish');
  const canWriteBack = can(user, 'salsify.writeback');
  const canSetDefaults = can(user, 'onboarding.settings');
  const errors = errorsOf(l.problems);
  const warnings = warningsOf(l.problems);
  const d = l.draft;
  const policies = await shippingPolicies();
  const orgId = loadEnv().SALSIFY_ORG_ID;
  const hidden = <input type="hidden" name="id" value={l.id} />;

  return (
    <Page
      title={l.title || '(untitled)'}
      description={
        <span className="flex flex-wrap items-center gap-2">
          <Link
            href="/onboarding"
            className="inline-flex items-center gap-1 text-blue-600 hover:underline"
          >
            <ArrowLeft className="h-4 w-4" /> Onboarding
          </Link>
          <span>·</span>
          <StateBadge state={l.state} />
          <span>
            {l.kind === 'variation'
              ? `Variation listing, ${l.members.length} products`
              : 'Single listing'}
          </span>
          {l.ebayItemId ? (
            <a
              href={`https://www.ebay.com/itm/${l.ebayItemId}`}
              target="_blank"
              rel="noreferrer"
              className="text-blue-600 hover:underline"
            >
              eBay item {l.ebayItemId}
            </a>
          ) : null}
        </span>
      }
      notice={notice}
      actions={
        canPublish ? (
          <>
            {editable && l.kind === 'variation' ? (
              <form action={ungroup}>
                {hidden}
                <SubmitButton variant="ghost" pending="Splitting…">
                  Split into separate listings
                </SubmitButton>
              </form>
            ) : null}
            {editable && l.state !== 'failed' ? (
              <form action={hold}>
                {hidden}
                <input type="hidden" name="held" value={l.state === 'held' ? '0' : '1'} />
                <SubmitButton variant="outline" pending="Saving…">
                  {l.state === 'held' ? 'Release hold' : 'Hold'}
                </SubmitButton>
              </form>
            ) : null}
            {l.state === 'failed' ? (
              <form action={retry}>
                {hidden}
                <SubmitButton variant="outline" pending="Checking…">
                  Check again
                </SubmitButton>
              </form>
            ) : null}
            {editable ? (
              <form action={dryRun}>
                {hidden}
                <SubmitButton variant="outline" pending="Asking eBay…" disabled={errors.length > 0}>
                  Dry run with eBay
                </SubmitButton>
              </form>
            ) : null}
            {l.state === 'failed' && canWriteBack ? (
              <form action={resubmit}>
                {hidden}
                <SubmitButton pending="Checking and publishing…" disabled={errors.length > 0}>
                  Resubmit to eBay
                </SubmitButton>
              </form>
            ) : null}
            {l.state === 'ready' && canWriteBack ? (
              <form action={publish}>
                {hidden}
                <SubmitButton pending="Publishing…">Publish to eBay</SubmitButton>
              </form>
            ) : null}
            {l.state === 'published' && canWriteBack ? (
              <form action={retryWriteBack}>
                {hidden}
                <SubmitButton pending="Writing…">Write back to Salsify</SubmitButton>
              </form>
            ) : null}
          </>
        ) : null
      }
    >
      {l.lastError ? (
        <Alert kind="error">
          <p className="font-medium">
            {l.state === 'failed' ? 'eBay rejected this listing' : 'Last error'}
          </p>
          <pre className="mt-1 font-sans whitespace-pre-wrap">{l.lastError}</pre>
        </Alert>
      ) : null}
      {l.verifyResult && editable ? (
        l.verifyResult.ok ? (
          <Alert kind="success">
            Dry run {l.verifiedAt?.toLocaleString('en-US', { timeZone: 'America/New_York' })}: eBay
            would accept this listing.
            {Object.keys(l.verifyResult.fees).length
              ? ` Fees: ${Object.entries(l.verifyResult.fees)
                  .map(([k, v]) => `${k} $${v.toFixed(2)}`)
                  .join(', ')}.`
              : ''}
            {l.verifyResult.warnings.map((w) => (
              <span key={w} className="mt-1 block text-amber-800">
                {w}
              </span>
            ))}
          </Alert>
        ) : (
          <Alert kind="error">
            Dry run: eBay would not accept this listing.
            {l.verifyResult.errors.map((e) => (
              <span key={e} className="mt-1 block">
                {e}
              </span>
            ))}
          </Alert>
        )
      ) : null}

      {errors.length || warnings.length ? (
        <Card>
          <CardHeader>
            <CardTitle>Problems</CardTitle>
            <CardDescription>
              Errors must be fixed (in Salsify, in onboarding settings, or below) before publishing.
              Salsify changes are picked up on the next check.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <ul className="space-y-1.5 text-sm">
              {errors.map((p, i) => (
                <li key={`e${i}`} className="text-red-700">
                  <span className="font-mono text-xs text-red-500">{p.field}</span> {p.message}
                </li>
              ))}
              {warnings.map((p, i) => (
                <li key={`w${i}`} className="text-amber-700">
                  <span className="font-mono text-xs text-amber-500">{p.field}</span> {p.message}
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      ) : null}

      {d ? (
        <Card>
          <CardHeader>
            <CardTitle>What will be sent to eBay</CardTitle>
          </CardHeader>
          <CardContent className="space-y-6">
            {d.pictureUrls.length ? (
              <div className="flex flex-wrap gap-2">
                {d.pictureUrls.map((u) => (
                  <img
                    key={u}
                    src={u.replace('w_2000%2Ch_2000', 'w_200%2Ch_200')}
                    alt=""
                    className="h-24 w-24 rounded border border-gray-200 object-contain"
                  />
                ))}
              </div>
            ) : null}
            <dl className="grid grid-cols-2 gap-4 md:grid-cols-4">
              <Fact label="Title">
                {d.title} <span className="text-gray-400">({d.title.length}/80)</span>
              </Fact>
              <Fact label="eBay category">
                {d.categoryId || '—'}
                {categoryNames.get(d.categoryId) ? (
                  <span className="block text-xs text-gray-700">
                    {categoryNames.get(d.categoryId)!.path}
                  </span>
                ) : null}
                {l.categorySource ? (
                  <span className="block text-xs text-gray-500">
                    {CATEGORY_SOURCE[l.categorySource]}
                  </span>
                ) : null}
              </Fact>
              {d.variations ? null : (
                <>
                  <Fact label="SKU">{d.sku}</Fact>
                  <Fact label="Price">{money(d.price)}</Fact>
                  <Fact label="Starting quantity">{d.quantity}</Fact>
                  <Fact label="UPC">{d.upc || 'Does not apply'}</Fact>
                </>
              )}
              <Fact label="Shipping policy">
                {d.sellerProfiles.shippingProfileId
                  ? policyName(policies, d.sellerProfiles.shippingProfileId)
                  : '—'}
                {l.overrides.shippingPolicyId ? (
                  <span className="text-gray-500"> (chosen for this listing)</span>
                ) : null}
              </Fact>
              <Fact label="Ships from">
                {[d.location?.postalCode, d.location?.location].filter(Boolean).join(', ') || '—'}
              </Fact>
              <Fact label="Return / payment policy">
                {d.sellerProfiles.returnProfileId || '—'} /{' '}
                {d.sellerProfiles.paymentProfileId || '—'}
              </Fact>
            </dl>
            <p className="text-xs text-gray-500">
              Quantity is set only when the listing is created; the inventory feed manages it after
              that.
            </p>

            {d.variations ? (
              <Table>
                <thead>
                  <tr>
                    <Th>SKU</Th>
                    {d.variations.axes.map((a) => (
                      <Th key={a.name}>{a.name}</Th>
                    ))}
                    <Th className="text-right">Price</Th>
                    <Th className="text-right">Qty</Th>
                    <Th>UPC</Th>
                  </tr>
                </thead>
                <tbody>
                  {d.variations.items.map((v) => (
                    <Tr key={v.sku}>
                      <Td className="font-mono">{v.sku}</Td>
                      {d.variations!.axes.map((a) => (
                        <Td key={a.name}>
                          {v.specifics[a.name] || <span className="text-red-600">missing</span>}
                        </Td>
                      ))}
                      <Td className="text-right">{money(v.price)}</Td>
                      <Td className="text-right">{v.quantity}</Td>
                      <Td>{v.upc || 'Does not apply'}</Td>
                    </Tr>
                  ))}
                </tbody>
              </Table>
            ) : null}

            <Table>
              <thead>
                <tr>
                  <Th>Item specific</Th>
                  <Th>Value</Th>
                </tr>
              </thead>
              <tbody>
                {Object.entries(d.itemSpecifics).map(([k, v]) => (
                  <Tr key={k}>
                    <Td className="text-gray-700">{k}</Td>
                    <Td>{v.join(', ')}</Td>
                  </Tr>
                ))}
              </tbody>
            </Table>

            <div>
              <h3 className="mb-2 text-sm font-medium text-gray-700">Description</h3>
              <iframe
                title="Description preview"
                sandbox=""
                srcDoc={d.descriptionHtml}
                className="h-96 w-full rounded-lg border border-gray-200 bg-white"
              />
            </div>
          </CardContent>
        </Card>
      ) : null}

      {editable && canPublish ? (
        <Card>
          <CardHeader>
            <CardTitle>Change this listing</CardTitle>
            <CardDescription>
              Leave a field empty to use the Salsify value. Better still, fix the data in Salsify so
              other channels get it too.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form action={saveOverrides} className="max-w-2xl space-y-5">
              {hidden}
              <div>
                <Label htmlFor="title" optional>
                  Title
                </Label>
                <Input
                  id="title"
                  name="title"
                  maxLength={80}
                  defaultValue={l.overrides.title ?? ''}
                />
              </div>
              <div>
                <Label htmlFor="categoryId" optional>
                  eBay category
                </Label>
                <CategoryPicker
                  id="categoryId"
                  name="categoryId"
                  defaultValue={l.overrides.categoryId ?? ''}
                  defaultPath={
                    l.overrides.categoryId
                      ? categoryNames.get(l.overrides.categoryId)?.path
                      : undefined
                  }
                  suggestFor={d?.title || l.title}
                />
              </div>
              <ShippingPolicyField value={l.overrides.shippingPolicyId ?? ''} policies={policies} />
              <div>
                <h3 className="text-sm font-medium text-gray-900">Item specifics</h3>
                <p className="mt-0.5 mb-3 text-xs text-gray-500">
                  {aspects
                    ? `eBay's item specifics for category ${listingCategory}. Type or pick a value; leave a field empty to keep the value shown under it.`
                    : listingCategory
                      ? "eBay's item specifics for this category appear here after the listing's next check."
                      : 'Choose an eBay category first; its item specifics then appear here.'}
                </p>
                {aspects ? (
                  <ItemSpecificsFields
                    aspects={aspects}
                    current={d?.itemSpecifics ?? {}}
                    overrides={l.overrides.itemSpecifics ?? {}}
                    categoryDefaults={categoryDefaults}
                    problems={l.problems}
                    perVariation={perVariation}
                  />
                ) : null}
                {aspects && canSetDefaults ? (
                  <label className="mt-3 flex items-start gap-2 text-sm text-gray-700">
                    <input
                      type="checkbox"
                      name="categoryDefaults"
                      className="mt-0.5 h-4 w-4 rounded border-gray-300"
                    />
                    <span>
                      Also use the values entered above for every listing in category{' '}
                      {listingCategory} that has no value from Salsify
                    </span>
                  </label>
                ) : null}
              </div>
              <div>
                <Label htmlFor="itemSpecifics" optional>
                  Other item specifics
                </Label>
                <Textarea
                  id="itemSpecifics"
                  name="itemSpecifics"
                  rows={3}
                  placeholder={'Type: Tire Marking Crayon\nNumber of Pieces: 12'}
                  defaultValue={formatSpecifics(
                    aspects ? otherOverrides : l.overrides.itemSpecifics,
                  )}
                />
                <p className="mt-1 text-xs text-gray-500">
                  One per line as Name: value. Separate several values with ;. &quot;Name:&quot;
                  with no value removes it.
                </p>
              </div>
              {l.kind === 'variation' ? (
                <>
                  <div>
                    <Label htmlFor="axes" optional>
                      Variation axes
                    </Label>
                    <Input
                      id="axes"
                      name="axes"
                      placeholder="Color, Glove Size"
                      defaultValue={(l.overrides.axes ?? []).join(', ')}
                    />
                    <p className="mt-1 text-xs text-gray-500">
                      Salsify properties that tell the products apart, separated by commas. Empty:
                      detected from Color, Glove Size, Apparel Size and Size.
                    </p>
                  </div>
                  <div>
                    <Label htmlFor="axisValues" optional>
                      Missing variation values
                    </Label>
                    <Textarea
                      id="axisValues"
                      name="axisValues"
                      rows={3}
                      placeholder="FROGSA-70-008: Color=Tan"
                      defaultValue={formatAxisValues(l.overrides.axisValues)}
                    />
                  </div>
                </>
              ) : null}
              <SubmitButton pending="Saving…">Save and check</SubmitButton>
            </form>
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>Salsify products</CardTitle>
        </CardHeader>
        <CardContent>
          <ul className="space-y-1 text-sm">
            {l.members.map((m) => (
              <li key={m.salsifyId}>
                {orgId ? (
                  <a
                    href={`https://app.salsify.com/app/orgs/${orgId}/products/${encodeURIComponent(m.salsifyId)}`}
                    target="_blank"
                    rel="noreferrer"
                    className="font-mono text-blue-600 hover:underline"
                  >
                    {m.partNumber ?? m.salsifyId}
                  </a>
                ) : (
                  <span className="font-mono">{m.partNumber ?? m.salsifyId}</span>
                )}
                {m.parentId ? <span className="text-gray-500"> · family {m.parentId}</span> : null}
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>
    </Page>
  );
}
