'use server';

import { and, eq, inArray, isNull } from 'drizzle-orm';
import { redirect } from 'next/navigation';
import { after } from 'next/server';
import { audit } from '@emp/auth';
import { onboardingListing, onboardingProduct } from '@emp/db';
import {
  EDITABLE_STATES,
  editOverrides,
  getOnboardingSettings,
  groupProducts,
  invalidCategories,
  mapAll,
  mapListing,
  pickupFromList,
  publishListing,
  remapListings,
  resetFailed,
  saveOnboardingSettings,
  setHeld,
  setOverrides,
  syncListingsFromSalsify,
  ungroupListing,
  verifyListing,
  writeBack,
  type ListingOverrides,
} from '@emp/onboarding';
import { back, errorMessage, isNextSignal } from '@/lib/actions';
import { assertPermission } from '@/lib/auth';
import { db, onboardingDeps } from '@/lib/server';
import { AUTO_POLICY } from './shipping-policy';
import { MAX_BULK_LISTINGS, parseAxisValues, parseBulkChanges, parseSpecifics } from './parse';

const BOARD = '/onboarding';
const listingPath = (id: number) => `${BOARD}/${id}`;

function listingId(form: FormData): number {
  const id = Number(form.get('id'));
  if (!Number.isInteger(id) || id <= 0) throw new Error('Missing listing');
  return id;
}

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

/** Read the Salsify list now and re-check every listing (the worker also does this every 15 minutes). */
export async function refreshBoard() {
  await run(BOARD, async () => {
    const user = await assertPermission('listings.publish');
    const deps = onboardingDeps();
    const r = await pickupFromList(deps);
    const mapped = await mapAll(deps);
    await audit(db(), { userId: user.id, action: 'onboarding.refresh', details: { ...r, mapped } });
    return `${r.onList} products on the list; ${r.newListings} new, ${r.skipped} skipped, ${mapped} listings checked.`;
  });
}

export async function groupSelected(form: FormData) {
  let id = 0;
  try {
    const user = await assertPermission('listings.publish');
    // Ticked listings (by ID); only single listings can be grouped.
    const listingIds = form
      .getAll('id')
      .map(Number)
      .filter((n) => Number.isInteger(n) && n > 0);
    const rows = listingIds.length
      ? await db()
          .select({ id: onboardingProduct.salsifyId, kind: onboardingListing.kind })
          .from(onboardingProduct)
          .innerJoin(onboardingListing, eq(onboardingListing.id, onboardingProduct.listingId))
          .where(inArray(onboardingListing.id, listingIds))
      : [];
    if (rows.some((r) => r.kind !== 'single'))
      throw new Error('Untick listings that already have variations, then group again.');
    const ids = rows.map((r) => r.id);
    id = await groupProducts(db(), ids);
    await mapListing(onboardingDeps(), id);
    await audit(db(), {
      userId: user.id,
      action: 'onboarding.group',
      target: `listing:${id}`,
      details: { products: ids },
    });
  } catch (err) {
    if (isNextSignal(err)) throw err;
    back(BOARD, 'error', errorMessage(err));
  }
  redirect(listingPath(id));
}

/** Group every listable product of a Salsify family that is not yet on eBay. */
export async function groupFamily(form: FormData) {
  const familyKey = String(form.get('family') ?? '');
  let id = 0;
  try {
    const user = await assertPermission('listings.publish');
    const products = await db()
      .select({ id: onboardingProduct.salsifyId })
      .from(onboardingProduct)
      .innerJoin(onboardingListing, eq(onboardingListing.id, onboardingProduct.listingId))
      .where(
        and(
          eq(onboardingProduct.familyKey, familyKey),
          eq(onboardingProduct.onList, true),
          isNull(onboardingProduct.skipReason),
          eq(onboardingListing.kind, 'single'),
          inArray(onboardingListing.state, EDITABLE_STATES),
        ),
      );
    id = await groupProducts(
      db(),
      products.map((p) => p.id),
    );
    await mapListing(onboardingDeps(), id);
    await audit(db(), {
      userId: user.id,
      action: 'onboarding.group',
      target: `listing:${id}`,
      details: { family: familyKey, products: products.map((p) => p.id) },
    });
  } catch (err) {
    if (isNextSignal(err)) throw err;
    back(BOARD, 'error', errorMessage(err));
  }
  redirect(listingPath(id));
}

export async function ungroup(form: FormData) {
  await run(BOARD, async () => {
    const user = await assertPermission('listings.publish');
    const id = listingId(form);
    const created = await ungroupListing(db(), id);
    const deps = onboardingDeps();
    for (const c of created) await mapListing(deps, c);
    await audit(db(), {
      userId: user.id,
      action: 'onboarding.ungroup',
      target: `listing:${id}`,
      details: { listings: created },
    });
    return `Split into ${created.length} separate listings.`;
  });
}

/** The item-specific fields on the listing page (spec:<name>); empty fields are left out. */
function specificsFromFields(form: FormData): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [key, value] of form.entries()) {
    if (!key.startsWith('spec:') || typeof value !== 'string') continue;
    const values = value
      .split(';')
      .map((v) => v.trim())
      .filter(Boolean);
    if (values.length) out[key.slice(5)] = values;
  }
  return out;
}

export async function saveOverrides(form: FormData) {
  const id = listingId(form);
  await run(listingPath(id), async () => {
    const user = await assertPermission('listings.publish');
    const categoryId = String(form.get('categoryId') ?? '').trim();
    if (categoryId && !/^\d+$/.test(categoryId))
      throw new Error('The eBay category is a number, e.g. 179466.');
    if (categoryId && (await invalidCategories(db(), [categoryId])).length)
      throw new Error(`${categoryId} is not an eBay category that can hold listings.`);
    const overrides: ListingOverrides = {};
    const title = String(form.get('title') ?? '').trim();
    if (title) overrides.title = title;
    if (categoryId) overrides.categoryId = categoryId;
    const shippingPolicyId = String(form.get('shippingPolicyId') ?? '').trim();
    if (shippingPolicyId && shippingPolicyId !== AUTO_POLICY) {
      if (!/^\d+$/.test(shippingPolicyId))
        throw new Error('The eBay shipping policy ID is a number, e.g. 6200000001.');
      overrides.shippingPolicyId = shippingPolicyId;
    }
    const fromFields = specificsFromFields(form);
    const specifics = {
      ...fromFields,
      ...parseSpecifics(String(form.get('itemSpecifics') ?? '')),
    };
    if (Object.keys(specifics).length) overrides.itemSpecifics = specifics;
    let defaultsNote = '';
    if (form.get('categoryDefaults') === 'on' && Object.keys(fromFields).length) {
      await assertPermission('onboarding.settings');
      const [row] = await db()
        .select({ draft: onboardingListing.draft })
        .from(onboardingListing)
        .where(eq(onboardingListing.id, id));
      const cat = categoryId || (row?.draft as { categoryId?: string } | null)?.categoryId;
      if (!cat) throw new Error('Choose an eBay category before saving category defaults.');
      const settings = await getOnboardingSettings(db());
      const merged = { ...(settings.itemSpecificsByCategory[cat] ?? {}), ...fromFields };
      await saveOnboardingSettings(db(), {
        itemSpecificsByCategory: { ...settings.itemSpecificsByCategory, [cat]: merged },
      });
      await audit(db(), {
        userId: user.id,
        action: 'onboarding.category-specifics',
        target: `ebay-category:${cat}`,
        details: fromFields,
      });
      defaultsNote = ` Saved as defaults for category ${cat}; other listings pick them up on their next check.`;
    }
    const axes = String(form.get('axes') ?? '')
      .split(',')
      .map((a) => a.trim())
      .filter(Boolean);
    if (axes.length) overrides.axes = axes;
    const axisValues = parseAxisValues(String(form.get('axisValues') ?? ''));
    if (Object.keys(axisValues).length) overrides.axisValues = axisValues;
    await setOverrides(db(), id, overrides);
    const mapped = await mapListing(onboardingDeps(), id);
    await audit(db(), {
      userId: user.id,
      action: 'onboarding.edit',
      target: `listing:${id}`,
      details: overrides,
    });
    const errors = mapped?.problems.filter((p) => p.severity === 'error').length ?? 0;
    return (
      (errors ? `Saved. ${errors} problem(s) left to fix.` : 'Saved. The listing is ready.') +
      defaultsNote
    );
  });
}

export async function dryRun(form: FormData) {
  const id = listingId(form);
  await run(listingPath(id), async () => {
    const user = await assertPermission('listings.publish');
    const r = await verifyListing(onboardingDeps(), id, user.id);
    if (!r.ok) throw new Error(`eBay would not accept this listing: ${r.errors.join('; ')}`);
    const fees = Object.entries(r.fees)
      .map(([k, v]) => `${k} $${v.toFixed(2)}`)
      .join(', ');
    return `eBay would accept this listing${fees ? ` (fees: ${fees})` : ' with no listing fees'}.`;
  });
}

export async function publish(form: FormData) {
  const id = listingId(form);
  await run(listingPath(id), async () => {
    const user = await assertPermission('listings.publish');
    await assertPermission('salsify.writeback');
    const r = await publishListing(onboardingDeps(), id, user.id);
    if (!r.ok) throw new Error(r.error ?? 'Publishing failed');
    return r.writtenBack
      ? `Published as eBay item ${r.itemId} and written back to Salsify.`
      : `Published as eBay item ${r.itemId}. Writing back to Salsify failed; it is retried every 15 minutes.`;
  });
}

export async function retryWriteBack(form: FormData) {
  const id = listingId(form);
  await run(listingPath(id), async () => {
    const user = await assertPermission('salsify.writeback');
    const ok = await writeBack(onboardingDeps(), id);
    await audit(db(), {
      userId: user.id,
      action: 'onboarding.writeback_retry',
      target: `listing:${id}`,
    });
    if (!ok) throw new Error('Salsify write-back failed again; see the error below.');
    return 'Written back to Salsify.';
  });
}

export async function hold(form: FormData) {
  const id = listingId(form);
  const held = form.get('held') === '1';
  await run(listingPath(id), async () => {
    const user = await assertPermission('listings.publish');
    await setHeld(db(), id, held);
    if (!held) await mapListing(onboardingDeps(), id);
    await audit(db(), {
      userId: user.id,
      action: held ? 'onboarding.hold' : 'onboarding.release',
      target: `listing:${id}`,
    });
    return held ? 'On hold: it will not be published until released.' : 'Released.';
  });
}

export async function retry(form: FormData) {
  const id = listingId(form);
  await run(listingPath(id), async () => {
    const user = await assertPermission('listings.publish');
    await resetFailed(db(), id);
    await mapListing(onboardingDeps(), id);
    await audit(db(), { userId: user.id, action: 'onboarding.retry', target: `listing:${id}` });
    return 'Checked again. Publish when it is ready.';
  });
}

/** The bulk editor's address for these listings. */
function bulkPath(ids: number[]) {
  const q = new URLSearchParams();
  for (const id of ids) q.append('id', String(id));
  return `${BOARD}/bulk?${q}`;
}

/** The bulk editor's listing IDs. */
const bulkIds = (form: FormData) =>
  [
    ...new Set(
      form
        .getAll('listing')
        .map(Number)
        .filter((n) => Number.isInteger(n) && n > 0),
    ),
  ].slice(0, MAX_BULK_LISTINGS);

/** Save the bulk editor's changed cells, then check each changed listing again. */
export async function saveBulk(form: FormData) {
  const ids = bulkIds(form);
  await run(bulkPath(ids), async () => {
    const user = await assertPermission('listings.publish');
    const changes = parseBulkChanges(String(form.get('changes') ?? ''));
    if (!changes.size) return 'Nothing to save: no cells were changed.';
    const cats = [...changes.values()].map((e) => e.categoryId).filter((c): c is string => !!c);
    const bad = await invalidCategories(db(), cats);
    if (bad.length)
      throw new Error(
        `Not eBay categories that can hold listings: ${bad.join(', ')}. Nothing was saved.`,
      );

    let ready = 0;
    let withProblems = 0;
    const failed: string[] = [];
    for (const [id, edit] of changes) {
      try {
        const overrides = await editOverrides(db(), id, edit);
        const mapped = await mapListing(onboardingDeps(), id);
        await audit(db(), {
          userId: user.id,
          action: 'onboarding.bulk-edit',
          target: `listing:${id}`,
          details: { edit, overrides },
        });
        if (mapped?.problems.some((p) => p.severity === 'error')) withProblems++;
        else ready++;
      } catch (e) {
        if (isNextSignal(e)) throw e;
        failed.push(`listing ${id}: ${errorMessage(e)}`);
      }
    }
    const saved = ready + withProblems;
    const msg = `Saved ${saved} listing${saved === 1 ? '' : 's'}: ${ready} ready, ${withProblems} with problems left to fix.`;
    if (failed.length) throw new Error(`${msg} Not saved: ${failed.join('; ')}`);
    return msg;
  });
}

/**
 * Publish the ticked Ready listings to eBay. eBay takes a few seconds per listing, so they are
 * published one at a time after the page has answered; each moves to On eBay (or back to Needs
 * attention if eBay rejects it) as it finishes.
 */
export async function publishSelected(form: FormData) {
  await run(`${BOARD}?view=ready`, async () => {
    const user = await assertPermission('listings.publish');
    await assertPermission('salsify.writeback');
    const ticked = [
      ...new Set(
        form
          .getAll('id')
          .map(Number)
          .filter((n) => Number.isInteger(n) && n > 0),
      ),
    ].slice(0, MAX_BULK_LISTINGS);
    if (!ticked.length) throw new Error('Tick the listings to publish first.');
    const rows = await db()
      .select({ id: onboardingListing.id })
      .from(onboardingListing)
      .where(and(inArray(onboardingListing.id, ticked), eq(onboardingListing.state, 'ready')))
      .orderBy(onboardingListing.id);
    const ids = rows.map((r) => r.id);
    if (!ids.length) throw new Error('None of the ticked listings are Ready to publish.');
    await audit(db(), {
      userId: user.id,
      action: 'onboarding.bulk-publish',
      details: { listings: ids },
    });
    after(async () => {
      const deps = onboardingDeps();
      for (const id of ids) {
        try {
          // Each listing is re-checked and claimed first; one already taken is skipped.
          await publishListing(deps, id, user.id);
        } catch (e) {
          console.error(`Bulk publish: listing ${id} failed: ${errorMessage(e)}`);
        }
      }
    });
    const skipped = ticked.length - ids.length;
    return (
      `Publishing ${ids.length} listing${ids.length === 1 ? '' : 's'} to eBay, one at a time. ` +
      'Each moves to On eBay when eBay accepts it; any eBay rejects go to Needs attention. ' +
      'Reload to follow along.' +
      (skipped
        ? ` ${skipped} ticked listing${skipped === 1 ? ' was' : 's were'} not Ready and ${skipped === 1 ? 'was' : 'were'} left alone.`
        : '')
    );
  });
}

/**
 * Remember which Salsify property holds an item specific (for every listing, now and later), then
 * check the bulk editor's listings again so the values show. An empty property removes it.
 */
export async function saveSalsifyProperty(form: FormData) {
  const ids = bulkIds(form);
  await run(bulkPath(ids), async () => {
    const user = await assertPermission('onboarding.settings');
    const specific = String(form.get('specific') ?? '').trim();
    const property = String(form.get('property') ?? '').trim();
    if (!specific) throw new Error('Missing item specific');
    if (property.length > 255) throw new Error('That Salsify property ID is too long.');
    const settings = await getOnboardingSettings(db());
    const map = { ...settings.salsifyPropertyBySpecific };
    const before = map[specific] ?? null;
    if (property) map[specific] = property;
    else delete map[specific];
    await saveOnboardingSettings(db(), { salsifyPropertyBySpecific: map });
    await audit(db(), {
      userId: user.id,
      action: 'onboarding.salsify-property',
      target: `item-specific:${specific}`,
      details: { before, after: property || null },
    });
    const checked = await remapListings(onboardingDeps(), ids);
    return property
      ? `${specific} now comes from the Salsify property "${property}" for every listing. ${checked} listing${checked === 1 ? '' : 's'} checked again; use Sync from Salsify for the latest values.`
      : `${specific} no longer comes from a chosen Salsify property.`;
  });
}

/** Fetch the bulk editor's products from Salsify again and check their listings. */
export async function syncSalsify(form: FormData) {
  const ids = bulkIds(form);
  await run(bulkPath(ids), async () => {
    const user = await assertPermission('listings.publish');
    if (!ids.length) throw new Error('No listings to sync.');
    const r = await syncListingsFromSalsify(onboardingDeps(), ids);
    await audit(db(), {
      userId: user.id,
      action: 'onboarding.salsify-sync',
      details: { listings: ids, products: r.products, failed: r.failed },
    });
    if (!r.products && r.failed.length)
      throw new Error(`Salsify didn't return any of these products: ${r.error ?? 'unknown error'}`);
    const msg = `Synced ${r.products} product${r.products === 1 ? '' : 's'} from Salsify and checked ${r.listings} listing${r.listings === 1 ? '' : 's'} again.`;
    if (r.failed.length)
      throw new Error(
        `${msg} Salsify didn't return: ${r.failed.slice(0, 10).join(', ')}${r.failed.length > 10 ? '…' : ''}`,
      );
    return msg;
  });
}

/** Check a listing eBay rejected again, and publish it straight away if it is now ready. */
export async function resubmit(form: FormData) {
  const id = listingId(form);
  await run(listingPath(id), async () => {
    const user = await assertPermission('listings.publish');
    await assertPermission('salsify.writeback');
    await resetFailed(db(), id);
    const mapped = await mapListing(onboardingDeps(), id);
    await audit(db(), { userId: user.id, action: 'onboarding.retry', target: `listing:${id}` });
    const errors = mapped?.problems.filter((p) => p.severity === 'error').length ?? 0;
    if (errors)
      throw new Error(`Not sent: ${errors} problem${errors === 1 ? '' : 's'} left to fix first.`);
    const r = await publishListing(onboardingDeps(), id, user.id);
    if (!r.ok) throw new Error(r.error ?? 'Publishing failed');
    return r.writtenBack
      ? `Published as eBay item ${r.itemId} and written back to Salsify.`
      : `Published as eBay item ${r.itemId}. Writing back to Salsify failed; it is retried every 15 minutes.`;
  });
}

/** Check the ticked listings again, including ones eBay rejected; fixed ones become Ready. */
export async function recheckSelected(form: FormData) {
  await run(`${BOARD}?view=attention`, async () => {
    const user = await assertPermission('listings.publish');
    const ids = [
      ...new Set(
        form
          .getAll('id')
          .map(Number)
          .filter((n) => Number.isInteger(n) && n > 0),
      ),
    ].slice(0, MAX_BULK_LISTINGS);
    if (!ids.length) throw new Error('Tick the listings to check first.');
    let ready = 0;
    let problems = 0;
    for (const id of ids) {
      await resetFailed(db(), id);
      const mapped = await mapListing(onboardingDeps(), id);
      if (!mapped) continue;
      await audit(db(), { userId: user.id, action: 'onboarding.retry', target: `listing:${id}` });
      if (mapped.problems.some((p) => p.severity === 'error')) problems++;
      else ready++;
    }
    return `Checked ${ready + problems} listing${ready + problems === 1 ? '' : 's'} again: ${ready} now Ready, ${problems} with problems left to fix.`;
  });
}
