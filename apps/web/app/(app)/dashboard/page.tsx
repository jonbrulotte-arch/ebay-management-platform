import type { Metadata } from 'next';
import { count, desc, eq } from 'drizzle-orm';
import { ebayConnection, ebayListing, reconciliationRun, salsifyProduct } from '@emp/db';
import type { ReconciliationResult } from '@emp/core';
import { Alert } from '@/components/form';
import { EmptyRow, Page, Table, Td, Th, Tr } from '@/components/page';
import { Badge } from '@/components/ui/badge';
import { buttonVariants } from '@/components/ui/button-variants';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { can, requireUser } from '@/lib/auth';
import { db } from '@/lib/server';

export const metadata: Metadata = { title: 'Dashboard' };
export const dynamic = 'force-dynamic';

const ISSUE_LABELS: Record<string, string> = {
  SALSIFY_ACTIVE_NOT_LIVE: 'Salsify says Active, not live on eBay',
  LIVE_NOT_ACTIVE_IN_SALSIFY: 'Live on eBay, Salsify not Active',
  LIVE_UNMATCHED: 'Live listing with no Salsify product',
  MISSING_EBAY_ID: 'Live by SKU, Salsify missing eBay ID',
  EBAY_ID_MISMATCH: 'Salsify eBay ID differs from live listing',
  DUPLICATE_EBAY_ID: 'Shared eBay ID (usually a variation family)',
  DISCONTINUED_BUT_LIVE: 'Discontinued but still live',
  TITLE_DRIFT: 'eBay title differs from Salsify',
};

export default async function Dashboard({
  searchParams,
}: {
  searchParams: Promise<{ denied?: string }>;
}) {
  const user = await requireUser('dashboard.view');
  const { denied } = await searchParams;
  const d = db();
  const [connection] = await d.select().from(ebayConnection).where(eq(ebayConnection.id, 1));
  const [{ n: salsifyCount } = { n: 0 }] = await d.select({ n: count() }).from(salsifyProduct);
  const [{ n: listingCount } = { n: 0 }] = await d
    .select({ n: count() })
    .from(ebayListing)
    .where(eq(ebayListing.active, true));
  const [lastRun] = await d
    .select()
    .from(reconciliationRun)
    .orderBy(desc(reconciliationRun.id))
    .limit(1);
  const summary = lastRun?.summary as ReconciliationResult['summary'] | undefined;

  const refreshDaysLeft = connection
    ? Math.floor((connection.refreshTokenExpiresAt.getTime() - Date.now()) / 86_400_000)
    : null;
  const mayConnect = can(user, 'ebay.connect');

  return (
    <Page title="Dashboard" description="Salsify and eBay at a glance.">
      {denied ? <Alert kind="warning">Your role does not have access to that page.</Alert> : null}
      <div className="grid gap-4 md:grid-cols-3">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-gray-500">eBay connection</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            {connection ? (
              <>
                <div className="flex items-center gap-2">
                  <Badge variant="success">Connected</Badge>
                  <span className="text-sm font-medium">{connection.ebayUsername}</span>
                </div>
                <p
                  className={
                    refreshDaysLeft !== null && refreshDaysLeft < 30
                      ? 'text-sm text-amber-700'
                      : 'text-sm text-gray-500'
                  }
                >
                  Re-authorization due in {refreshDaysLeft} days
                </p>
              </>
            ) : (
              <Badge variant="secondary">Not connected</Badge>
            )}
            {mayConnect ? (
              <a
                href="/api/ebay/connect"
                className={buttonVariants({
                  size: 'sm',
                  variant: connection ? 'outline' : 'default',
                })}
              >
                {connection ? 'Reconnect' : 'Connect eBay'}
              </a>
            ) : null}
          </CardContent>
        </Card>
        <StatCard label="Salsify products synced" value={salsifyCount} />
        <StatCard label="Live eBay listings" value={listingCount} />
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Salsify ↔ eBay reconciliation</CardTitle>
          <p className="text-sm text-gray-500">
            {lastRun ? (
              <>
                Run #{lastRun.id} · {lastRun.status} ·{' '}
                {lastRun.startedAt.toLocaleString('en-US', { timeZone: 'America/New_York' })}
                {lastRun.error ? <span className="text-red-700"> · {lastRun.error}</span> : null}
              </>
            ) : (
              'No run yet. The worker reconciles nightly at 3:30 AM, or run the discovery report now (see docs/DEPLOY.md §8).'
            )}
          </p>
        </CardHeader>
        {summary ? (
          <CardContent>
            <Table>
              <thead>
                <tr>
                  <Th>Issue</Th>
                  <Th className="text-right">Count</Th>
                </tr>
              </thead>
              <tbody>
                {Object.entries(summary.issuesByType).length ? (
                  Object.entries(summary.issuesByType).map(([type, n]) => (
                    <Tr key={type}>
                      <Td>{ISSUE_LABELS[type] ?? type}</Td>
                      <Td
                        className={`text-right tabular-nums ${n > 0 ? 'font-medium text-amber-700' : ''}`}
                      >
                        {n.toLocaleString()}
                      </Td>
                    </Tr>
                  ))
                ) : (
                  <EmptyRow cols={2}>No issues found.</EmptyRow>
                )}
              </tbody>
            </Table>
          </CardContent>
        ) : null}
      </Card>
    </Page>
  );
}

function StatCard({ label, value }: { label: string; value: number }) {
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm font-medium text-gray-500">{label}</CardTitle>
      </CardHeader>
      <CardContent>
        <p className="text-3xl font-bold text-gray-900 tabular-nums">{value.toLocaleString()}</p>
      </CardContent>
    </Card>
  );
}
