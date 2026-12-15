'use client';

import { useActionState } from 'react';
import { FormMessage, Label, SubmitButton } from '@/components/form';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { passwordAction, profileAction, signOutOthersAction } from './actions';

export function ProfileForms({ name, email }: { name: string; email: string }) {
  const [profile, saveProfile] = useActionState(profileAction, undefined);
  const [pw, savePw] = useActionState(passwordAction, undefined);
  const [others, signOutOthers] = useActionState(signOutOthersAction, undefined);
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle>Name</CardTitle>
        </CardHeader>
        <CardContent>
          <form action={saveProfile} className="space-y-4">
            <div>
              <Label htmlFor="name">Your name</Label>
              <Input id="name" name="name" defaultValue={name} required autoComplete="name" />
            </div>
            <FormMessage state={profile} />
            <SubmitButton pending="Saving…">Save</SubmitButton>
          </form>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Change password</CardTitle>
          <CardDescription>Changing it signs you out of every other browser.</CardDescription>
        </CardHeader>
        <CardContent>
          <form action={savePw} className="space-y-4">
            <input type="hidden" name="username" value={email} autoComplete="username" />
            <div>
              <Label htmlFor="current">Current password</Label>
              <Input
                id="current"
                name="current"
                type="password"
                required
                autoComplete="current-password"
              />
            </div>
            <div>
              <Label htmlFor="next">New password</Label>
              <Input
                id="next"
                name="next"
                type="password"
                required
                minLength={12}
                autoComplete="new-password"
              />
              <p className="mt-1 text-xs text-gray-500">At least 12 characters.</p>
            </div>
            <div>
              <Label htmlFor="confirm">Confirm new password</Label>
              <Input
                id="confirm"
                name="confirm"
                type="password"
                required
                minLength={12}
                autoComplete="new-password"
              />
            </div>
            <FormMessage state={pw} />
            <SubmitButton pending="Saving…">Change password</SubmitButton>
          </form>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Sessions</CardTitle>
          <CardDescription>
            Signed in somewhere you shouldn&apos;t be? End every session except this one.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <FormMessage state={others} />
          <form action={signOutOthers}>
            <SubmitButton variant="outline" pending="Signing out…">
              Sign out other sessions
            </SubmitButton>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
