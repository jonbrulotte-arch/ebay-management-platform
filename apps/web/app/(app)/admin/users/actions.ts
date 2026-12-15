'use server';

import { revalidatePath } from 'next/cache';
import {
  adminResetLink,
  AuthError,
  type CurrentUser,
  deleteInvitedUser,
  inviteUser,
  listRoles,
  setUserDisabled,
  setUserRole,
} from '@emp/auth';
import type { FormState } from '@/components/form';
import { errorMessage } from '@/lib/actions';
import { assertPermission, deliverInvite, deliverReset } from '@/lib/auth';
import { db } from '@/lib/server';

/** Nobody can hand out a role with permissions they don't have themselves. */
async function assertCanGrant(user: CurrentUser, roleId: number) {
  const role = (await listRoles(db())).find((r) => r.id === roleId);
  if (!role) throw new AuthError('Choose a role.');
  const missing = role.permissions.filter((p) => !user.permissions.has(p));
  if (missing.length) {
    throw new AuthError(
      `Only someone with every permission of the ${role.name} role can assign it.`,
    );
  }
  return role;
}

function deliveryMessage(
  what: string,
  email: string,
  sent: { emailed: boolean; link: string; error?: string },
): FormState {
  if (sent.emailed) return { ok: `${what} emailed to ${email}.` };
  return {
    ok: `${what} for ${email} created. ${
      sent.error ? `Email failed (${sent.error}).` : 'Email is not configured.'
    } Copy this link and send it to them yourself:`,
    link: sent.link,
  };
}

export async function inviteAction(_: FormState, form: FormData): Promise<FormState> {
  try {
    const user = await assertPermission('users.manage');
    const role = await assertCanGrant(user, Number(form.get('roleId')));
    const email = String(form.get('email') ?? '');
    const inv = await inviteUser(db(), user.id, {
      email,
      name: String(form.get('name') ?? ''),
      roleId: role.id,
    });
    const sent = await deliverInvite({
      email: email.trim().toLowerCase(),
      token: inv.token,
      role: role.name,
      expiresAt: inv.expiresAt,
      invitedBy: user.name || user.email,
    });
    revalidatePath('/admin/users');
    return deliveryMessage('Invitation', email.trim().toLowerCase(), sent);
  } catch (err) {
    return { error: errorMessage(err) };
  }
}

/** Row actions on the users table. */
export async function userAction(_: FormState, form: FormData): Promise<FormState> {
  try {
    const user = await assertPermission('users.manage');
    const op = String(form.get('op'));
    const userId = Number(form.get('userId'));
    const email = String(form.get('email') ?? '');
    let result: FormState;
    switch (op) {
      case 'role': {
        const role = await assertCanGrant(user, Number(form.get('roleId')));
        if (userId === user.id) throw new AuthError('Ask another Admin to change your own role.');
        await setUserRole(db(), user.id, userId, role.id);
        result = { ok: `${email} is now ${role.name}. It applies on their next click.` };
        break;
      }
      case 'disable':
        await setUserDisabled(db(), user.id, userId, true);
        result = { ok: `${email} is disabled and signed out everywhere.` };
        break;
      case 'enable':
        await setUserDisabled(db(), user.id, userId, false);
        result = { ok: `${email} can sign in again.` };
        break;
      case 'resend': {
        const roleId = Number(form.get('roleId'));
        const role = await assertCanGrant(user, roleId);
        const inv = await inviteUser(db(), user.id, { email, roleId });
        const sent = await deliverInvite({
          email,
          token: inv.token,
          role: role.name,
          expiresAt: inv.expiresAt,
          invitedBy: user.name || user.email,
        });
        result = deliveryMessage('A new invitation', email, sent);
        break;
      }
      case 'reset': {
        const r = await adminResetLink(db(), user.id, userId);
        result = deliveryMessage(
          'A password reset link (valid 24 hours)',
          email,
          await deliverReset(r),
        );
        break;
      }
      case 'delete':
        await deleteInvitedUser(db(), user.id, userId);
        result = { ok: `Invitation for ${email} deleted.` };
        break;
      default:
        throw new AuthError('Unknown action.');
    }
    revalidatePath('/admin/users');
    return result;
  } catch (err) {
    return { error: errorMessage(err) };
  }
}
