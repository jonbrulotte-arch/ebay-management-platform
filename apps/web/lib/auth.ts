import 'server-only';
import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { cache } from 'react';
import {
  type CurrentUser,
  ensureDefaultRoles,
  getSessionUser,
  inviteEmail,
  type Permission,
  resetEmail,
  SESSION_MAX_MS,
} from '@emp/auth';
import { loadEnv } from '@emp/config';
import { db, mailer } from './server';

export const SESSION_COOKIE = 'emp_session';

let rolesReady: Promise<void> | undefined;
/** Create the built-in Admin / Manager / Viewer roles once per process. */
export function rolesSeeded(): Promise<void> {
  rolesReady ??= ensureDefaultRoles(db()).catch((err) => {
    rolesReady = undefined;
    throw err;
  });
  return rolesReady;
}

/** The signed-in user for this request, or null (cached per request). */
export const currentUser = cache(async (): Promise<CurrentUser | null> => {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return null;
  return getSessionUser(db(), token);
});

/** For pages: redirect to sign-in, or to the dashboard when the permission is missing. */
export async function requireUser(permission?: Permission): Promise<CurrentUser> {
  const user = await currentUser();
  if (!user) redirect('/login');
  if (permission && !user.permissions.has(permission)) redirect('/dashboard?denied=1');
  return user;
}

export class ForbiddenError extends Error {}

/** For server actions and route handlers: throw instead of redirecting. */
export async function assertPermission(permission: Permission): Promise<CurrentUser> {
  const user = await currentUser();
  if (!user || !user.permissions.has(permission)) {
    throw new ForbiddenError('You do not have permission to do that.');
  }
  return user;
}

export function can(user: CurrentUser | null, permission: Permission): boolean {
  return !!user?.permissions.has(permission);
}

export async function setSessionCookie(token: string) {
  (await cookies()).set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: loadEnv().APP_BASE_URL.startsWith('https:'),
    path: '/',
    maxAge: Math.floor(SESSION_MAX_MS / 1000),
  });
}

export async function clearSessionCookie() {
  (await cookies()).delete(SESSION_COOKIE);
}

export async function requestMeta() {
  const h = await headers();
  return {
    ip:
      (h.get('cf-connecting-ip') ?? h.get('x-forwarded-for')?.split(',')[0] ?? '').trim() ||
      undefined,
    userAgent: h.get('user-agent')?.slice(0, 300) ?? undefined,
  };
}

export function appLink(path: string, token: string): string {
  const url = new URL(path, loadEnv().APP_BASE_URL);
  url.searchParams.set('token', token);
  return url.toString();
}

/**
 * Email an invitation. Returns the link when it could not be emailed (mail not configured or the
 * send failed), so an admin can pass it on another way.
 */
export async function deliverInvite(input: {
  email: string;
  token: string;
  role: string;
  expiresAt: Date;
  invitedBy?: string;
}): Promise<{ emailed: boolean; link: string; error?: string }> {
  const link = appLink('/invite', input.token);
  const m = mailer();
  if (!m) return { emailed: false, link };
  try {
    await m.send({ to: [input.email], ...inviteEmail({ ...input, link }) });
    return { emailed: true, link };
  } catch (err) {
    return { emailed: false, link, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function deliverReset(input: {
  email: string;
  token: string;
  expiresAt: Date;
}): Promise<{ emailed: boolean; link: string; error?: string }> {
  const link = appLink('/reset-password', input.token);
  const m = mailer();
  if (!m) return { emailed: false, link };
  try {
    await m.send({ to: [input.email], ...resetEmail({ ...input, link }) });
    return { emailed: true, link };
  } catch (err) {
    return { emailed: false, link, error: err instanceof Error ? err.message : String(err) };
  }
}
