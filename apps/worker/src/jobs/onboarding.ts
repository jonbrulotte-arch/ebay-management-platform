import { runOnboarding } from '@emp/onboarding';
import type { Context } from '../context';
import { log } from '../log';

/** Every 15 minutes: pick up the Salsify onboarding list, validate, write back, auto-publish. */
export async function onboardingJob(ctx: Context) {
  if (!ctx.env.SALSIFY_ONBOARDING_LIST_ID) {
    log('info', 'onboarding skipped: SALSIFY_ONBOARDING_LIST_ID is not set');
    return 'Skipped: SALSIFY_ONBOARDING_LIST_ID is not set';
  }
  const r = await runOnboarding(ctx.onboardingDeps());
  log(r.autoFailed ? 'warn' : 'info', 'onboarding run', { ...r });
  return r;
}
