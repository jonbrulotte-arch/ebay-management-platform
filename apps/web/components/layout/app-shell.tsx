import type { ReactNode } from 'react';
import { alertCounts } from '@emp/ops';
import { can, requireUser } from '@/lib/auth';
import { db } from '@/lib/server';
import { Sidebar } from './sidebar';

/** Open, unacknowledged alerts for the sidebar badge (never breaks the page). */
async function alertBadge(): Promise<{ count: number; critical: boolean } | null> {
  try {
    const c = await alertCounts(db());
    return { count: c.unacknowledged, critical: c.critical > 0 };
  } catch {
    return null;
  }
}

// Wraps every signed-in page (app/(app)/layout.tsx).
export async function AppShell({ children }: { children: ReactNode }) {
  const user = await requireUser();
  const badge = can(user, 'alerts.view') ? await alertBadge() : null;
  return (
    <div className="flex h-screen overflow-hidden bg-gray-50">
      <Sidebar
        user={{ name: user.name || user.email, role: user.roleName }}
        permissions={[...user.permissions]}
        badges={badge?.count ? { '/alerts': badge } : {}}
      />
      <main className="flex-1 overflow-y-auto">{children}</main>
    </div>
  );
}
