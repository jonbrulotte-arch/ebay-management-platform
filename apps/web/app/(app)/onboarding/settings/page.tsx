import type { Metadata } from 'next';
import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';
import type { BusinessPolicy, PolicyKind } from '@emp/ebay';
import { getOnboardingSettings, onboardingVocabulary } from '@emp/onboarding';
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
import { saveSettings } from './actions';
import { formatPairs, NONE } from './parse';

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
  const unmapped = vocab.jspCategoriesWithoutEbayCategory.filter(
    (c) => !settings.categoryByJspCategory[c.value],
  );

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
            <div className="grid max-w-xl grid-cols-2 gap-4">
              <div>
                <Label htmlFor="postalCode">Item location ZIP code</Label>
                <Input id="postalCode" name="postalCode" defaultValue={settings.postalCode} />
              </div>
              <div>
                <Label htmlFor="location" optional>
                  City, state
                </Label>
                <Input id="location" name="location" defaultValue={settings.location} />
              </div>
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
              wins, so &quot;Automotive Tools|Tire Shop&quot; also covers its subcategories.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {unmapped.length ? (
              <>
                <p className="text-sm text-gray-700">Products on the list need these:</p>
                {unmapped.map((c) => (
                  <div key={c.value} className="flex items-center gap-3">
                    <Input
                      name={`cat:${c.value}`}
                      inputMode="numeric"
                      placeholder="Category"
                      className="w-32"
                    />
                    <span className="text-sm text-gray-700">
                      {c.value} <span className="text-gray-400">({c.count})</span>
                    </span>
                  </div>
                ))}
              </>
            ) : null}
            <div>
              <Label htmlFor="moreCategories">Mapped categories</Label>
              <Textarea
                id="moreCategories"
                name="moreCategories"
                rows={6}
                className="font-mono text-xs"
                placeholder="Automotive Tools|Tire Shop = 179466"
                defaultValue={formatPairs(settings.categoryByJspCategory)}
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
                {'{{#each Feature Bullets}}<li>{{this}}</li>{{/each}}'}. Also {'{{title}}'} and{' '}
                {'{{brand}}'}.
              </p>
              <label className="mt-2 flex items-center gap-2 text-sm text-gray-700">
                <input
                  type="checkbox"
                  name="resetTemplate"
                  className="h-4 w-4 rounded border-gray-300"
                />
                Reset to the default template
              </label>
            </div>
          </CardContent>
        </Card>

        <SubmitButton pending="Saving…">Save settings</SubmitButton>
      </form>
    </Page>
  );
}
