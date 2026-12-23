'use server';

import { audit } from '@emp/auth';
import {
  DEFAULT_DESCRIPTION_TEMPLATE,
  invalidCategories,
  fetchCategoryTrees,
  storeCategoryTree,
  parseTemplate,
  saveOnboardingSettings,
  TemplateError,
} from '@emp/onboarding';
import { back, errorMessage, isNextSignal } from '@/lib/actions';
import { assertPermission } from '@/lib/auth';
import { db, taxonomyClient } from '@/lib/server';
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
    const bad = await invalidCategories(db(), Object.values(changes.categoryByJspCategory ?? {}));
    if (bad.length)
      back(
        PATH,
        'error',
        `Not eBay categories that can hold listings: ${bad.join(', ')}. Pick one without subcategories.`,
      );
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

export async function refreshCategories() {
  let count = 0;
  let motorsNote = '';
  try {
    const user = await assertPermission('onboarding.settings');
    const { trees, motorsError } = await fetchCategoryTrees(taxonomyClient());
    count = await storeCategoryTree(db(), trees);
    await audit(db(), {
      userId: user.id,
      action: 'onboarding.categories-refresh',
      details: { count, trees: trees.map((t) => t.treeId) },
    });
    if (motorsError) motorsNote = ` eBay Motors categories could not be loaded: ${motorsError}`;
  } catch (err) {
    if (isNextSignal(err)) throw err;
    back(PATH, 'error', `Could not load eBay categories: ${errorMessage(err)}`);
  }
  back(
    PATH,
    'ok',
    `Loaded ${count.toLocaleString('en-US')} eBay categories (eBay US and eBay Motors).${motorsNote}`,
  );
}
