/**
 * Permissions are defined here, in code; roles (in the database) are named sets of them. Every
 * page, server action and API route checks one of these on the server. The menu only hides what a
 * user can't open.
 */
export const PERMISSIONS = {
  'dashboard.view': 'View the dashboard and reconciliation results',
  'payouts.view': 'View the payout log and download payout CSVs',
  'payouts.send': 'Email payout reports now and check eBay for new payouts',
  'payouts.settings': 'Change payout report recipients and how long payouts are kept',
  'ebay.connect': 'Connect or reconnect the eBay account',
  'listings.publish': 'Publish listings to eBay (Phase 2)',
  'salsify.writeback': 'Write eBay data back to Salsify (Phase 2)',
  'users.manage': 'Invite, change and disable users',
  'roles.manage': 'Create and edit roles',
  'backups.manage': 'Create, download, verify and restore backups',
  'audit.view': 'View the audit log',
} as const;

export type Permission = keyof typeof PERMISSIONS;
export const ALL_PERMISSIONS = Object.keys(PERMISSIONS) as Permission[];

export function isPermission(p: string): p is Permission {
  return p in PERMISSIONS;
}

export const ADMIN_ROLE = 'Admin';

/** Built-in roles, created on first start. Admin always has every permission (including new ones). */
export const DEFAULT_ROLES: { name: string; description: string; permissions: Permission[] }[] = [
  {
    name: ADMIN_ROLE,
    description: 'Everything, including users, roles and backups',
    permissions: ALL_PERMISSIONS,
  },
  {
    name: 'Manager',
    description: 'Day-to-day work: payouts, eBay, listings; no user or backup administration',
    permissions: [
      'dashboard.view',
      'payouts.view',
      'payouts.send',
      'payouts.settings',
      'ebay.connect',
      'listings.publish',
      'salsify.writeback',
      'audit.view',
    ],
  },
  {
    name: 'Viewer',
    description: 'Read-only: dashboard and payout reports',
    permissions: ['dashboard.view', 'payouts.view'],
  },
];

/** Effective permissions for a role row: Admin gets everything, others their valid stored list. */
export function effectivePermissions(role: {
  name: string;
  system: boolean;
  permissions: string[];
}): Set<Permission> {
  if (role.system && role.name === ADMIN_ROLE) return new Set(ALL_PERMISSIONS);
  return new Set(role.permissions.filter(isPermission));
}
