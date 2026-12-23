import 'server-only';
import { redirect } from 'next/navigation';
import { AuthError } from '@emp/auth';
import { ForbiddenError } from './auth';

/** Redirect back to a page with a one-line result shown at the top. */
export function back(path: string, kind: 'ok' | 'error', message: string): never {
  redirect(`${path}${path.includes('?') ? '&' : '?'}${kind}=${encodeURIComponent(message)}`);
}

/** Next.js signals redirect()/notFound() by throwing; let those through. */
export function isNextSignal(err: unknown): boolean {
  return !!err && typeof err === 'object' && 'digest' in err;
}

/** A message for errors people can act on; anything else is logged and summarised. */
export function errorMessage(err: unknown): string {
  if (err instanceof AuthError || err instanceof ForbiddenError) return err.message;
  console.error(err);
  return err instanceof Error ? err.message : String(err);
}
