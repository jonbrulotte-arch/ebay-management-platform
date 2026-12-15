import type { Metadata } from 'next';
import Link from 'next/link';
import { lookupToken } from '@emp/auth';
import { Alert } from '@/components/form';
import { db } from '@/lib/server';
import { SetPasswordForm } from '../set-password-form';

export const metadata: Metadata = { title: 'Choose a new password', referrer: 'no-referrer' };
export const dynamic = 'force-dynamic';

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ token?: string }>;
}) {
  const { token } = await searchParams;
  const row = token ? await lookupToken(db(), token, 'reset') : null;
  return (
    <>
      <h2 className="mb-6 text-lg font-semibold text-gray-900">Choose a new password</h2>
      {row ? (
        <SetPasswordForm token={token!} purpose="reset" email={row.email} name={row.name} />
      ) : (
        <>
          <Alert kind="error">
            This link is invalid, already used, or expired. Request a new one.
          </Alert>
          <p className="mt-6 text-center text-sm">
            <Link href="/forgot-password" className="text-blue-600 hover:underline">
              Request a new reset link
            </Link>
          </p>
        </>
      )}
    </>
  );
}
