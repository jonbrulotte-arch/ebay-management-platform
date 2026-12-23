import {
  refreshContentChanges,
  runRefresh,
  sendQueuedChanges,
  sendQueuedSpecifics,
} from '@emp/updates';
import type { Context } from '../context';
import { log } from '../log';

/** Nightly: what differs between live listings and Salsify, for review. */
export async function listingUpdatesJob(ctx: Context) {
  const r = await refreshContentChanges(ctx.updatesDeps());
  log('info', 'listing updates checked', { ...r });
  return r;
}

/** On request (and hourly): send the approved updates, and filled-in item specifics, to eBay. */
export async function listingUpdatesSendJob(ctx: Context) {
  const deps = ctx.updatesDeps();
  const r = await sendQueuedChanges(deps);
  if (r.listings) log('info', 'listing updates sent', { ...r });
  const s = await sendQueuedSpecifics(deps);
  if (s.listings) log('info', 'item specifics sent', { ...s });
  return { ...r, specifics: s };
}

/** Nightly: end and relist listings with no recent sale (when switched on), and retry failures. */
export async function listingRefreshJob(ctx: Context) {
  const r = await runRefresh(ctx.refreshDeps());
  log(r.notRelisted ? 'warn' : 'info', 'listing refresh', { ...r });
  return r;
}
