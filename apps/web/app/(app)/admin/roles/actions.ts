'use server';

import { revalidatePath } from 'next/cache';
import {
  AuthError,
  createRole,
  deleteRole,
  isPermission,
  listRoles,
  updateRole,
  type CurrentUser,
} from '@emp/auth';
import type { FormState } from '@/components/form';
import { errorMessage } from '@/lib/actions';
import { assertPermission } from '@/lib/auth';
import { db } from '@/lib/server';

/** You can only put permissions you hold yourself into a role. */
function grantable(user: CurrentUser, form: FormData): string[] {
  const perms = form.getAll('permissions').map(String).filter(isPermission);
  const missing = perms.filter((p) => !user.permissions.has(p));
  if (missing.length)
    throw new AuthError(`You can't grant permissions you don't have: ${missing.join(', ')}`);
  return perms;
}

export async function saveRoleAction(_: FormState, form: FormData): Promise<FormState> {
  try {
    const user = await assertPermission('roles.manage');
    const id = Number(form.get('id') || 0);
    const input = {
      name: String(form.get('name') ?? ''),
      description: String(form.get('description') ?? ''),
    };
    if (id) {
      const existing = (await listRoles(db())).find((r) => r.id === id);
      if (!existing) throw new AuthError('Role not found.');
      if (form.get('admin') === '1') {
        await updateRole(db(), user.id, id, input);
      } else {
        // Permissions the editor doesn't hold can't be changed by them, so keep those as they are.
        const kept = existing.permissions.filter((p) => !user.permissions.has(p));
        await updateRole(db(), user.id, id, {
          ...input,
          permissions: [...new Set([...grantable(user, form), ...kept])],
        });
      }
    } else {
      await createRole(db(), user.id, { ...input, permissions: grantable(user, form) });
    }
    revalidatePath('/admin/roles');
    return { ok: `Role "${input.name.trim()}" saved. Changes apply on each user's next click.` };
  } catch (err) {
    return { error: errorMessage(err) };
  }
}

export async function deleteRoleAction(_: FormState, form: FormData): Promise<FormState> {
  try {
    const user = await assertPermission('roles.manage');
    await deleteRole(db(), user.id, Number(form.get('id')));
    revalidatePath('/admin/roles');
    return { ok: 'Role deleted.' };
  } catch (err) {
    return { error: errorMessage(err) };
  }
}
