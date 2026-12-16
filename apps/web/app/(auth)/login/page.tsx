import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { countUsers } from '@emp/auth';
import { Alert } from '@/components/form';
import { currentUser, rolesSeeded } from '@/lib/auth';
import { db } from '@/lib/server';
import { LoginForm } from './login-form';

export const metadata: Metadata = { title: 'Sign in' };
export const dynamic = 'force-dynamic';

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>;
}) {
  if (await currentUser()) redirect('/dashboard');
  await rolesSeeded();
  const { next } = await searchParams;
  const noUsers = (await countUsers(db())) === 0;
  return (
    <>
      <h2 className="mb-6 text-lg font-semibold text-gray-900">Sign in to your account</h2>
      {noUsers ? (
        <Alert kind="info" className="mb-4">
          <p className="font-medium">No users yet.</p>
          <p className="mt-1">
            Create the first Admin on the server, then open the link it prints:
          </p>
          <code className="mt-2 block rounded bg-white/70 px-2 py-1 font-mono text-xs break-all">
            {
              'emp exec worker node_modules/.bin/tsx src/users.ts create-admin --email you@company.com'
            }
          </code>
        </Alert>
      ) : null}
      <LoginForm next={next} />
    </>
  );
}
