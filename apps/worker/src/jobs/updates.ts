import { refreshContentChanges, sendQueuedChanges } from '@emp/updates';
import type { Context } from '../context';
import { log } from '../log';

/** Nightly: what differs between live listings and Salsify, for review. */
export async function listingUpdatesJob(ctx: Context) {
  const r = await refreshContentChanges(ctx.updatesDeps());
  log('info', 'listing updates checked', { ...r });
  return r;
}

/** On request (and hourly): send the approved updates to eBay. */
export async function listingUpdatesSendJob(ctx: Context) {
  const r = await sendQueuedChanges(ctx.updatesDeps());
  if (r.listings) log('info', 'listing updates sent', { ...r });
  return r;
}
