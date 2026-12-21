'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useState } from 'react';
import {
  Bell,
  CalendarClock,
  ChevronLeft,
  ChevronRight,
  DatabaseBackup,
  LayoutDashboard,
  LogOut,
  HandCoins,
  HeartPulse,
  Undo2,
  ListChecks,
  PackagePlus,
  ReceiptText,
  ScrollText,
  Scale,
  Settings,
  ShieldCheck,
  UserCog,
  Users,
} from 'lucide-react';
import { logoutAction } from '@/app/(auth)/actions';
import { cn, getInitials } from '@/lib/utils';

type NavItem = { href: string; label: string; icon: React.ElementType; permission: string };

const navItems: NavItem[] = [
  { href: '/dashboard', label: 'Dashboard', icon: LayoutDashboard, permission: 'dashboard.view' },
  { href: '/alerts', label: 'Alerts', icon: Bell, permission: 'alerts.view' },
  { href: '/health', label: 'Account health', icon: HeartPulse, permission: 'health.view' },
  { href: '/listings', label: 'Listings', icon: ListChecks, permission: 'listings.view' },
  { href: '/returns', label: 'Returns', icon: Undo2, permission: 'returns.view' },
  { href: '/competitors', label: 'Competitors', icon: Scale, permission: 'competitors.view' },
  { href: '/onboarding', label: 'Onboarding', icon: PackagePlus, permission: 'onboarding.view' },
  { href: '/offers', label: 'Send Offers', icon: HandCoins, permission: 'offers.view' },
  { href: '/payouts', label: 'Payouts', icon: ReceiptText, permission: 'payouts.view' },
];

const adminNavItems: NavItem[] = [
  { href: '/admin/users', label: 'Users', icon: Users, permission: 'users.manage' },
  { href: '/admin/roles', label: 'Roles', icon: ShieldCheck, permission: 'roles.manage' },
  { href: '/admin/jobs', label: 'Scheduled jobs', icon: CalendarClock, permission: 'jobs.view' },
  { href: '/admin/backups', label: 'Backups', icon: DatabaseBackup, permission: 'backups.manage' },
  { href: '/admin/audit', label: 'Audit log', icon: ScrollText, permission: 'audit.view' },
  { href: '/settings', label: 'Settings', icon: Settings, permission: 'payouts.settings' },
];

// Exact match or a child route, so "/admin" doesn't also light up "/admin-x".
const isActive = (pathname: string, href: string) =>
  pathname === href || pathname.startsWith(`${href}/`);

export function Sidebar({
  user,
  permissions,
  badges = {},
}: {
  user: { name: string; role: string };
  permissions: string[];
  /** A count shown on a nav item, e.g. open alerts; red when critical. */
  badges?: Record<string, { count: number; critical: boolean }>;
}) {
  const pathname = usePathname();
  const [collapsed, setCollapsed] = useState(false);
  const granted = new Set(permissions);
  const visibleNav = navItems.filter((i) => granted.has(i.permission));
  const visibleAdmin = adminNavItems.filter((i) => granted.has(i.permission));

  const renderItem = ({ href, label, icon: Icon }: NavItem) => (
    <Link
      key={href}
      href={href}
      title={collapsed ? label : undefined}
      className={cn(
        'flex items-center gap-3 rounded-lg px-2 py-2 text-sm font-medium transition-colors',
        isActive(pathname, href)
          ? 'bg-blue-600 text-white'
          : 'text-gray-300 hover:bg-gray-800 hover:text-white',
      )}
    >
      <span className="relative">
        <Icon className="h-5 w-5 shrink-0" />
        {collapsed && badges[href] ? (
          <span
            className={cn(
              'absolute -top-1 -right-1 h-2 w-2 rounded-full',
              badges[href].critical ? 'bg-red-500' : 'bg-yellow-400',
            )}
          />
        ) : null}
      </span>
      {!collapsed && <span className="flex-1">{label}</span>}
      {!collapsed && badges[href] ? (
        <span
          className={cn(
            'rounded-full px-1.5 py-0.5 text-xs leading-none font-semibold',
            badges[href].critical ? 'bg-red-500 text-white' : 'bg-yellow-400 text-gray-900',
          )}
          aria-label={`${badges[href].count} open alerts`}
        >
          {badges[href].count > 99 ? '99+' : badges[href].count}
        </span>
      ) : null}
    </Link>
  );

  return (
    <aside
      className={cn(
        'flex h-screen shrink-0 flex-col bg-gray-900 text-white transition-all duration-200',
        collapsed ? 'w-16' : 'w-56',
      )}
    >
      <div className="flex h-14 items-center border-b border-gray-700 px-4">
        {collapsed ? (
          <span className="mx-auto text-lg font-bold text-white">e</span>
        ) : (
          <span className="text-lg font-bold tracking-tight text-white">
            eBay <span className="text-blue-400">Management</span>
          </span>
        )}
      </div>

      <nav className="flex-1 space-y-1 overflow-y-auto px-2 py-4">
        {visibleNav.map(renderItem)}
        {visibleAdmin.length > 0 && (
          <>
            <div className={cn('pt-4 pb-1', collapsed ? 'px-0' : 'px-2')}>
              {!collapsed && (
                <p className="text-xs font-semibold tracking-wider text-gray-500 uppercase">
                  Admin
                </p>
              )}
            </div>
            {visibleAdmin.map(renderItem)}
          </>
        )}
      </nav>

      <div className="border-t border-gray-700 p-3">
        <div className={cn('flex items-center gap-3', collapsed && 'justify-center')}>
          <div className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full bg-blue-500 text-xs font-bold text-white">
            {getInitials(user.name)}
          </div>
          {!collapsed && (
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium text-white">{user.name}</p>
              <p className="truncate text-xs text-gray-400">{user.role}</p>
            </div>
          )}
        </div>
        {!collapsed && (
          <div className="mt-3 flex items-center gap-2">
            <Link
              href="/profile"
              className="rounded-md p-1.5 text-gray-400 hover:bg-gray-800 hover:text-white"
              title="My profile"
            >
              <UserCog className="h-4 w-4" />
            </Link>
            <form action={logoutAction}>
              <button
                type="submit"
                className="rounded-md p-1.5 text-gray-400 hover:bg-gray-800 hover:text-white"
                title="Sign out"
              >
                <LogOut className="h-4 w-4" />
              </button>
            </form>
          </div>
        )}
      </div>

      <button
        type="button"
        onClick={() => setCollapsed(!collapsed)}
        title={collapsed ? 'Expand' : 'Collapse'}
        className="flex h-8 items-center justify-center border-t border-gray-700 text-gray-400 transition-colors hover:bg-gray-800 hover:text-white"
      >
        {collapsed ? <ChevronRight className="h-4 w-4" /> : <ChevronLeft className="h-4 w-4" />}
      </button>
    </aside>
  );
}
