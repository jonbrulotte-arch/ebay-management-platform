'use server';

import { audit } from '@emp/auth';
import { requestJobRun } from '@emp/ops';
import {
  getUpdateSettings,
  knownProperties,
  MAPPING_PROPERTIES,
  normalizeUpdateSettings,
  OPTIONAL_PROPERTIES,
  queueChanges,
  saveUpdateSettings,
  setSkipped,
  unknownProperties,
  UPDATE_FIELDS,
  UPDATES_PATH,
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

const ids = (form: FormData) =>
  form
    .getAll('id')
    .map(Number)
    .filter((n) => Number.isInteger(n) && n > 0);

const returnTo = (form: FormData) => {
  const r = String(form.get('returnTo') ?? '');
  return r.startsWith(UPDATES_PATH) ? r : UPDATES_PATH;
};

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** Queue the ticked changes and ask the worker to send them now. */
export async function sendChanges(form: FormData) {
  await run(returnTo(form), async () => {
    const user = await assertPermission('listings.update');
    const picked = ids(form);
    if (!picked.length) throw new Error('Tick the changes to send first.');
    const n = await queueChanges(db(), picked, user.id);
    if (!n) throw new Error('Those changes were already sent or skipped.');
    await requestJobRun(db(), 'listing-updates-send', user.id);
    return `Sending ${plural(n, 'change')} to eBay. They leave this list as eBay accepts them; anything eBay refuses shows under Refused.`;
  });
}

export async function skipChanges(form: FormData) {
  await run(returnTo(form), async () => {
    const user = await assertPermission('listings.update');
    const n = await setSkipped(db(), ids(form), true, user.id);
    if (!n) throw new Error('Tick the changes to skip first.');
    return `Skipped ${plural(n, 'change')}. They come back if Salsify changes again.`;
  });
}

export async function unskipChanges(form: FormData) {
  await run(returnTo(form), async () => {
    const user = await assertPermission('listings.update');
    const n = await setSkipped(db(), ids(form), false, user.id);
    if (!n) throw new Error('Tick the changes to put back first.');
    return `Put ${plural(n, 'change')} back for review.`;
  });
}

/** Run the comparison now instead of waiting for the nightly check. */
export async function checkNow() {
  await run(UPDATES_PATH, async () => {
    const user = await assertPermission('listings.update');
    const queued = await requestJobRun(db(), 'listing-updates', user.id);
    return queued
      ? 'Checking every live listing against Salsify. This takes a few minutes; refresh to see the results.'
      : 'A check is already waiting to run.';
  });
}

export async function saveSettings(form: FormData) {
  await run(`${UPDATES_PATH}?view=settings`, async () => {
    const user = await assertPermission('listings.update');
    const str = (k: string) => String(form.get(k) ?? '').trim();
    const missing = MAPPING_PROPERTIES.filter((k) => !OPTIONAL_PROPERTIES.includes(k) && !str(k));
    if (missing.length) throw new Error(`Choose a Salsify property for: ${missing.join(', ')}.`);
    if (!str('countrySpecific')) throw new Error('Enter the item specific for country of origin.');
    const next = normalizeUpdateSettings({
      fields: Object.fromEntries(UPDATE_FIELDS.map((f) => [f, form.get(`field-${f}`) === 'on'])),
      mapping: {
        ...Object.fromEntries(MAPPING_PROPERTIES.map((k) => [k, str(k)])),
        weightUnit: str('weightUnit'),
        sizeUnit: str('sizeUnit'),
        countrySpecific: str('countrySpecific'),
      },
    });
    const unknown = unknownProperties(next, await knownProperties(db()));
    if (unknown.length)
      throw new Error(
        `No Salsify product has ${unknown.map((u) => `“${u}”`).join(', ')}. Check the spelling (names are case-sensitive).`,
      );
    const before = await getUpdateSettings(db());
    const saved = await saveUpdateSettings(db(), next);
    await audit(db(), {
      userId: user.id,
      action: 'listings.update-settings',
      details: { before, after: saved },
    });
    return 'Saved the mapping. The next check uses it.';
  });
}
