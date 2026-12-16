import type { ReactNode } from 'react';
import { requireUser } from '@/lib/auth';
import { Sidebar } from './sidebar';

// Wraps every signed-in page (app/(app)/layout.tsx).
export async function AppShell({ children }: { children: ReactNode }) {
  const user = await requireUser();
  return (
    <div className="flex h-screen overflow-hidden bg-gray-50">
      <Sidebar
        user={{ name: user.name || user.email, role: user.roleName }}
        permissions={[...user.permissions]}
      />
      <main className="flex-1 overflow-y-auto">{children}</main>
    </div>
  );
}
