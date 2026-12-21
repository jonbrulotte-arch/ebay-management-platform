import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';
import { getOfferSettings } from '@emp/offers';
import { Page } from '@/components/page';
import { Label, SubmitButton } from '@/components/form';
import { buttonVariants } from '@/components/ui/button-variants';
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
import { db } from '@/lib/server';
import { saveSettings } from '../actions';
import { hourLabel } from '../parse';

export const dynamic = 'force-dynamic';

export default async function OfferSettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ ok?: string; error?: string }>;
}) {
  await requireUser('offers.settings');
  const { ok, error } = await searchParams;
  const s = await getOfferSettings(db());

  return (
    <Page
      title="Send Offers settings"
      description="The preset offer, and when the platform sends it on its own."
      notice={{ ok, error }}
      actions={
        <Link href="/offers" className={buttonVariants({ variant: 'outline' })}>
          <ArrowLeft className="h-4 w-4" />
          Back to Send Offers
        </Link>
      }
    >
      <form action={saveSettings} className="space-y-6">
        <Card>
          <CardHeader>
            <CardTitle>Preset offer</CardTitle>
            <CardDescription>
              Filled in on the Send Offers page and used by the schedule. eBay sends the offer to
              every interested buyer of the listing; it can&apos;t include HTML, and buyers
              can&apos;t counter it.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="max-w-xs">
              <Label htmlFor="discountPercent">Discount %</Label>
              <Input
                id="discountPercent"
                name="discountPercent"
                type="number"
                min={5}
                max={90}
                step={0.5}
                defaultValue={s.discountPercent}
                required
              />
              <p className="mt-1 text-xs text-gray-500">
                Between 5% (eBay&apos;s minimum) and 90%.
              </p>
            </div>
            <div>
              <Label htmlFor="message">Message to buyers</Label>
              <Textarea
                id="message"
                name="message"
                rows={4}
                maxLength={2000}
                defaultValue={s.message}
                required
              />
              <p className="mt-1 text-xs text-gray-500">Plain text, up to 2,000 characters.</p>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Schedule</CardTitle>
            <CardDescription>
              Once a day at the set hour, the platform asks eBay for eligible listings and sends the
              preset offer to those not held back by the rules below.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <label className="flex items-center gap-2 text-sm text-gray-700">
              <input
                type="checkbox"
                name="autoSend"
                defaultChecked={s.autoSend}
                className="h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
              />
              Send offers automatically every day
            </label>
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <Label htmlFor="autoHour">Time (Eastern)</Label>
                <Select name="autoHour" defaultValue={String(s.autoHour)}>
                  <SelectTrigger id="autoHour">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {Array.from({ length: 24 }, (_, h) => (
                      <SelectItem key={h} value={String(h)}>
                        {hourLabel(h)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label htmlFor="maxPerRun">Most listings per day</Label>
                <Input
                  id="maxPerRun"
                  name="maxPerRun"
                  type="number"
                  min={1}
                  max={500}
                  defaultValue={s.maxPerRun}
                  required
                />
              </div>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Rules</CardTitle>
            <CardDescription>
              Apply to offers sent by hand and by the schedule. Held-back listings still show on the
              page, greyed out, with the reason.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <Label htmlFor="cooldownDays">Days between offers on a listing</Label>
                <Input
                  id="cooldownDays"
                  name="cooldownDays"
                  type="number"
                  min={0}
                  max={90}
                  defaultValue={s.cooldownDays}
                  required
                />
                <p className="mt-1 text-xs text-gray-500">
                  0 lets a listing be offered again any time.
                </p>
              </div>
              <div>
                <Label htmlFor="minPrice" optional>
                  Minimum price ($)
                </Label>
                <Input
                  id="minPrice"
                  name="minPrice"
                  type="number"
                  min={0}
                  step={0.01}
                  defaultValue={s.minPrice || ''}
                  placeholder="0"
                />
                <p className="mt-1 text-xs text-gray-500">
                  Listings priced below this get no offers.
                </p>
              </div>
            </div>
            <div>
              <Label htmlFor="excludedListingIds" optional>
                Never send offers for these eBay item numbers
              </Label>
              <Textarea
                id="excludedListingIds"
                name="excludedListingIds"
                rows={4}
                defaultValue={s.excludedListingIds.join('\n')}
                placeholder="One item number per line"
              />
            </div>
          </CardContent>
        </Card>

        <SubmitButton pending="Saving…">Save settings</SubmitButton>
      </form>
    </Page>
  );
}
