'use client';

import Link from 'next/link';
import { useActionState } from 'react';
import { FormMessage, Label, SubmitButton } from '@/components/form';
import { Input } from '@/components/ui/input';
import { forgotPasswordAction } from '../actions';

export default function ForgotPasswordPage() {
  const [state, action] = useActionState(forgotPasswordAction, undefined);
  return (
    <>
      <h2 className="mb-2 text-lg font-semibold text-gray-900">Reset your password</h2>
      <p className="mb-6 text-sm text-gray-500">
        We&apos;ll email you a link to choose a new password.
      </p>
      <form action={action} className="space-y-4">
        <div>
          <Label htmlFor="email">Email</Label>
          <Input
            id="email"
            name="email"
            type="email"
            placeholder="you@company.com"
            required
            autoComplete="email"
            autoFocus
          />
        </div>
        <FormMessage state={state} />
        <SubmitButton className="w-full" pending="Sending…">
          Send reset link
        </SubmitButton>
      </form>
      <p className="mt-6 text-center text-sm">
        <Link href="/login" className="text-blue-600 hover:underline">
          Back to sign in
        </Link>
      </p>
    </>
  );
}
