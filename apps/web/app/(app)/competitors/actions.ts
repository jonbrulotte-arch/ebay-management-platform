'use server';

import { requestJobRun } from '@emp/ops';
import { back, errorMessage, isNextSignal } from '@/lib/actions';
import { assertPermission } from '@/lib/auth';
import { db } from '@/lib/server';

/** Check the listings that are due now instead of waiting for the nightly run. */
export async function checkNow() {
  let message: string;
  try {
    const user = await assertPermission('jobs.run');
    message = (await requestJobRun(db(), 'competitor-prices', user.id))
      ? 'Checking every listing that is due. About 2,000 take 10–15 minutes; refresh to see them.'
      : 'A check is already waiting to run.';
  } catch (err) {
    if (isNextSignal(err)) throw err;
    back('/competitors', 'error', errorMessage(err));
  }
  back('/competitors', 'ok', message);
}
