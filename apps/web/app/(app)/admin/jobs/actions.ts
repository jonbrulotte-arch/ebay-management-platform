'use server';

import { audit } from '@emp/auth';
import { jobDef, requestJobRun } from '@emp/ops';
import { back, errorMessage, isNextSignal } from '@/lib/actions';
import { assertPermission } from '@/lib/auth';
import { db } from '@/lib/server';

export async function runJobNow(form: FormData) {
  const job = String(form.get('job') ?? '');
  const path = '/admin/jobs';
  let message: string;
  try {
    const user = await assertPermission('jobs.run');
    const def = jobDef(job);
    if (!def) throw new Error('Unknown job.');
    const queued = await requestJobRun(db(), job, user.id);
    if (queued) await audit(db(), { userId: user.id, action: 'jobs.run', target: job });
    message = queued
      ? `${def.label} will start within a few seconds. Reload to see it.`
      : `${def.label} is already waiting to start.`;
  } catch (err) {
    if (isNextSignal(err)) throw err;
    back(path, 'error', errorMessage(err));
  }
  back(path, 'ok', message);
}
