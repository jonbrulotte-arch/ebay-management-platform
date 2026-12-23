'use server';

import { requestJobRun } from '@emp/ops';
import {
  discardSpecific,
  listingsMissingSpecifics,
  queueSpecifics,
  SPECIFICS_PATH,
  validateEntries,
  type SpecificEntry,
} from '@emp/updates';
import { back, errorMessage, isNextSignal } from '@/lib/actions';
import { assertPermission } from '@/lib/auth';
import { db } from '@/lib/server';

/** Where to come back to: the same editor (by item specific or by listing). */
function returnPath(form: FormData) {
  const p = new URLSearchParams();
  for (const k of ['name', 'item'] as const) {
    const v = String(form.get(`back-${k}`) ?? '');
    if (v) p.set(k, v);
  }
  const s = p.toString();
  return s ? `${SPECIFICS_PATH}?${s}` : SPECIFICS_PATH;
}

async function run(form: FormData, fn: () => Promise<string>): Promise<never> {
  const path = returnPath(form);
  let message: string;
  try {
    message = await fn();
  } catch (err) {
    if (isNextSignal(err)) throw err;
    back(path, 'error', errorMessage(err));
  }
  back(path, 'ok', message);
}

/** Value boxes are named v|<item ID>|<item specific>. */
function entries(form: FormData): SpecificEntry[] {
  const out: SpecificEntry[] = [];
  for (const [key, value] of form.entries()) {
    if (!key.startsWith('v|') || typeof value !== 'string') continue;
    const rest = key.slice(2);
    const bar = rest.indexOf('|');
    if (bar < 1) continue;
    out.push({ itemId: rest.slice(0, bar), name: rest.slice(bar + 1), value });
  }
  return out;
}

export async function sendSpecifics(form: FormData) {
  await run(form, async () => {
    const user = await assertPermission('listings.update');
    const typed = entries(form).filter((e) => e.value.trim());
    if (!typed.length) throw new Error('Fill in at least one value to send.');
    const listings = await listingsMissingSpecifics(db(), {
      itemIds: [...new Set(typed.map((e) => e.itemId))],
    });
    const { ok, problems } = validateEntries(listings, typed);
    if (!ok.length) throw new Error(problems.join(' '));
    await queueSpecifics(db(), ok, user.id);
    await requestJobRun(db(), 'listing-updates-send', user.id);
    const n = new Set(ok.map((o) => o.itemId)).size;
    const sent = `Sending ${ok.length} value${ok.length === 1 ? '' : 's'} on ${n} listing${n === 1 ? '' : 's'} to eBay. This takes a minute; refresh to see the result.`;
    return problems.length ? `${sent} Not sent: ${problems.join(' ')}` : sent;
  });
}

/** Forget a value eBay refused (bound to the listing and item specific by the Discard button). */
export async function discardRefused(itemId: string, name: string, form: FormData) {
  await run(form, async () => {
    const user = await assertPermission('listings.update');
    const n = await discardSpecific(db(), itemId, name, user.id);
    return n ? `Discarded the refused ${name} value.` : 'Nothing to discard.';
  });
}
