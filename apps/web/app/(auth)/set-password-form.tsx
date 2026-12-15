'use client';

import { useActionState } from 'react';
import { FormMessage, Label, SubmitButton } from '@/components/form';
import { Input } from '@/components/ui/input';
import { setPasswordAction } from './actions';

export function SetPasswordForm({
  token,
  purpose,
  email,
  name,
}: {
  token: string;
  purpose: 'invite' | 'reset';
  email: string;
  name?: string;
}) {
  const [state, action] = useActionState(setPasswordAction, undefined);
  return (
    <form action={action} className="space-y-4">
      <input type="hidden" name="token" value={token} />
      <input type="hidden" name="purpose" value={purpose} />
      <div>
        <Label htmlFor="email">Email</Label>
        <Input id="email" value={email} readOnly disabled autoComplete="username" />
      </div>
      {purpose === 'invite' ? (
        <div>
          <Label htmlFor="name">Your name</Label>
          <Input id="name" name="name" defaultValue={name} required autoComplete="name" />
        </div>
      ) : null}
      <div>
        <Label htmlFor="password">
          {purpose === 'invite' ? 'Choose a password' : 'New password'}
        </Label>
        <Input
          id="password"
          name="password"
          type="password"
          required
          minLength={12}
          autoComplete="new-password"
          autoFocus={purpose === 'reset'}
        />
        <p className="mt-1 text-xs text-gray-500">
          At least 12 characters. A short phrase works well.
        </p>
      </div>
      <div>
        <Label htmlFor="confirm">Confirm password</Label>
        <Input
          id="confirm"
          name="confirm"
          type="password"
          required
          minLength={12}
          autoComplete="new-password"
        />
      </div>
      <FormMessage state={state} />
      <SubmitButton className="w-full" pending="Saving…">
        {purpose === 'invite' ? 'Activate account' : 'Set new password'}
      </SubmitButton>
    </form>
  );
}
