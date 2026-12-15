import { getPayoutReportSettings, recentPayoutReports } from '@emp/payouts';
import { db, mailer } from '@/lib/server';
import { saveSettings, sendLatestPayout, sendTestEmail } from './actions';

export const dynamic = 'force-dynamic';

export default async function SettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ ok?: string; error?: string }>;
}) {
  const { ok, error } = await searchParams;
  const settings = await getPayoutReportSettings(db());
  const sent = await recentPayoutReports(db());
  const m = mailer();

  return (
    <>
      {ok ? <div className="notice ok">{ok}</div> : null}
      {error ? <div className="notice err">{error}</div> : null}

      <section className="card">
        <h2>eBay payout report</h2>
        <p className="muted">
          Every Tuesday at 9:00 AM Eastern, each completed eBay payout that has not been sent yet is
          emailed as a CSV in the same layout as eBay&apos;s Seller Hub payout export.
          {m ? ` Sent from ${m.sender}.` : ' Email is not configured yet (see docs/DEPLOY.md).'}
        </p>
        <form action={saveSettings} className="stack">
          <label htmlFor="recipients">Recipients (one per line, or separated by commas)</label>
          <textarea
            id="recipients"
            name="recipients"
            rows={4}
            defaultValue={settings.recipients.join('\n')}
            placeholder="accounting@example.com"
          />
          <label className="row">
            <input type="checkbox" name="enabled" defaultChecked={settings.enabled} />
            Send the weekly report
          </label>
          <div className="row">
            <button className="button" type="submit">
              Save
            </button>
          </div>
        </form>
        <div className="row" style={{ marginTop: 14 }}>
          <form action={sendTestEmail}>
            <button className="button secondary" type="submit">
              Send a test email
            </button>
          </form>
          <form action={sendLatestPayout}>
            <button className="button secondary" type="submit">
              Send the latest payout report now
            </button>
          </form>
        </div>
      </section>

      <section className="card">
        <h2>Recently sent payout reports</h2>
        {sent.length ? (
          <table>
            <thead>
              <tr>
                <th>Payout date</th>
                <th>Payout ID</th>
                <th className="num">Amount</th>
                <th className="num">Rows</th>
                <th>Sent</th>
                <th>To</th>
              </tr>
            </thead>
            <tbody>
              {sent.map((s) => (
                <tr key={s.payoutId}>
                  <td>
                    {s.payoutDate.toLocaleDateString('en-US', { timeZone: 'America/Los_Angeles' })}
                  </td>
                  <td>{s.payoutId}</td>
                  <td className="num">
                    {Number(s.amount).toLocaleString('en-US', {
                      style: 'currency',
                      currency: s.currency,
                    })}
                  </td>
                  <td className="num">{s.rowCount}</td>
                  <td>
                    {s.sentAt.toLocaleString('en-US', { timeZone: 'America/New_York' })} (
                    {s.trigger})
                  </td>
                  <td>{s.recipients.join(', ')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="muted">None yet.</p>
        )}
      </section>
    </>
  );
}
