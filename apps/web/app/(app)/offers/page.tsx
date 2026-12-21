import Link from 'next/link';
import { inArray } from 'drizzle-orm';
import { RefreshCw, Settings2 } from 'lucide-react';
import { appUser } from '@emp/db';
import { eligibleListings, getOfferSettings, getOfferState, offerHistory } from '@emp/offers';
import { EmptyRow, Page, Table, Td, Th, Tr } from '@/components/page';
import { Label, SubmitButton } from '@/components/form';
import { Badge } from '@/components/ui/badge';
import { buttonVariants } from '@/components/ui/button-variants';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { can, requireUser } from '@/lib/auth';
import { db } from '@/lib/server';
import { cn, formatDateTime } from '@/lib/utils';
import { SelectAll, TickedCount } from '../onboarding/selection';
import { refreshFromEbay, sendTicked } from './actions';
import { hourLabel } from './parse';
import { OfferResults } from './results';
import { SendTicked } from './send-button';

export const dynamic = 'force-dynamic';

const FORM = 'offer-send';

const money = (n: number | string | null | undefined) =>
  n === null || n === undefined || n === ''
    ? '—'
    : `$${Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export default async function OffersPage({
  searchParams,
}: {
  searchParams: Promise<{ view?: string; ok?: string; error?: string }>;
}) {
  const user = await requireUser('offers.view');
  const { view = 'eligible', ok, error } = await searchParams;
  const canSend = can(user, 'offers.send');
  const [settings, state] = await Promise.all([getOfferSettings(db()), getOfferState(db())]);
  const [listings, history] = await Promise.all([
    eligibleListings(db(), settings),
    offerHistory(db()),
  ]);
  const userIds = [...new Set(history.map((h) => h.userId).filter((x): x is number => !!x))];
  const names = new Map(
    userIds.length
      ? (
          await db()
            .select({ id: appUser.id, name: appUser.name, email: appUser.email })
            .from(appUser)
            .where(inArray(appUser.id, userIds))
        ).map((u) => [u.id, u.name || u.email])
      : [],
  );
  const ready = listings.filter((l) => !l.blocked).length;
  const tabs = [
    { key: 'eligible', label: 'Eligible', count: listings.length },
    { key: 'history', label: 'History', count: history.length },
    { key: 'results', label: 'Results', count: null },
  ];

  return (
    <Page
      title="Send Offers"
      description={
        <>
          Listings where eBay says buyers are interested (watching or carted) and an offer can be
          sent. Last checked with eBay: {formatDateTime(state.lastRefreshAt)}. Preset offer:{' '}
          {settings.discountPercent}% off.{' '}
          {settings.autoSend
            ? `Sent automatically every day at ${hourLabel(settings.autoHour)} Eastern (up to ${settings.maxPerRun} listings).`
            : 'Automatic sending is off.'}
        </>
      }
      notice={{ ok, error }}
      actions={
        <>
          {can(user, 'offers.settings') ? (
            <Link href="/offers/settings" className={buttonVariants({ variant: 'outline' })}>
              <Settings2 className="h-4 w-4" />
              Settings
            </Link>
          ) : null}
          {canSend ? (
            <form action={refreshFromEbay}>
              <SubmitButton pending="Checking…">
                <RefreshCw className="h-4 w-4" />
                Check eBay now
              </SubmitButton>
            </form>
          ) : null}
        </>
      }
    >
      <nav className="flex flex-wrap gap-2 border-b border-gray-200 pb-3">
        {tabs.map((t) => (
          <Link
            key={t.key}
            href={`/offers?view=${t.key}`}
            className={cn(
              'rounded-md px-3 py-1.5 text-sm font-medium',
              t.key === view ? 'bg-blue-600 text-white' : 'text-gray-700 hover:bg-gray-100',
            )}
          >
            {t.label}{' '}
            {t.count !== null ? (
              <span className={t.key === view ? 'text-blue-100' : 'text-gray-400'}>{t.count}</span>
            ) : null}
          </Link>
        ))}
      </nav>

      {view === 'results' ? (
        <OfferResults />
      ) : view === 'history' ? (
        <Table>
          <thead>
            <tr>
              <Th>Sent</Th>
              <Th>Listing</Th>
              <Th>SKU</Th>
              <Th className="text-right">Price</Th>
              <Th className="text-right">Discount</Th>
              <Th className="text-right">Buyers</Th>
              <Th>Result</Th>
              <Th>By</Th>
            </tr>
          </thead>
          <tbody>
            {history.length ? (
              history.map((h) => (
                <Tr key={h.id}>
                  <Td className="whitespace-nowrap">{formatDateTime(h.sentAt)}</Td>
                  <Td>
                    <a
                      href={`https://www.ebay.com/itm/${h.listingId}`}
                      target="_blank"
                      rel="noreferrer"
                      className="text-blue-600 hover:underline"
                    >
                      {h.title ?? h.listingId}
                    </a>
                    <div className="text-xs text-gray-500">{h.listingId}</div>
                  </Td>
                  <Td>{h.sku ?? '—'}</Td>
                  <Td className="text-right">{money(h.price)}</Td>
                  <Td className="text-right">{Number(h.discountPercent)}%</Td>
                  <Td className="text-right">{h.buyers}</Td>
                  <Td>
                    {h.status === 'sent' ? (
                      <Badge variant="success">Sent</Badge>
                    ) : (
                      <>
                        <Badge variant="destructive">Not sent</Badge>
                        <div className="mt-1 max-w-md text-xs text-gray-500">{h.error}</div>
                      </>
                    )}
                  </Td>
                  <Td>{h.auto ? 'Schedule' : (names.get(h.userId ?? 0) ?? '—')}</Td>
                </Tr>
              ))
            ) : (
              <EmptyRow cols={8}>No offers sent yet.</EmptyRow>
            )}
          </tbody>
        </Table>
      ) : (
        <>
          {canSend ? (
            <form
              id={FORM}
              className="grid gap-4 rounded-lg border border-gray-200 bg-white p-4 md:grid-cols-[12rem_1fr_auto]"
            >
              <div>
                <Label htmlFor="discountPercent">Discount %</Label>
                <Input
                  id="discountPercent"
                  name="discountPercent"
                  type="number"
                  min={5}
                  max={90}
                  step={0.5}
                  defaultValue={settings.discountPercent}
                  required
                />
                <p className="mt-1 text-xs text-gray-500">eBay&apos;s minimum is 5%.</p>
              </div>
              <div>
                <Label htmlFor="message">Message to buyers</Label>
                <Textarea
                  id="message"
                  name="message"
                  rows={3}
                  maxLength={2000}
                  defaultValue={settings.message}
                  required
                />
              </div>
              <div className="flex flex-col items-start justify-end gap-2">
                <TickedCount form={FORM} idle="Tick the listings to send offers for" />
                <SendTicked form={FORM} action={sendTicked} />
              </div>
            </form>
          ) : null}

          <p className="text-sm text-gray-500">
            {ready} of {listings.length} can be sent an offer now. eBay sends it to every buyer
            interested in the listing; buyers can accept it but not counter.
          </p>

          <Table>
            <thead>
              <tr>
                {canSend ? (
                  <Th className="w-10">
                    <SelectAll form={FORM} />
                  </Th>
                ) : null}
                <Th>Listing</Th>
                <Th>SKU</Th>
                <Th className="text-right">Price</Th>
                <Th className="text-right">Offer at {settings.discountPercent}%</Th>
                <Th className="text-right">Available</Th>
                <Th>Last offer</Th>
                <Th>Note</Th>
              </tr>
            </thead>
            <tbody>
              {listings.length ? (
                listings.map((l) => (
                  <Tr key={l.listingId} className={l.blocked ? 'text-gray-400' : ''}>
                    {canSend ? (
                      <Td>
                        {l.blocked ? null : (
                          <input
                            type="checkbox"
                            name="id"
                            value={l.listingId}
                            form={FORM}
                            aria-label={`Select ${l.title ?? l.listingId}`}
                            className="h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                          />
                        )}
                      </Td>
                    ) : null}
                    <Td>
                      <a
                        href={`https://www.ebay.com/itm/${l.listingId}`}
                        target="_blank"
                        rel="noreferrer"
                        className="text-blue-600 hover:underline"
                      >
                        {l.title ?? l.listingId}
                      </a>
                      <div className="text-xs text-gray-500">{l.listingId}</div>
                    </Td>
                    <Td>{l.sku ?? '—'}</Td>
                    <Td className="text-right">{money(l.price)}</Td>
                    <Td className="text-right">
                      {l.price === null
                        ? '—'
                        : money(Math.round(l.price * (100 - settings.discountPercent)) / 100)}
                    </Td>
                    <Td className="text-right">{l.quantityAvailable ?? '—'}</Td>
                    <Td className="whitespace-nowrap">{formatDateTime(l.lastOfferAt)}</Td>
                    <Td className="text-xs">
                      {l.blocked ?? (l.title === null ? 'Not in the listing sync yet' : null)}
                    </Td>
                  </Tr>
                ))
              ) : (
                <EmptyRow cols={canSend ? 8 : 7}>
                  {state.lastRefreshAt
                    ? 'eBay has no listings with interested buyers right now.'
                    : 'Not checked with eBay yet. Use “Check eBay now”.'}
                </EmptyRow>
              )}
            </tbody>
          </Table>
        </>
      )}
    </Page>
  );
}
