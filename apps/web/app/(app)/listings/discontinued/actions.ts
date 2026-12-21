'use server';

import { endDiscontinued } from '@emp/insights';
import { back, errorMessage, isNextSignal } from '@/lib/actions';
import { assertPermission } from '@/lib/auth';
import { db, tradingClient } from '@/lib/server';

const PATH = '/listings/discontinued';

/** End the ticked listings on eBay (only those still ready: discontinued, no free stock). */
export async function endListings(form: FormData) {
  let message: string;
  let kind: 'ok' | 'error' = 'ok';
  try {
    const user = await assertPermission('listings.end');
    const ids = form
      .getAll('id')
      .map(String)
      .filter((id) => /^\d{6,20}$/.test(id));
    if (!ids.length) throw new Error('Tick the listings to end first.');
    if (form.get('confirm') !== 'yes')
      throw new Error('Tick “End these listings on eBay” to confirm.');
    const r = await endDiscontinued({ db: db(), trading: tradingClient() }, ids, user.id);
    const parts = [`Ended ${r.ended} listing${r.ended === 1 ? '' : 's'} on eBay.`];
    if (r.failed.length) parts.push(`${r.failed.length} could not be ended; see the note on each.`);
    if (r.skipped) parts.push(`${r.skipped} skipped: no longer ready to end.`);
    message = parts.join(' ');
    if (!r.ended && r.failed.length) kind = 'error';
  } catch (err) {
    if (isNextSignal(err)) throw err;
    back(PATH, 'error', errorMessage(err));
  }
  back(PATH, kind, message);
}
