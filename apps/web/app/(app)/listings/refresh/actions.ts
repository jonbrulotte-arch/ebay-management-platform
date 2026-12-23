'use server';

import { requestJobRun } from '@emp/ops';
import {
  cancelRefreshRequests,
  getRefreshSettings,
  requestRefresh,
  resolveNotRelisted,
  MAX_NO_SALE_DAYS,
  REFRESH_PATH,
  saveRefreshSettings,
} from '@emp/updates';
import { back, errorMessage, isNextSignal } from '@/lib/actions';
import { assertPermission } from '@/lib/auth';
import { db } from '@/lib/server';

async function run(path: string, fn: () => Promise<string>): Promise<never> {
  let message: string;
  try {
    message = await fn();
  } catch (err) {
    if (isNextSignal(err)) throw err;
    back(path, 'error', errorMessage(err));
  }
  back(path, 'ok', message);
}

export async function saveSettings(form: FormData) {
  await run(`${REFRESH_PATH}?view=settings`, async () => {
    const user = await assertPermission('listings.refresh');
    const noLimit = form.get('noLimit') === 'on';
    const limit = Number(String(form.get('dailyLimit') ?? '').trim());
    const days = Number(String(form.get('noSaleDays') ?? '').trim());
    if (!noLimit && !(Number.isInteger(limit) && limit >= 1))
      throw new Error('Enter a daily limit of 1 or more, or tick No limit.');
    if (!(Number.isInteger(days) && days >= 1 && days <= MAX_NO_SALE_DAYS))
      throw new Error(`Days without a sale must be between 1 and ${MAX_NO_SALE_DAYS}.`);
    const before = await getRefreshSettings(db());
    const s = await saveRefreshSettings(
      db(),
      {
        enabled: form.get('enabled') === 'on',
        dailyLimit: noLimit ? null : limit,
        noSaleDays: days,
        includeMotors: form.get('includeMotors') === 'on',
      },
      user.id,
    );
    // A new window changes which listings are due: scan again rather than wait for tonight.
    if (s.noSaleDays !== before.noSaleDays) await requestJobRun(db(), 'listing-refresh', user.id);
    return s.enabled
      ? `Saved. Listing Refresh is on: tonight's run ends and relists ${s.dailyLimit === null ? 'every due listing' : `up to ${s.dailyLimit} listings`}.`
      : 'Saved. Listing Refresh is off: the nightly run only finds the listings that would be refreshed.';
  });
}

/** Run now: scan, retry failures and (when on) refresh, instead of waiting for tonight. */
export async function runNow() {
  await run(REFRESH_PATH, async () => {
    const user = await assertPermission('listings.refresh');
    const settings = await getRefreshSettings(db());
    const queued = await requestJobRun(db(), 'listing-refresh', user.id);
    if (!queued) return 'A run is already waiting to start.';
    return settings.enabled
      ? 'Running Listing Refresh now: due listings are ended and relisted, up to the daily limit. Refresh in a few minutes.'
      : 'Scanning now (Listing Refresh is off, so nothing is ended). Refresh in a minute.';
  });
}

/** Refresh the ticked listings now, whether or not Listing Refresh is switched on. */
export async function refreshSelected(form: FormData) {
  await run(REFRESH_PATH, async () => {
    const user = await assertPermission('listings.refresh');
    const ids = form.getAll('item').map(String).filter(Boolean);
    const n = await requestRefresh(db(), ids, user.id);
    await requestJobRun(db(), 'listing-refresh', user.id);
    return `Refreshing ${n} listing${n === 1 ? '' : 's'} now: ${n === 1 ? 'it is' : 'they are'} ended and relisted at the start of the run, then shown under Refreshed. Reload in a minute or two.`;
  });
}

/** Take back picks the run hasn't got to yet. */
export async function cancelPicks() {
  await run(REFRESH_PATH, async () => {
    const user = await assertPermission('listings.refresh');
    const n = await cancelRefreshRequests(db(), user.id);
    return n ? `Cancelled ${n} pick${n === 1 ? '' : 's'}.` : 'Nothing was waiting.';
  });
}

/** A listing ended but not relisted: relisted by hand (with its new item ID), or left ended. */
export async function resolveStuck(id: number, form: FormData) {
  await run(`${REFRESH_PATH}?view=problems`, async () => {
    const user = await assertPermission('listings.refresh');
    const leave = form.get('leave') === '1';
    const newItemId = leave ? null : String(form.get('newItemId') ?? '').trim();
    if (!leave && !newItemId)
      throw new Error('Enter the new item ID of the listing you relisted, or choose Leave ended.');
    const row = await resolveNotRelisted(db(), id, newItemId, user.id);
    return leave
      ? `${row.oldItemId} is left ended.`
      : `Saved: ${row.oldItemId} is now ${newItemId}. The next run writes the new eBay ID to Salsify.`;
  });
}
