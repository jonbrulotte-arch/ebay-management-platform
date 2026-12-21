import Link from 'next/link';
import { ArrowLeft, Mail } from 'lucide-react';
import { getAlertSettings } from '@emp/ops';
import { Page } from '@/components/page';
import { Label, SubmitButton } from '@/components/form';
import { buttonVariants } from '@/components/ui/button-variants';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { requireUser } from '@/lib/auth';
import { db, mailer } from '@/lib/server';
import { hourLabel } from '../../offers/parse';
import { saveAlertSettingsAction, sendTestAlertEmail } from '../actions';

export const dynamic = 'force-dynamic';

export default async function AlertSettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ ok?: string; error?: string }>;
}) {
  await requireUser('alerts.manage');
  const { ok, error } = await searchParams;
  const s = await getAlertSettings(db());
  const mailReady = !!mailer();

  return (
    <Page
      title="Alert emails"
      description="Who is told about alerts, and when."
      notice={{ ok, error }}
      actions={
        <Link href="/alerts" className={buttonVariants({ variant: 'outline' })}>
          <ArrowLeft className="h-4 w-4" />
          Back to Alerts
        </Link>
      }
    >
      <Card>
        <CardHeader>
          <CardTitle>Email</CardTitle>
          <CardDescription>
            Critical alerts (for example eBay disconnected, a job failing three times in a row,
            account standing at risk) can be emailed as soon as they are raised. Everything else
            goes in one digest a day, only when there is something new.
            {mailReady ? null : ' Email is not configured on the server yet, so nothing is sent.'}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form action={saveAlertSettingsAction} className="space-y-4">
            <div>
              <Label htmlFor="recipients" optional>
                Recipients
              </Label>
              <Textarea
                id="recipients"
                name="recipients"
                rows={3}
                defaultValue={s.recipients.join('\n')}
                placeholder="One email address per line"
              />
            </div>
            <label className="flex items-center gap-2 text-sm text-gray-700">
              <input
                type="checkbox"
                name="emailCritical"
                defaultChecked={s.emailCritical}
                className="h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
              />
              Email critical alerts right away
            </label>
            <div className="max-w-xs">
              <Label htmlFor="digestHour">Daily digest (Eastern)</Label>
              <Select
                name="digestHour"
                defaultValue={s.digestHour === null ? 'none' : String(s.digestHour)}
              >
                <SelectTrigger id="digestHour">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">No digest</SelectItem>
                  {Array.from({ length: 24 }, (_, h) => (
                    <SelectItem key={h} value={String(h)}>
                      {hourLabel(h)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="flex gap-2">
              <SubmitButton pending="Saving…">Save</SubmitButton>
            </div>
          </form>
          <form action={sendTestAlertEmail} className="mt-4">
            <SubmitButton pending="Sending…" variant="outline">
              <Mail className="h-4 w-4" />
              Send a test email
            </SubmitButton>
          </form>
        </CardContent>
      </Card>
    </Page>
  );
}
