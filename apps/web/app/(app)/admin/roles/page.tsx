import type { Metadata } from 'next';
import { ADMIN_ROLE, listRoles, PERMISSIONS } from '@emp/auth';
import { Page } from '@/components/page';
import { requireUser } from '@/lib/auth';
import { db } from '@/lib/server';
import { RoleCard } from './roles-client';

export const metadata: Metadata = { title: 'Roles' };
export const dynamic = 'force-dynamic';

export default async function RolesPage() {
  const me = await requireUser('roles.manage');
  const roles = await listRoles(db());
  const permissions = Object.entries(PERMISSIONS).map(([key, label]) => ({
    key,
    label,
    mine: me.permissions.has(key as keyof typeof PERMISSIONS),
  }));
  return (
    <Page
      title="Roles"
      description="A role is a set of permissions. Every page and action checks them on the server."
    >
      <div className="grid gap-4 lg:grid-cols-2">
        {roles.map((r) => (
          <RoleCard
            key={r.id}
            role={{ ...r, isAdmin: r.system && r.name === ADMIN_ROLE }}
            permissions={permissions}
          />
        ))}
        <RoleCard role={null} permissions={permissions} />
      </div>
    </Page>
  );
}
