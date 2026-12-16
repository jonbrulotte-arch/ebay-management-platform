'use server';

import { redirect } from 'next/navigation';
import { AuthError, completeTokenFlow, login, logout, requestPasswordReset } from '@emp/auth';
import type { FormState } from '@/components/form';
import {
  clearSessionCookie,
  deliverReset,
  requestMeta,
  rolesSeeded,
  SESSION_COOKIE,
  setSessionCookie,
} from '@/lib/auth';
import { db } from '@/lib/server';
import { cookies } from 'next/headers';

/** Only same-site paths, so ?next= cannot send people elsewhere. */
function safeNext(next: FormDataEntryValue | null): string {
  const n = typeof next === 'string' ? next : '';
  return n.startsWith('/') && !n.startsWith('//') && !n.startsWith('/\\') ? n : '/dashboard';
}

export async function loginAction(_: FormState, form: FormData): Promise<FormState> {
  await rolesSeeded();
  const email = String(form.get('email') ?? '');
  const password = String(form.get('password') ?? '');
  if (!email || !password) return { error: 'Enter your email and password.' };
  const r = await login(db(), { email, password, ...(await requestMeta()) });
  if (!r.ok) {
    return {
      error:
        r.reason === 'locked'
          ? 'Too many failed attempts. This account is locked for 15 minutes; try again later or reset your password.'
          : 'Invalid email or password.',
    };
  }
  await setSessionCookie(r.token);
  redirect(safeNext(form.get('next')));
}

export async function logoutAction() {
  await logout(db(), (await cookies()).get(SESSION_COOKIE)?.value);
  await clearSessionCookie();
  redirect('/login');
}

export async function forgotPasswordAction(_: FormState, form: FormData): Promise<FormState> {
  const email = String(form.get('email') ?? '').trim();
  if (!email) return { error: 'Enter your email address.' };
  const r = await requestPasswordReset(db(), email);
  if (r) {
    const sent = await deliverReset(r);
    if (!sent.emailed) {
      // Never show the link here (anyone can type any address); log why it was not sent.
      console.warn(
        JSON.stringify({
          msg: 'password reset email not sent',
          reason: sent.error ?? 'mail not configured',
        }),
      );
    }
  }
  return {
    ok: 'If that address has an active account, a reset link is on its way. It expires in 1 hour. No email? Ask an Admin for a reset link.',
  };
}

export async function setPasswordAction(_: FormState, form: FormData): Promise<FormState> {
  const purpose = form.get('purpose') === 'invite' ? 'invite' : 'reset';
  const password = String(form.get('password') ?? '');
  if (password !== String(form.get('confirm') ?? ''))
    return { error: 'The passwords do not match.' };
  try {
    const r = await completeTokenFlow(db(), {
      token: String(form.get('token') ?? ''),
      purpose,
      password,
      name: purpose === 'invite' ? String(form.get('name') ?? '') : undefined,
      ...(await requestMeta()),
    });
    await setSessionCookie(r.sessionToken);
  } catch (err) {
    if (err instanceof AuthError) return { error: err.message };
    throw err;
  }
  redirect('/dashboard');
}
