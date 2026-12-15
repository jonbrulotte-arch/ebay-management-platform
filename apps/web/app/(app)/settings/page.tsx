import type { Metadata } from 'next';
import { getPayoutReportSettings, MAX_RETENTION_WEEKS, MIN_RETENTION_WEEKS } from '@emp/payouts';
import { Label, SubmitButton } from '@/components/form';
import { Page } from '@/components/page';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { requireUser } from '@/lib/auth';
import { db, mailer } from '@/lib/server';
import { saveSettings, sendTestEmail } from './actions';

export const metadata: Metadata = { title: 'Settings' };
export const dynamic = 'force-dynamic';

export default async function SettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ ok?: string; error?: string }>;
}) {
  await requireUser('payouts.settings');
  const notice = await searchParams;
  const settings = await getPayoutReportSettings(db());
  const m = mailer();

  return (
    <Page title="Settings" description="Payout report email and payout log." notice={notice}>
      <Card>
        <CardHeader>
          <CardTitle>eBay payout report</CardTitle>
          <CardDescription>
            Every Tuesday at 9:00 AM Eastern, each completed eBay payout that has not been sent yet
            is emailed as a CSV in the same layout as eBay&apos;s Seller Hub payout export.
            {m
              ? ` Sent from ${m.sender}.`
              : ' Email is not configured yet (see docs/DEPLOY.md §9).'}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form action={saveSettings} className="max-w-xl space-y-5">
            <div>
              <Label htmlFor="recipients">Recipients</Label>
              <Textarea
                id="recipients"
                name="recipients"
                rows={4}
                defaultValue={settings.recipients.join('\n')}
                placeholder="accounting@example.com"
              />
              <p className="mt-1 text-xs text-gray-500">One per line, or separated by commas.</p>
            </div>
            <label className="flex items-center gap-2 text-sm text-gray-700">
              <input
                type="checkbox"
                name="enabled"
                defaultChecked={settings.enabled}
                className="h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
              />
              Send the weekly report
            </label>
            <div>
              <Label htmlFor="retentionWeeks">Keep payouts in the payout log for</Label>
              <div className="flex items-center gap-2">
                <Input
                  id="retentionWeeks"
                  name="retentionWeeks"
                  type="number"
                  min={MIN_RETENTION_WEEKS}
                  max={MAX_RETENTION_WEEKS}
                  required
                  defaultValue={settings.retentionWeeks}
                  className="w-24"
                />
                <span className="text-sm text-gray-700">weeks</span>
              </div>
              <p className="mt-1 text-xs text-gray-500">
                Older CSVs are deleted from the log each morning. Lengthening this fetches older
                payouts from eBay on the next check.
              </p>
            </div>
            <SubmitButton pending="Saving…">Save</SubmitButton>
          </form>
          <form action={sendTestEmail} className="mt-6 border-t border-gray-200 pt-6">
            <SubmitButton variant="outline" pending="Sending…">
              Send a test email
            </SubmitButton>
          </form>
        </CardContent>
      </Card>
    </Page>
  );
}
