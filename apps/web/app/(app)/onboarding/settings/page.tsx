import type { Metadata } from 'next';
import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';
import type { BusinessPolicy, PolicyKind } from '@emp/ebay';
import { inventoryConfigFromEnv } from '@emp/inventory';
import {
  categoriesUsedByJspCategory,
  categoryDetails,
  categoryTreeInfo,
  getOnboardingSettings,
  onboardingVocabulary,
} from '@emp/onboarding';
import { CategoryPicker } from '@/components/category-picker';
import { Alert, Label, SubmitButton } from '@/components/form';
import { Page } from '@/components/page';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { requireUser } from '@/lib/auth';
import { db, policiesClient } from '@/lib/server';
import { refreshCategories, saveSettings } from './actions';
import { formatPairs, formatSites, NONE } from './parse';

export const metadata: Metadata = { title: 'Onboarding settings' };
export const dynamic = 'force-dynamic';

function PolicyField({
  name,
  label,
  value,
  policies,
  kind,
  hint,
}: {
  name: string;
  label: string;
  value: string;
  policies: BusinessPolicy[] | null;
  kind: PolicyKind;
  hint?: string;
}) {
  const options = (policies ?? []).filter((p) => p.kind === kind);
  return (
    <div>
      <Label htmlFor={name}>{label}</Label>
      {policies ? (
        <Select name={name} defaultValue={value || NONE}>
          <SelectTrigger id={name} className="max-w-md">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NONE}>None</SelectItem>
            {value && !options.some((p) => p.id === value) ? (
              <SelectItem value={value}>{value} (not found on eBay)</SelectItem>
            ) : null}
            {options.map((p) => (
              <SelectItem key={p.id} value={p.id}>
                {p.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : (
        <Input
          id={name}
          name={name}
          defaultValue={value}
          placeholder="Policy ID"
          className="max-w-md"
        />
      )}
      {hint ? <p className="mt-1 text-xs text-gray-500">{hint}</p> : null}
    </div>
  );
}

export default async function OnboardingSettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ ok?: string; error?: string }>;
}) {
  await requireUser('onboarding.settings');
  const inventoryReady = inventoryConfigFromEnv() !== null;
  const notice = await searchParams;
  const [settings, vocab] = await Promise.all([
    getOnboardingSettings(db()),
    onboardingVocabulary(db()),
  ]);
  let policies: BusinessPolicy[] | null = null;
  let policyError: string | null = null;
  try {
    policies = await policiesClient().all();
  } catch (e) {
    policyError = e instanceof Error ? e.message : String(e);
  }

  const shipMethods = [
    ...new Set([
      ...vocab.shipMethods.map((m) => m.value),
      ...Object.keys(settings.shippingPolicyByShipMethod),
    ]),
  ];
  const shipCount = new Map(vocab.shipMethods.map((m) => [m.value, m.count]));
  const [tree, used] = await Promise.all([
    categoryTreeInfo(db()),
    categoriesUsedByJspCategory(db()),
  ]);
  const needed = new Map(vocab.jspCategoriesWithoutEbayCategory.map((c) => [c.value, c]));
  // JSP Categories that products need and nobody has mapped (most products first), then mapped ones.
  const paths = [
    ...vocab.jspCategoriesWithoutEbayCategory
      .filter((c) => !settings.categoryByJspCategory[c.value])
      .map((c) => c.value),
    ...Object.keys(settings.categoryByJspCategory).sort(),
  ];
  const usedBy = (path: string) => (used.get(path) ?? []).slice(0, 3);
  const names = await categoryDetails(
    db(),
    paths.flatMap((p) => [
      settings.categoryByJspCategory[p] ?? '',
      ...usedBy(p).map((u) => u.categoryId),
    ]),
  );
  const rows = paths.map((path) => ({
    path,
    count: needed.get(path)?.count ?? 0,
    current: settings.categoryByJspCategory[path] ?? '',
    suggestFor: needed.get(path)?.sampleName ?? path.split('|').at(-1)!,
    hints: usedBy(path).map((u) => ({
      categoryId: u.categoryId,
      path: names.get(u.categoryId)?.path ?? `Category ${u.categoryId}`,
      note: `${u.listings} live listing${u.listings > 1 ? 's' : ''}`,
    })),
  }));

  return (
    <Page
      title="Onboarding settings"
      description={
        <Link
          href="/onboarding"
          className="inline-flex items-center gap-1 text-blue-600 hover:underline"
        >
          <ArrowLeft className="h-4 w-4" /> Onboarding
        </Link>
      }
      notice={notice}
    >
      {policyError ? (
        <Alert kind="warning">
          Could not load business policies from eBay ({policyError}). Enter policy IDs by hand, or
          reconnect eBay on the dashboard.
        </Alert>
      ) : null}
      <Card>
        <CardContent className="flex flex-wrap items-center justify-between gap-4 pt-6">
          <p className="text-sm text-gray-700">
            {tree.count
              ? `eBay category list: ${tree.count.toLocaleString('en-US')} categories, updated ${tree.updatedAt?.toLocaleDateString('en-US', { timeZone: 'America/New_York' })}. Refreshed every Sunday.`
              : 'The eBay category list has not been loaded yet. Load it to search categories by name.'}
          </p>
          <form action={refreshCategories}>
            <SubmitButton variant="outline" size="sm" pending="Loading from eBay…">
              {tree.count ? 'Refresh eBay categories' : 'Load eBay categories'}
            </SubmitButton>
          </form>
        </CardContent>
      </Card>
      <form action={saveSettings} className="space-y-6">
        <Card>
          <CardHeader>
            <CardTitle>Publishing</CardTitle>
            <CardDescription>
              With auto-publish off, listings that pass every check wait on the board until someone
              clicks Publish. Turn it on once the first listings look right.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-5">
            <label className="flex items-center gap-2 text-sm text-gray-700">
              <input
                type="checkbox"
                name="autoPublish"
                defaultChecked={settings.autoPublish}
                className="h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
              />
              Publish ready listings automatically
            </label>
            <div>
              <Label htmlFor="autoPublishPerRun">
                At most this many per run (every 15 minutes)
              </Label>
              <Input
                id="autoPublishPerRun"
                name="autoPublishPerRun"
                type="number"
                min={1}
                max={200}
                required
                defaultValue={settings.autoPublishPerRun}
                className="w-24"
              />
            </div>
            <div className="max-w-xl">
              <Label htmlFor="shipFromSites">
                Item location: the warehouse with the most stock
              </Label>
              <Textarea
                id="shipFromSites"
                name="shipFromSites"
                rows={3}
                className="font-mono text-xs"
                placeholder={'0 = 53186, Waukesha, WI\n1 = 89115, Las Vegas, NV'}
                defaultValue={formatSites(settings.shipFromSites)}
              />
              <p className="mt-1 text-xs text-gray-500">
                One per line: inventory site number (0 for quantitysite0) = ZIP code, city, state.
                Each listing&apos;s item location is set to the warehouse with the most available
                stock (quantity minus allocated) for its products; sites with the same ZIP code
                count as one warehouse.{' '}
                {inventoryReady
                  ? 'The inventory database is set up, so starting quantities are its free stock.'
                  : 'The inventory database is not set up yet (MANGO_DB_HOST in .env), so the fallback below and Salsify Available Inventory are used.'}
              </p>
            </div>
            <div className="grid max-w-xl grid-cols-2 gap-4">
              <div>
                <Label htmlFor="postalCode" optional>
                  Fallback ZIP code
                </Label>
                <Input id="postalCode" name="postalCode" defaultValue={settings.postalCode} />
              </div>
              <div>
                <Label htmlFor="location" optional>
                  Fallback city, state
                </Label>
                <Input id="location" name="location" defaultValue={settings.location} />
              </div>
              <p className="col-span-2 -mt-2 text-xs text-gray-500">
                Only used when no warehouse above has stock for a listing (the listing then shows a
                warning). Left empty, the first warehouse above is used.
              </p>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>eBay business policies</CardTitle>
            <CardDescription>
              Shipping is chosen by each product&apos;s ship method in Salsify (eBay: Ship Method,
              then eBay Ship Method, Shipping: Method Override, Ship Method).
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-5">
            <PolicyField
              name="returnPolicyId"
              label="Return policy"
              kind="return"
              value={settings.returnPolicyId}
              policies={policies}
            />
            <PolicyField
              name="paymentPolicyId"
              label="Payment policy"
              kind="payment"
              value={settings.paymentPolicyId}
              policies={policies}
            />
            <PolicyField
              name="defaultShippingPolicyId"
              label="Default shipping policy"
              kind="fulfillment"
              value={settings.defaultShippingPolicyId}
              policies={policies}
              hint="Used for ship methods without their own policy below."
            />
            {shipMethods.map((m) => (
              <PolicyField
                key={m}
                name={`ship:${m}`}
                label={`Ship method "${m}"${shipCount.get(m) ? ` (${shipCount.get(m)} products)` : ''}`}
                kind="fulfillment"
                value={settings.shippingPolicyByShipMethod[m] ?? ''}
                policies={policies}
              />
            ))}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>eBay categories by JSP Category</CardTitle>
            <CardDescription>
              Used when a product has no eBay Category Number in Salsify. The most specific match
              wins, so &quot;Automotive Tools|Tire Shop&quot; also covers its subcategories. Blue
              suggestions are the categories your live eBay listings in that JSP Category already
              use.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {rows.length ? (
              <div className="divide-y divide-gray-100">
                {rows.map((r) => (
                  <div
                    key={r.path}
                    className="grid gap-2 py-3 md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] md:gap-6"
                  >
                    <div className="text-sm">
                      <div className="font-medium text-gray-900">{r.path}</div>
                      <div className="text-xs text-gray-500">
                        {r.count
                          ? `${r.count} product${r.count > 1 ? 's' : ''} on the list need this`
                          : 'Mapped'}
                      </div>
                    </div>
                    <CategoryPicker
                      name={`cat:${r.path}`}
                      defaultValue={r.current}
                      defaultPath={r.current ? names.get(r.current)?.path : undefined}
                      hints={r.hints}
                      suggestFor={r.suggestFor}
                    />
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-sm text-gray-500">
                No products on the list need a JSP Category mapping yet.
              </p>
            )}
            <div className="mt-4 border-t border-gray-200 pt-4">
              <Label htmlFor="moreCategories" optional>
                Add other JSP Categories
              </Label>
              <Textarea
                id="moreCategories"
                name="moreCategories"
                rows={3}
                className="font-mono text-xs"
                placeholder="Automotive Tools|Tire Shop = 179466"
              />
              <p className="mt-1 text-xs text-gray-500">
                One per line: JSP Category = eBay category number.
              </p>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Titles and description</CardTitle>
            <CardDescription>
              Titles use the eBay Item Title from Salsify, or else Brand, Item Name and Part Number.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-5">
            <div>
              <Label htmlFor="brandNames">Brand names in titles</Label>
              <Textarea
                id="brandNames"
                name="brandNames"
                rows={3}
                className="font-mono text-xs"
                defaultValue={formatPairs(settings.brandNames)}
              />
              <p className="mt-1 text-xs text-gray-500">
                One per line: Salsify brand = as written on eBay.
              </p>
            </div>
            <div>
              <Label htmlFor="brandLogos">Brand logos</Label>
              <Textarea
                id="brandLogos"
                name="brandLogos"
                rows={5}
                className="font-mono text-xs"
                defaultValue={formatPairs(settings.brandLogos)}
              />
              <p className="mt-1 text-xs text-gray-500">
                One per line: Salsify brand = logo image address, shown at the top of the
                description ({'{{brandLogo}}'}).
              </p>
            </div>
            <div>
              <Label htmlFor="descriptionTemplate">Description template (HTML)</Label>
              <Textarea
                id="descriptionTemplate"
                name="descriptionTemplate"
                rows={18}
                className="font-mono text-xs"
                defaultValue={settings.descriptionTemplate}
              />
              <p className="mt-1 text-xs text-gray-500">
                {'{{Property Name}}'} inserts a Salsify value (escaped); {'{{{Property}}}'} inserts
                HTML as is; {'{{#if Property}}…{{else}}…{{/if}}'} and{' '}
                {'{{#each Feature Bullets}}<li>{{this}}</li>{{/each}}'}; add limit=3 after the name
                to stop after 3. Also worked out per listing: title, brand, brandLogo, price,
                ebayId, image1 to image3, sizingChart, prop65, features (each with this.label and
                this.text, split at &quot; - &quot;), videos and relatedProducts (each with
                this.title and this.url, live listings only).
              </p>
              <label className="mt-2 flex items-center gap-2 text-sm text-gray-700">
                <input
                  type="checkbox"
                  name="resetTemplate"
                  className="h-4 w-4 rounded border-gray-300"
                />
                Reset to the store template
              </label>
            </div>
          </CardContent>
        </Card>

        <SubmitButton pending="Saving…">Save settings</SubmitButton>
      </form>
    </Page>
  );
}
