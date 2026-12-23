import type { Metadata } from 'next';
import { Page } from '@/components/page';
import { requireUser } from '@/lib/auth';
import { ProfileForms } from './profile-client';

export const metadata: Metadata = { title: 'My profile' };
export const dynamic = 'force-dynamic';

export default async function ProfilePage() {
  const user = await requireUser();
  return (
    <Page title="My profile" description={`${user.email} · ${user.roleName}`}>
      <ProfileForms name={user.name} email={user.email} />
    </Page>
  );
}
