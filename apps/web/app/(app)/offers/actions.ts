'use server';

import { after } from 'next/server';
import { audit } from '@emp/auth';
import {
  eligibleListings,
  getOfferSettings,
  offerMessageProblem,
  refreshEligible,
  saveOfferSettings,
  sendOffers,
} from '@emp/offers';
import { back, errorMessage, isNextSignal } from '@/lib/actions';
import { assertPermission } from '@/lib/auth';
import { db, offerDeps } from '@/lib/server';
import { parseDiscount, parseOfferSettingsForm } from './parse';

const PATH = '/offers';

/** Run an action and return to `path` with its result (or the error). */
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

/** Ask eBay now which listings have interested buyers. */
export async function refreshFromEbay() {
  await run(PATH, async () => {
    const user = await assertPermission('offers.send');
    const n = await refreshEligible(offerDeps());
    await audit(db(), { userId: user.id, action: 'offers.refresh', details: { eligible: n } });
    return n
      ? `eBay has ${n} listing${n === 1 ? '' : 's'} with interested buyers.`
      : 'eBay has no listings with interested buyers right now.';
  });
}

/** Most offers sent while the page waits; more are sent after it answers. */
const SEND_NOW = 15;

/** Send the offer on the form to the interested buyers of the ticked listings. */
export async function sendTicked(form: FormData) {
  await run(`${PATH}?view=history`, async () => {
    const user = await assertPermission('offers.send');
    const discount = parseDiscount(form.get('discountPercent'));
    if ('error' in discount) throw new Error(discount.error);
    const message = String(form.get('message') ?? '').trim();
    const problem = offerMessageProblem(message);
    if (problem) throw new Error(problem);
    const ticked = new Set(
      form
        .getAll('id')
        .map(String)
        .filter((x) => /^\d+$/.test(x)),
    );
    if (!ticked.size) throw new Error('Tick the listings to send offers for first.');
    // Only listings still on eBay's list and not held back by the settings.
    const settings = await getOfferSettings(db());
    const allowed = (await eligibleListings(db(), settings))
      .filter((l) => ticked.has(l.listingId) && !l.blocked)
      .map((l) => l.listingId);
    const left = ticked.size - allowed.length;
    const leftNote = left
      ? ` ${left} ticked listing${left === 1 ? ' was' : 's were'} left out (no longer eligible, excluded, or offered recently).`
      : '';
    if (!allowed.length) throw new Error(`Nothing to send.${leftNote}`);
    const offer = { discountPercent: discount.value, message };
    const by = { userId: user.id, auto: false };
    if (allowed.length > SEND_NOW) {
      after(async () => {
        try {
          await sendOffers(offerDeps(), allowed, offer, by);
        } catch (e) {
          console.error(`Send offers failed: ${errorMessage(e)}`);
        }
      });
      return `Sending ${discount.value}% offers for ${allowed.length} listings, one at a time. Results appear below as they go out; reload to follow along.${leftNote}`;
    }
    const r = await sendOffers(offerDeps(), allowed, offer, by);
    const msg = `Sent ${discount.value}% offers for ${r.sent} listing${r.sent === 1 ? '' : 's'} to ${r.buyers} interested buyer${r.buyers === 1 ? '' : 's'}.${leftNote}`;
    if (r.notSent)
      throw new Error(
        `Stopped: ${r.errors.at(-1)}. ${r.notSent + 1} listing${r.notSent ? 's were' : ' was'} not sent; fix that and send again.${r.sent ? ` ${msg}` : ''}`,
      );
    if (r.failed) throw new Error(`${msg} eBay refused ${r.failed}: ${r.errors.join('; ')}`);
    return msg;
  });
}

export async function saveSettings(form: FormData) {
  await run(`${PATH}/settings`, async () => {
    const user = await assertPermission('offers.settings');
    const parsed = parseOfferSettingsForm(form);
    if ('error' in parsed) throw new Error(parsed.error);
    const before = await getOfferSettings(db());
    const saved = await saveOfferSettings(db(), parsed.settings);
    await audit(db(), {
      userId: user.id,
      action: 'offers.settings',
      details: { before, after: saved },
    });
    return saved.autoSend
      ? 'Saved. Offers are sent automatically once a day at the set hour.'
      : 'Saved. Automatic sending is off: offers go out only when someone sends them.';
  });
}
