import Link from 'next/link';
import { RefreshCw } from 'lucide-react';
import {
  getRefreshSettings,
  MAX_NO_SALE_DAYS,
  REFRESH_PATH,
  refreshCandidates,
  refreshCounts,
  refreshHistory,
} from '@emp/updates';
import { Label, SubmitButton } from '@/components/form';
import { EmptyRow, Page, Table, Td, Th, Tr } from '@/components/page';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { can, requireUser } from '@/lib/auth';
import { db } from '@/lib/server';
import { cn, formatDate, formatDateTime } from '@/lib/utils';
import { ListingsTabs } from '../tabs';
import { runNow, saveSettings } from './actions';

export const dynamic = 'force-dynamic';

const VIEWS = {
  due: 'Due',
  skipped: 'Skipped',
  done: 'Refreshed',
  problems: 'Problems',
  settings: 'Settings',
} as const;
type View = keyof typeof VIEWS;

const DAY = 86_400_000;

export default async function RefreshPage({
  searchParams,
}: {
  searchParams: Promise<{ view?: string; ok?: string; error?: string }>;
}) {
  const user = await requireUser('listings.view');
  const { view: raw, ok, error } = await searchParams;
  const view: View = raw && raw in VIEWS ? (raw as View) : 'due';
  const canManage = can(user, 'listings.refresh');
  const [settings, counts] = await Promise.all([getRefreshSettings(db()), refreshCounts(db())]);
  const tabCount: Partial<Record<View, number>> = {
    due: counts.due,
    skipped: counts.skipped,
    done: counts.all,
    problems: counts.problems,
  };
  const limitText =
    settings.dailyLimit === null ? 'no daily limit' : `up to ${settings.dailyLimit} a day`;

  return (
    <Page
      title="Listings"
      description={`Listing Refresh ends and relists listings that have been live ${settings.noSaleDays}+ days with no sale in that time, so they come back as new listings, and writes the new eBay ID to Salsify. Runs nightly at 4:00 AM.`}
      notice={{ ok, error }}
      actions={
        canManage ? (
          <form action={runNow}>
            <SubmitButton variant="outline" pending="Asking…">
              <RefreshCw className="h-4 w-4" />
              Run now
            </SubmitButton>
          </form>
        ) : null
      }
    >
      <ListingsTabs active={REFRESH_PATH} />

      <div
        className={cn(
          'rounded-lg border px-4 py-3 text-sm',
          settings.enabled
            ? 'border-green-200 bg-green-50 text-green-900'
            : 'border-gray-200 bg-white text-gray-700',
        )}
      >
        {settings.enabled ? (
          <>
            <strong>On</strong>: each night the due listings are ended and relisted, oldest first,{' '}
            {limitText}
            {settings.dailyLimit !== null ? ` (${counts.usedToday} in the last 24 hours)` : ''}.
          </>
        ) : (
          <>
            <strong>Off</strong>: the nightly run only finds the listings below; nothing is ended.{' '}
            {canManage ? (
              <>
                <Link
                  href={`${REFRESH_PATH}?view=settings`}
                  className="text-blue-600 hover:underline"
                >
                  Turn it on in Settings
                </Link>
                .
              </>
            ) : null}
          </>
        )}
        {counts.scannedAt ? (
          <span className="text-gray-500"> Last scan {formatDateTime(counts.scannedAt)}.</span>
        ) : (
          <span className="text-gray-500"> Not scanned yet.</span>
        )}
      </div>

      <nav className="flex flex-wrap gap-2 border-b border-gray-200 pb-3">
        {(Object.keys(VIEWS) as View[]).map((v) => (
          <Link
            key={v}
            href={v === 'due' ? REFRESH_PATH : `${REFRESH_PATH}?view=${v}`}
            className={cn(
              'flex items-center gap-2 rounded-md px-3 py-1.5 text-sm',
              view === v
                ? 'bg-gray-200 font-medium text-gray-900'
                : 'text-gray-600 hover:bg-gray-100',
            )}
          >
            {VIEWS[v]}
            {tabCount[v] !== undefined ? (
              <span
                className={cn(
                  'rounded-full px-2 text-xs font-medium',
                  v === 'problems' && tabCount[v]
                    ? 'bg-red-100 text-red-800'
                    : v === 'due' && tabCount[v]
                      ? 'bg-blue-100 text-blue-800'
                      : 'bg-gray-100 text-gray-500',
                )}
              >
                {tabCount[v]!.toLocaleString('en-US')}
              </span>
            ) : null}
          </Link>
        ))}
      </nav>

      {view === 'settings' ? (
        <SettingsCard settings={settings} canManage={canManage} />
      ) : view === 'due' || view === 'skipped' ? (
        <Candidates status={view} days={settings.noSaleDays} />
      ) : (
        <History problems={view === 'problems'} />
      )}
    </Page>
  );
}

async function Candidates({ status, days }: { status: 'due' | 'skipped'; days: number }) {
  const rows = (await refreshCandidates(db())).filter((r) => r.status === status);
  const now = Date.now();
  return (
    <>
      <p className="text-sm text-gray-700">
        {status === 'due'
          ? `Live ${days}+ days with no sale in the last ${days} days, oldest first: the next run ends and relists these, up to the daily limit.`
          : `No sale in ${days} days, but left alone, for the reason shown.`}
      </p>
      <Table>
        <thead>
          <tr>
            <Th>Listing</Th>
            <Th>SKU</Th>
            <Th>Live since</Th>
            <Th className="text-right">Days live</Th>
            <Th className="text-right">Quantity</Th>
            {status === 'skipped' ? <Th>Why</Th> : null}
          </tr>
        </thead>
        <tbody>
          {rows.length ? (
            rows.map((r) => (
              <Tr key={r.itemId}>
                <Td className="min-w-64">
                  <EbayLink itemId={r.itemId} title={r.title} />
                </Td>
                <Td className="whitespace-nowrap">{r.sku ?? '—'}</Td>
                <Td className="whitespace-nowrap text-gray-500">{formatDate(r.startedAt)}</Td>
                <Td className="text-right">
                  {r.startedAt ? Math.floor((now - r.startedAt.getTime()) / DAY) : '—'}
                </Td>
                <Td className="text-right">{r.quantity ?? '—'}</Td>
                {status === 'skipped' ? (
                  <Td className="max-w-md text-gray-700">{r.reason}</Td>
                ) : null}
              </Tr>
            ))
          ) : (
            <EmptyRow cols={status === 'skipped' ? 6 : 5}>
              {status === 'due' ? 'No listing is due.' : 'None skipped.'}
            </EmptyRow>
          )}
        </tbody>
      </Table>
    </>
  );
}

async function History({ problems }: { problems: boolean }) {
  const rows = (await refreshHistory(db(), { problems })).filter(
    (r) => problems || r.status !== 'not-ended' || r.error,
  );
  return (
    <>
      <p className="text-sm text-gray-700">
        {problems
          ? 'Listings eBay ended but would not relist (retried at the start of every run; eBay allows a relist for 90 days after a listing ends), and new eBay IDs that could not be written to Salsify (also retried every run).'
          : 'Every listing Listing Refresh ended, with its new eBay ID.'}
      </p>
      <Table>
        <thead>
          <tr>
            <Th>When</Th>
            <Th>Listing</Th>
            <Th>Old eBay ID</Th>
            <Th>New eBay ID</Th>
            <Th>eBay</Th>
            <Th>Salsify</Th>
          </tr>
        </thead>
        <tbody>
          {rows.length ? (
            rows.map((r) => (
              <Tr key={r.id}>
                <Td className="whitespace-nowrap text-gray-500">
                  {formatDateTime(r.relistedAt ?? r.endedAt ?? r.createdAt)}
                </Td>
                <Td className="min-w-56">
                  {r.title}
                  <div className="text-xs text-gray-500">{r.sku ?? ''}</div>
                </Td>
                <Td className="whitespace-nowrap text-gray-500">{r.oldItemId}</Td>
                <Td className="whitespace-nowrap">
                  {r.newItemId ? <EbayLink itemId={r.newItemId} title={r.newItemId} /> : '—'}
                </Td>
                <Td className="max-w-xs">
                  {r.status === 'relisted' ? (
                    <Badge variant="success">Relisted</Badge>
                  ) : r.status === 'not-relisted' ? (
                    <Badge variant="destructive">Ended, not relisted</Badge>
                  ) : (
                    <Badge variant="secondary">Not ended</Badge>
                  )}
                  {r.error ? <div className="mt-1 text-xs text-red-700">{r.error}</div> : null}
                </Td>
                <Td className="max-w-xs">
                  {r.status !== 'relisted' ? (
                    <span className="text-gray-400">—</span>
                  ) : r.salsifyWrittenAt ? (
                    <Badge variant="success">eBay ID saved</Badge>
                  ) : (
                    <>
                      <Badge variant="warning">Not saved</Badge>
                      {r.salsifyError ? (
                        <div className="mt-1 text-xs text-red-700">{r.salsifyError}</div>
                      ) : null}
                    </>
                  )}
                </Td>
              </Tr>
            ))
          ) : (
            <EmptyRow cols={6}>{problems ? 'No problems.' : 'Nothing refreshed yet.'}</EmptyRow>
          )}
        </tbody>
      </Table>
    </>
  );
}

function SettingsCard({
  settings,
  canManage,
}: {
  settings: Awaited<ReturnType<typeof getRefreshSettings>>;
  canManage: boolean;
}) {
  return (
    <Card>
      <CardContent className="space-y-5 p-6">
        <form action={saveSettings} className="space-y-5">
          <label className="flex items-start gap-3">
            <input
              type="checkbox"
              name="enabled"
              defaultChecked={settings.enabled}
              disabled={!canManage}
              className="mt-0.5 h-4 w-4 rounded border-gray-300 text-blue-600"
            />
            <span>
              <span className="block text-sm font-medium text-gray-900">
                Refresh automatically every night
              </span>
              <span className="block text-sm text-gray-500">
                Ends the due listings and relists them at once. A relisted listing gets a new eBay
                ID and starts over: its watchers, sold count and search history don&apos;t carry
                over.
              </span>
            </span>
          </label>
          <div className="grid gap-5 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="noSaleDays">Days without a sale</Label>
              <Input
                id="noSaleDays"
                name="noSaleDays"
                type="number"
                min={1}
                max={MAX_NO_SALE_DAYS}
                defaultValue={settings.noSaleDays}
                disabled={!canManage}
                className="w-32"
              />
              <p className="text-xs text-gray-500">
                Live at least this long, with no sale in this many days. At most {MAX_NO_SALE_DAYS}{' '}
                (eBay&apos;s order history).
              </p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="dailyLimit">Daily limit</Label>
              <div className="flex items-center gap-4">
                <Input
                  id="dailyLimit"
                  name="dailyLimit"
                  type="number"
                  min={1}
                  defaultValue={settings.dailyLimit ?? 100}
                  disabled={!canManage}
                  className="w-32"
                />
                <label className="flex items-center gap-2 text-sm text-gray-700">
                  <input
                    type="checkbox"
                    name="noLimit"
                    defaultChecked={settings.dailyLimit === null}
                    disabled={!canManage}
                    className="h-4 w-4 rounded border-gray-300 text-blue-600"
                  />
                  No limit
                </label>
              </div>
              <p className="text-xs text-gray-500">
                Most listings to end and relist in 24 hours; the rest wait for the next night.
              </p>
            </div>
          </div>
          <div className="rounded-md bg-gray-50 px-4 py-3 text-sm text-gray-700">
            Never refreshed: listings refreshed within the window, products Discontinued in Salsify,
            listings with no quantity, listings missing required item specifics or photos (eBay
            would refuse the relist), and listings with updates waiting to be sent.
          </div>
          {canManage ? (
            <SubmitButton pending="Saving…">Save settings</SubmitButton>
          ) : (
            <p className="text-sm text-gray-500">
              Only people allowed to manage Listing Refresh can change these.
            </p>
          )}
        </form>
      </CardContent>
    </Card>
  );
}

function EbayLink({ itemId, title }: { itemId: string; title: string }) {
  return (
    <>
      <a
        href={`https://www.ebay.com/itm/${itemId}`}
        target="_blank"
        rel="noreferrer"
        className="text-blue-600 hover:underline"
      >
        {title}
      </a>
      {title !== itemId ? <div className="text-xs text-gray-500">{itemId}</div> : null}
    </>
  );
}
