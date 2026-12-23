import type { Metadata } from 'next';
import Link from 'next/link';
import { Download, Mail } from 'lucide-react';
import { getPayoutReportSettings, payoutLog } from '@emp/payouts';
import { SubmitButton } from '@/components/form';
import { EmptyRow, Page, Table, Td, Th, Tr } from '@/components/page';
import { Badge } from '@/components/ui/badge';
import { can, requireUser } from '@/lib/auth';
import { db, mailer } from '@/lib/server';
import { emailPayout, refreshLog } from './actions';

export const metadata: Metadata = { title: 'Payouts' };
export const dynamic = 'force-dynamic';

const money = (amount: string, currency: string) =>
  Number(amount).toLocaleString('en-US', { style: 'currency', currency });
const date = (d: Date) =>
  d.toLocaleDateString('en-US', { timeZone: 'America/Los_Angeles', dateStyle: 'medium' });
const dateTime = (d: Date) =>
  d.toLocaleString('en-US', {
    timeZone: 'America/New_York',
    dateStyle: 'medium',
    timeStyle: 'short',
  });

export default async function PayoutsPage({
  searchParams,
}: {
  searchParams: Promise<{ ok?: string; error?: string }>;
}) {
  const user = await requireUser('payouts.view');
  const notice = await searchParams;
  const [log, settings] = await Promise.all([payoutLog(db()), getPayoutReportSettings(db())]);
  const maySend = can(user, 'payouts.send');
  const mailReady = !!mailer();
  const total = log.reduce((n, r) => n + Number(r.amount), 0);

  return (
    <Page
      title="Payouts"
      description={
        <>
          Every completed eBay payout from the last {settings.retentionWeeks} weeks, as the same CSV
          as eBay&apos;s Seller Hub payout export.{' '}
          {can(user, 'payouts.settings') ? (
            <Link href="/settings" className="text-blue-600 hover:underline">
              Change how long they&apos;re kept
            </Link>
          ) : null}
        </>
      }
      notice={notice}
      actions={
        maySend ? (
          <>
            <form action={refreshLog}>
              <SubmitButton variant="outline" pending="Checking eBay…">
                Check for new payouts
              </SubmitButton>
            </form>
            {mailReady ? (
              <form action={emailPayout}>
                <SubmitButton pending="Sending…">
                  <Mail className="h-4 w-4" /> Email latest payout
                </SubmitButton>
              </form>
            ) : null}
          </>
        ) : null
      }
    >
      <Table>
        <thead>
          <tr>
            <Th>Payout date</Th>
            <Th>Payout ID</Th>
            <Th className="text-right">Amount</Th>
            <Th className="text-right">Transactions</Th>
            <Th>Emailed</Th>
            <Th className="text-right">CSV</Th>
          </tr>
        </thead>
        <tbody>
          {log.length ? (
            log.map((r) => (
              <Tr key={r.payoutId}>
                <Td className="whitespace-nowrap">{date(r.payoutDate)}</Td>
                <Td className="font-mono text-xs">{r.payoutId}</Td>
                <Td className="text-right tabular-nums">{money(r.amount, r.currency)}</Td>
                <Td className="text-right tabular-nums">{r.transactionCount}</Td>
                <Td>
                  {r.sentAt ? (
                    <span title={r.sentTo?.join(', ')}>
                      <Badge variant="success">Sent</Badge>{' '}
                      <span className="text-xs text-gray-500">{dateTime(r.sentAt)}</span>
                    </span>
                  ) : (
                    <Badge variant="secondary">Not sent</Badge>
                  )}
                </Td>
                <Td className="text-right whitespace-nowrap">
                  <div className="flex items-center justify-end gap-1">
                    {maySend && mailReady ? (
                      <form action={emailPayout}>
                        <input type="hidden" name="payoutId" value={r.payoutId} />
                        <button
                          type="submit"
                          title="Email to the report recipients"
                          className="rounded-md p-1.5 text-gray-400 hover:bg-gray-100 hover:text-gray-700"
                        >
                          <Mail className="h-4 w-4" />
                        </button>
                      </form>
                    ) : null}
                    <a
                      href={`/api/payouts/${encodeURIComponent(r.payoutId)}/csv`}
                      download={r.fileName}
                      title={`Download ${r.fileName}`}
                      className="inline-flex items-center gap-1.5 rounded-md px-2 py-1.5 text-sm font-medium text-blue-600 hover:bg-blue-50"
                    >
                      <Download className="h-4 w-4" /> Download
                    </a>
                  </div>
                </Td>
              </Tr>
            ))
          ) : (
            <EmptyRow cols={6}>
              No payouts in the log yet. The worker adds completed payouts every morning
              {maySend ? ', or use “Check for new payouts”.' : '.'}
            </EmptyRow>
          )}
        </tbody>
        {log.length > 1 ? (
          <tfoot>
            <tr className="border-t border-gray-200 bg-gray-50">
              <Td className="font-medium">{log.length} payouts</Td>
              <Td />
              <Td className="text-right font-medium tabular-nums">
                {money(String(total), log[0]!.currency)}
              </Td>
              <Td className="text-right tabular-nums">
                {log.reduce((n, r) => n + r.transactionCount, 0)}
              </Td>
              <Td />
              <Td />
            </tr>
          </tfoot>
        ) : null}
      </Table>
    </Page>
  );
}
