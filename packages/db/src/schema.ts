import {
  bigint,
  boolean,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

const ts = (name: string) => timestamp(name, { withTimezone: true });

/** The single connected eBay seller account. Tokens are AES-256-GCM encrypted (see @emp/core). */
export const ebayConnection = pgTable('ebay_connection', {
  id: integer('id').primaryKey().default(1),
  ebayUserId: text('ebay_user_id'),
  ebayUsername: text('ebay_username'),
  accessTokenEnc: text('access_token_enc').notNull(),
  accessTokenExpiresAt: ts('access_token_expires_at').notNull(),
  refreshTokenEnc: text('refresh_token_enc').notNull(),
  refreshTokenExpiresAt: ts('refresh_token_expires_at').notNull(),
  scopes: text('scopes').array().notNull(),
  connectedAt: ts('connected_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

/** Short-lived CSRF state values for the eBay OAuth consent round-trip. */
export const oauthState = pgTable('oauth_state', {
  state: text('state').primaryKey(),
  createdAt: ts('created_at').notNull().defaultNow(),
});

/** Latest raw copy of every Salsify product we have fetched. */
export const salsifyProduct = pgTable(
  'salsify_product',
  {
    salsifyId: text('salsify_id').primaryKey(),
    version: integer('version'),
    salsifyUpdatedAt: ts('salsify_updated_at'),
    raw: jsonb('raw').notNull(),
    fetchedAt: ts('fetched_at').notNull().defaultNow(),
  },
  (t) => [index('salsify_product_updated_idx').on(t.salsifyUpdatedAt)],
);

/** Live eBay listings as of the last sync (Trading API GetMyeBaySelling). */
export const ebayListing = pgTable(
  'ebay_listing',
  {
    itemId: text('item_id').primaryKey(),
    sku: text('sku'),
    variationSkus: text('variation_skus').array().notNull().default([]),
    title: text('title').notNull(),
    price: numeric('price', { precision: 12, scale: 2 }),
    currency: text('currency'),
    quantityAvailable: integer('quantity_available'),
    categoryId: text('category_id'),
    active: boolean('active').notNull().default(true),
    lastSeenAt: ts('last_seen_at').notNull().defaultNow(),
  },
  (t) => [index('ebay_listing_sku_idx').on(t.sku)],
);

export const reconciliationRun = pgTable('reconciliation_run', {
  id: serial('id').primaryKey(),
  startedAt: ts('started_at').notNull().defaultNow(),
  finishedAt: ts('finished_at'),
  status: text('status').notNull().default('running'), // running | succeeded | failed
  summary: jsonb('summary'),
  error: text('error'),
});

export const reconciliationIssue = pgTable(
  'reconciliation_issue',
  {
    id: serial('id').primaryKey(),
    runId: integer('run_id')
      .notNull()
      .references(() => reconciliationRun.id, { onDelete: 'cascade' }),
    type: text('type').notNull(),
    severity: text('severity').notNull(),
    salsifyId: text('salsify_id'),
    ebayItemId: text('ebay_item_id'),
    detail: text('detail').notNull(),
    suggestedFix: jsonb('suggested_fix'),
  },
  (t) => [index('reconciliation_issue_run_idx').on(t.runId, t.type)],
);

/** eBay Marketplace Account Deletion notifications received (kept as proof of compliance). */
export const accountDeletionNotice = pgTable('account_deletion_notice', {
  notificationId: text('notification_id').primaryKey(),
  ebayUserId: text('ebay_user_id').notNull(),
  username: text('username'),
  eventDate: ts('event_date'),
  receivedAt: ts('received_at').notNull().defaultNow(),
  processedAt: ts('processed_at'),
});

/** Every write the platform makes to eBay or Salsify, and other notable events. */
export const auditEvent = pgTable(
  'audit_event',
  {
    id: serial('id').primaryKey(),
    at: ts('at').notNull().defaultNow(),
    actor: text('actor').notNull(), // 'user' | 'worker' | 'ebay'
    userId: integer('user_id'), // app_user.id when a signed-in person did it
    action: text('action').notNull(),
    target: text('target'),
    details: jsonb('details'),
  },
  (t) => [index('audit_event_at_idx').on(t.at)],
);

/** Platform settings edited on the Settings page (one JSON value per key). */
export const appSetting = pgTable('app_setting', {
  key: text('key').primaryKey(),
  value: jsonb('value').notNull(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

/** Payout reports already emailed, so each weekly run only sends payouts it has not sent yet. */
export const payoutReportSent = pgTable('payout_report_sent', {
  payoutId: text('payout_id').primaryKey(),
  payoutDate: ts('payout_date').notNull(),
  amount: text('amount').notNull(),
  currency: text('currency').notNull(),
  fileName: text('file_name').notNull(),
  rowCount: integer('row_count').notNull(),
  recipients: text('recipients').array().notNull(),
  trigger: text('trigger').notNull(), // 'schedule' | 'manual'
  sentAt: ts('sent_at').notNull().defaultNow(),
});

/**
 * Payout log: the CSV of every completed payout, kept for the retention period set on the Settings
 * page (12 weeks by default) so it can be downloaded again.
 */
export const payoutReportFile = pgTable(
  'payout_report_file',
  {
    payoutId: text('payout_id').primaryKey(),
    payoutDate: ts('payout_date').notNull(),
    amount: text('amount').notNull(),
    currency: text('currency').notNull(),
    fileName: text('file_name').notNull(),
    rowCount: integer('row_count').notNull(),
    transactionCount: integer('transaction_count').notNull(),
    csv: text('csv').notNull(),
    generatedAt: ts('generated_at').notNull().defaultNow(),
  },
  (t) => [index('payout_report_file_date_idx').on(t.payoutDate)],
);

// -------------------------------------------------------------------------------------------------
// Users, roles and sessions (RBAC). Permissions are defined in code (@emp/auth); a role is a named
// set of them. Passwords are scrypt hashes; session and one-time tokens are stored as SHA-256 hashes.

export const appRole = pgTable('app_role', {
  id: serial('id').primaryKey(),
  name: text('name').notNull().unique(),
  description: text('description').notNull().default(''),
  permissions: text('permissions').array().notNull().default([]),
  /** Built-in roles cannot be deleted; the Admin role always has every permission. */
  system: boolean('system').notNull().default(false),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export const appUser = pgTable(
  'app_user',
  {
    id: serial('id').primaryKey(),
    /** Stored lower-cased. */
    email: text('email').notNull(),
    name: text('name').notNull().default(''),
    roleId: integer('role_id')
      .notNull()
      .references(() => appRole.id),
    /** Null until the invitation is accepted. */
    passwordHash: text('password_hash'),
    status: text('status').notNull().default('invited'), // invited | active | disabled
    failedLogins: integer('failed_logins').notNull().default(0),
    lockedUntil: ts('locked_until'),
    lastLoginAt: ts('last_login_at'),
    passwordChangedAt: ts('password_changed_at'),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('app_user_email_idx').on(t.email)],
);

export const userSession = pgTable(
  'user_session',
  {
    /** SHA-256 of the cookie value. */
    id: text('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => appUser.id, { onDelete: 'cascade' }),
    createdAt: ts('created_at').notNull().defaultNow(),
    lastSeenAt: ts('last_seen_at').notNull().defaultNow(),
    expiresAt: ts('expires_at').notNull(),
    ip: text('ip'),
    userAgent: text('user_agent'),
  },
  (t) => [index('user_session_user_idx').on(t.userId)],
);

/** One-time links: invitations and password resets. */
export const userToken = pgTable(
  'user_token',
  {
    /** SHA-256 of the token in the link. */
    id: text('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => appUser.id, { onDelete: 'cascade' }),
    purpose: text('purpose').notNull(), // invite | reset
    createdAt: ts('created_at').notNull().defaultNow(),
    expiresAt: ts('expires_at').notNull(),
    usedAt: ts('used_at'),
  },
  (t) => [index('user_token_user_idx').on(t.userId)],
);

// -------------------------------------------------------------------------------------------------
// Backups

export const backup = pgTable('backup', {
  id: serial('id').primaryKey(),
  fileName: text('file_name').notNull().unique(),
  kind: text('kind').notNull(), // scheduled | manual | pre-restore
  status: text('status').notNull(), // running | ok | failed
  sizeBytes: bigint('size_bytes', { mode: 'number' }),
  sha256: text('sha256'),
  /** Migration count of the database when it was taken (restore refuses newer backups). */
  schemaVersion: integer('schema_version'),
  startedAt: ts('started_at').notNull().defaultNow(),
  finishedAt: ts('finished_at'),
  error: text('error'),
  createdByUserId: integer('created_by_user_id'),
  verifiedAt: ts('verified_at'),
  verifyStatus: text('verify_status'), // ok | failed
  verifyDetail: text('verify_detail'),
  deletedAt: ts('deleted_at'),
});
