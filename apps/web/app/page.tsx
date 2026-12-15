import { count, desc, eq } from 'drizzle-orm';
import { ebayConnection, ebayListing, reconciliationRun, salsifyProduct } from '@emp/db';
import type { ReconciliationResult } from '@emp/core';
import { db } from '@/lib/server';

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

export default async function Dashboard() {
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

  return (
    <>
      <div className="grid">
        <section className="card">
          <h2>eBay connection</h2>
          {connection ? (
            <>
              <div className="ok">
                Connected{connection.ebayUsername ? ` as ${connection.ebayUsername}` : ''}
              </div>
              <div className={refreshDaysLeft !== null && refreshDaysLeft < 30 ? 'warn' : 'muted'}>
                Re-authorization due in {refreshDaysLeft} days
              </div>
              <p>
                <a className="button" href="/api/ebay/connect">
                  Reconnect
                </a>
              </p>
            </>
          ) : (
            <>
              <div className="muted">Not connected</div>
              <p>
                <a className="button" href="/api/ebay/connect">
                  Connect eBay
                </a>
              </p>
            </>
          )}
        </section>
        <section className="card">
          <h2>Salsify products synced</h2>
          <div className="stat">{salsifyCount.toLocaleString()}</div>
        </section>
        <section className="card">
          <h2>Live eBay listings</h2>
          <div className="stat">{listingCount.toLocaleString()}</div>
        </section>
      </div>

      <section className="card">
        <h2>Salsify ↔ eBay reconciliation</h2>
        {!lastRun ? (
          <p className="muted">
            No run yet. The worker reconciles nightly at 3:30 AM, or run the discovery report now
            (see docs/DEPLOY.md §8).
          </p>
        ) : (
          <>
            <p className="muted">
              Run #{lastRun.id} · {lastRun.status} · {lastRun.startedAt.toLocaleString()}
              {lastRun.error ? <span className="err"> · {lastRun.error}</span> : null}
            </p>
            {summary && (
              <table>
                <thead>
                  <tr>
                    <th>Issue</th>
                    <th className="num">Count</th>
                  </tr>
                </thead>
                <tbody>
                  {Object.entries(summary.issuesByType).map(([type, n]) => (
                    <tr key={type}>
                      <td>{ISSUE_LABELS[type] ?? type}</td>
                      <td className={`num ${n > 0 ? 'warn' : ''}`}>{n.toLocaleString()}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </>
        )}
      </section>
    </>
  );
}
