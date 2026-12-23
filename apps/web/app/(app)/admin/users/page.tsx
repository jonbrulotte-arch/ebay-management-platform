import type { Metadata } from 'next';
import { listRoles, listUsers } from '@emp/auth';
import { Page } from '@/components/page';
import { requireUser } from '@/lib/auth';
import { db, mailer } from '@/lib/server';
import { InviteForm, UsersTable } from './users-client';

export const metadata: Metadata = { title: 'Users' };
export const dynamic = 'force-dynamic';

export default async function UsersPage() {
  const me = await requireUser('users.manage');
  const [users, roles] = await Promise.all([listUsers(db()), listRoles(db())]);
  const grantable = roles
    .filter((r) => r.permissions.every((p) => me.permissions.has(p)))
    .map((r) => ({ id: r.id, name: r.name }));
  const now = Date.now();
  return (
    <Page
      title="Users"
      description={
        mailer()
          ? 'Invite people by email. They choose their own password from the link.'
          : 'Invite people by email. Email is not configured, so you will get a link to send them yourself.'
      }
    >
      <InviteForm roles={grantable} />
      <UsersTable
        meId={me.id}
        roles={grantable}
        users={users.map((u) => ({
          id: u.id,
          email: u.email,
          name: u.name,
          status: u.status,
          roleId: u.roleId,
          roleName: u.roleName,
          lastLoginAt: u.lastLoginAt?.toISOString() ?? null,
          locked: !!u.lockedUntil && u.lockedUntil.getTime() > now,
        }))}
      />
    </Page>
  );
}
