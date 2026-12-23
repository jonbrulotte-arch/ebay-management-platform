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
  'onboarding.view': 'View the onboarding board (new listings from Salsify)',
  'listings.publish': 'Check, edit, group and publish new listings on the onboarding board',
  'salsify.writeback': 'Write eBay IDs back to Salsify (needed to publish)',
  'onboarding.settings':
    'Change onboarding settings: policies, categories, description, auto-publish',
  'offers.view': 'View listings eligible for offers and the offers sent',
  'offers.send': 'Send offers to interested buyers on eBay',
  'offers.settings': 'Change the preset offer, message and automatic sending',
  'health.view': "See the account's seller level and not-as-described / not-received rates",
  'listings.view':
    'See listing checks (item specifics, photos, listings eBay ended) and listing performance',
  'listings.end': 'End discontinued, out-of-stock listings on eBay',
  'listings.update': 'Send title, description, price, package, origin and photo updates to eBay',
  'listings.refresh':
    'Turn Listing Refresh (end and relist unsold listings) on or off, and set its limits',
  'returns.view': 'See returns, cases and return reasons',
  'competitors.view': "See other sellers' prices for our listings",
  'alerts.view': 'See alerts',
  'alerts.manage': 'Acknowledge and close alerts, and choose who gets alert emails',
  'jobs.view': 'See scheduled jobs and their runs',
  'jobs.run': 'Start a scheduled job now',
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
      'onboarding.view',
      'listings.publish',
      'salsify.writeback',
      'onboarding.settings',
      'offers.view',
      'offers.send',
      'offers.settings',
      'health.view',
      'listings.view',
      'listings.end',
      'listings.update',
      'listings.refresh',
      'returns.view',
      'competitors.view',
      'alerts.view',
      'alerts.manage',
      'jobs.view',
      'jobs.run',
      'audit.view',
    ],
  },
  {
    name: 'Viewer',
    description:
      'Read-only: dashboard, payouts, onboarding, offers, account health, listings, returns, alerts',
    permissions: [
      'dashboard.view',
      'payouts.view',
      'onboarding.view',
      'offers.view',
      'health.view',
      'listings.view',
      'returns.view',
      'competitors.view',
      'alerts.view',
    ],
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
