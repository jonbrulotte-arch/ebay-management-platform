'use server';

import { audit } from '@emp/auth';
import {
  DEFAULT_DESCRIPTION_TEMPLATE,
  parseTemplate,
  saveOnboardingSettings,
  TemplateError,
} from '@emp/onboarding';
import { back, errorMessage, isNextSignal } from '@/lib/actions';
import { assertPermission } from '@/lib/auth';
import { db } from '@/lib/server';
import { parseSettingsForm } from './parse';

const PATH = '/onboarding/settings';

export async function saveSettings(form: FormData) {
  try {
    const user = await assertPermission('onboarding.settings');
    const parsed = parseSettingsForm(form);
    if ('error' in parsed) back(PATH, 'error', parsed.error);
    const changes = parsed.settings;
    if (form.get('resetTemplate') === 'on')
      changes.descriptionTemplate = DEFAULT_DESCRIPTION_TEMPLATE;
    try {
      parseTemplate(changes.descriptionTemplate ?? '');
    } catch (e) {
      if (e instanceof TemplateError) back(PATH, 'error', `Description template: ${e.message}`);
      throw e;
    }
    const saved = await saveOnboardingSettings(db(), changes);
    const { descriptionTemplate, ...rest } = saved;
    await audit(db(), {
      userId: user.id,
      action: 'settings.onboarding',
      details: { ...rest, descriptionTemplateLength: descriptionTemplate.length },
    });
  } catch (err) {
    if (isNextSignal(err)) throw err;
    back(PATH, 'error', errorMessage(err));
  }
  back(PATH, 'ok', 'Onboarding settings saved. Listings are re-checked on the next run.');
}
