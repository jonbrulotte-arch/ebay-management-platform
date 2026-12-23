'use server';

import { revalidatePath } from 'next/cache';
import { changePassword, revokeSessions, updateProfile } from '@emp/auth';
import type { FormState } from '@/components/form';
import { errorMessage } from '@/lib/actions';
import { currentUser } from '@/lib/auth';
import { db } from '@/lib/server';

async function me() {
  const user = await currentUser();
  if (!user) throw new Error('Sign in first.');
  return user;
}

export async function profileAction(_: FormState, form: FormData): Promise<FormState> {
  try {
    const user = await me();
    const name = String(form.get('name') ?? '').trim();
    if (!name) return { error: 'Enter your name.' };
    await updateProfile(db(), user.id, { name });
    revalidatePath('/', 'layout');
    return { ok: 'Saved.' };
  } catch (err) {
    return { error: errorMessage(err) };
  }
}

export async function passwordAction(_: FormState, form: FormData): Promise<FormState> {
  try {
    const user = await me();
    const next = String(form.get('next') ?? '');
    if (next !== String(form.get('confirm') ?? ''))
      return { error: 'The new passwords do not match.' };
    await changePassword(db(), user, String(form.get('current') ?? ''), next);
    return { ok: 'Password changed. Your other sessions were signed out.' };
  } catch (err) {
    return { error: errorMessage(err) };
  }
}

export async function signOutOthersAction(_: FormState): Promise<FormState> {
  try {
    const user = await me();
    await revokeSessions(db(), user.id, user.sessionId);
    return { ok: 'Signed out of every other browser.' };
  } catch (err) {
    return { error: errorMessage(err) };
  }
}
