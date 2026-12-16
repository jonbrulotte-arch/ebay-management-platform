'use client';

import Link from 'next/link';
import { useActionState } from 'react';
import { FormMessage, Label, SubmitButton } from '@/components/form';
import { Input } from '@/components/ui/input';
import { loginAction } from '../actions';

export function LoginForm({ next }: { next?: string }) {
  const [state, action] = useActionState(loginAction, undefined);
  return (
    <form action={action} className="space-y-4">
      <input type="hidden" name="next" value={next ?? ''} />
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
      <div>
        <div className="mb-1.5 flex items-center justify-between">
          <Label htmlFor="password" className="mb-0">
            Password
          </Label>
          <Link href="/forgot-password" className="text-xs text-blue-600 hover:underline">
            Forgot password?
          </Link>
        </div>
        <Input
          id="password"
          name="password"
          type="password"
          placeholder="••••••••"
          required
          autoComplete="current-password"
        />
      </div>
      <FormMessage state={state} />
      <SubmitButton className="w-full" pending="Signing in…">
        Sign in
      </SubmitButton>
    </form>
  );
}
