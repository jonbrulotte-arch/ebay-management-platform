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
    /** When the listing went live on eBay. */
    startedAt: ts('started_at'),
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

// -------------------------------------------------------------------------------------------------
// Onboarding (Salsify → eBay)

/**
 * One listing to create on eBay: a single product, or several products as one variation listing.
 * state: error (fails validation) | ready | held | publishing | failed (eBay rejected it) |
 * published (on eBay, Salsify not yet updated) | live (on eBay and written back to Salsify).
 */
export const onboardingListing = pgTable(
  'onboarding_listing',
  {
    id: serial('id').primaryKey(),
    kind: text('kind').notNull(), // single | variation
    state: text('state').notNull().default('error'),
    title: text('title').notNull().default(''),
    /** Sent to eBay as the Item UUID, so a retried AddFixedPriceItem cannot create a duplicate. */
    uuid: text('uuid').notNull(),
    overrides: jsonb('overrides').notNull().default({}),
    draft: jsonb('draft'),
    problems: jsonb('problems').notNull().default([]),
    categorySource: text('category_source'),
    mappedAt: ts('mapped_at'),
    verifiedAt: ts('verified_at'),
    verifyResult: jsonb('verify_result'),
    ebayItemId: text('ebay_item_id'),
    publishedAt: ts('published_at'),
    /** Null when auto-publish created it. */
    publishedByUserId: integer('published_by_user_id'),
    writtenBackAt: ts('written_back_at'),
    lastError: text('last_error'),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [index('onboarding_listing_state_idx').on(t.state)],
);

/** A product from the onboarding smart list, and the listing it belongs to. */
export const onboardingProduct = pgTable(
  'onboarding_product',
  {
    salsifyId: text('salsify_id').primaryKey(),
    partNumber: text('part_number'),
    parentId: text('parent_id'),
    /** Salsify parent ID, or the product's own ID when it has no parent. */
    familyKey: text('family_key').notNull(),
    listingId: integer('listing_id').references(() => onboardingListing.id, {
      onDelete: 'set null',
    }),
    onList: boolean('on_list').notNull().default(true),
    /** Why it is not being listed (Discontinued, already on eBay…), or null. */
    skipReason: text('skip_reason'),
    firstSeenAt: ts('first_seen_at').notNull().defaultNow(),
    lastSeenAt: ts('last_seen_at').notNull().defaultNow(),
  },
  (t) => [
    index('onboarding_product_listing_idx').on(t.listingId),
    index('onboarding_product_family_idx').on(t.familyKey),
  ],
);

/** eBay item specifics per category (Taxonomy API), cached for a week. */
export const ebayCategoryAspects = pgTable('ebay_category_aspects', {
  categoryId: text('category_id').primaryKey(),
  aspects: jsonb('aspects').notNull(),
  fetchedAt: ts('fetched_at').notNull().defaultNow(),
});

/** eBay's US and eBay Motors category trees (Taxonomy API), refreshed weekly, for picking categories. */
export const ebayCategory = pgTable(
  'ebay_category',
  {
    categoryId: text('category_id').primaryKey(),
    name: text('name').notNull(),
    path: text('path').notNull(),
    parentId: text('parent_id'),
    leaf: boolean('leaf').notNull(),
    level: integer('level').notNull(),
    treeVersion: text('tree_version').notNull(),
    /** The category tree it is from: '0' (eBay US) or eBay Motors' tree (listed on eBay Motors). */
    treeId: text('tree_id').notNull().default('0'),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [index('ebay_category_leaf_idx').on(t.leaf)],
);

/** Listings eBay last said an offer can be sent for (they have watchers or abandoned carts). */
export const offerEligible = pgTable('offer_eligible', {
  listingId: text('listing_id').primaryKey(),
  foundAt: ts('found_at').notNull().defaultNow(),
});

/** Every offer to interested buyers the platform sent (or tried to), by hand or on the schedule. */
export const offerSent = pgTable(
  'offer_sent',
  {
    id: serial('id').primaryKey(),
    listingId: text('listing_id').notNull(),
    sku: text('sku'),
    title: text('title'),
    price: numeric('price', { precision: 12, scale: 2 }),
    discountPercent: numeric('discount_percent', { precision: 5, scale: 2 }).notNull(),
    message: text('message').notNull(),
    /** sent | failed */
    status: text('status').notNull(),
    /** How many buyers eBay sent the offer to. */
    buyers: integer('buyers').notNull().default(0),
    offerIds: jsonb('offer_ids').notNull().default([]),
    error: text('error'),
    /** Sent by the schedule rather than a person. */
    auto: boolean('auto').notNull().default(false),
    userId: integer('user_id'),
    sentAt: ts('sent_at').notNull().defaultNow(),
  },
  (t) => [
    index('offer_sent_listing_idx').on(t.listingId, t.sentAt),
    index('offer_sent_at_idx').on(t.sentAt),
  ],
);

/** One run of a scheduled job (or one started by hand), for the Scheduled jobs page. */
export const jobRun = pgTable(
  'job_run',
  {
    id: serial('id').primaryKey(),
    job: text('job').notNull(),
    /** schedule | manual */
    trigger: text('trigger').notNull().default('schedule'),
    userId: integer('user_id'),
    /** running | ok | failed */
    status: text('status').notNull().default('running'),
    summary: text('summary'),
    error: text('error'),
    startedAt: ts('started_at').notNull().defaultNow(),
    finishedAt: ts('finished_at'),
  },
  (t) => [
    index('job_run_job_idx').on(t.job, t.startedAt),
    index('job_run_started_idx').on(t.startedAt),
  ],
);

/** "Run now" asked for on the Scheduled jobs page; the worker picks these up. */
export const jobRequest = pgTable('job_request', {
  id: serial('id').primaryKey(),
  job: text('job').notNull(),
  userId: integer('user_id'),
  requestedAt: ts('requested_at').notNull().defaultNow(),
  pickedAt: ts('picked_at'),
});

/**
 * Something that needs attention. `key` identifies the condition (e.g. "job:onboarding"), so a
 * check that finds it again updates the open alert instead of adding another.
 */
export const alert = pgTable(
  'alert',
  {
    id: serial('id').primaryKey(),
    key: text('key').notNull(),
    category: text('category').notNull(),
    /** critical | warning | info */
    severity: text('severity').notNull(),
    title: text('title').notNull(),
    detail: text('detail'),
    link: text('link'),
    count: integer('count').notNull().default(1),
    firstSeenAt: ts('first_seen_at').notNull().defaultNow(),
    lastSeenAt: ts('last_seen_at').notNull().defaultNow(),
    acknowledgedAt: ts('acknowledged_at'),
    acknowledgedBy: integer('acknowledged_by'),
    resolvedAt: ts('resolved_at'),
    emailedAt: ts('emailed_at'),
    /** Closed by hand: not raised again until the condition clears (or gets worse). */
    suppressed: boolean('suppressed').notNull().default(false),
  },
  (t) => [
    index('alert_key_idx').on(t.key, t.resolvedAt),
    index('alert_open_idx').on(t.resolvedAt, t.severity),
  ],
);

/** A daily copy of eBay's seller standards and customer service metrics (Analytics API). */
export const standingSnapshot = pgTable(
  'standing_snapshot',
  {
    id: serial('id').primaryKey(),
    takenAt: ts('taken_at').notNull().defaultNow(),
    /** StandardsProfile[] from @emp/ebay. */
    profiles: jsonb('profiles').notNull(),
    /** ServiceMetric for ITEM_NOT_AS_DESCRIBED / ITEM_NOT_RECEIVED, or null if eBay gave none. */
    notAsDescribed: jsonb('not_as_described'),
    notReceived: jsonb('not_received'),
  },
  (t) => [index('standing_snapshot_taken_idx').on(t.takenAt)],
);

/** What GetItem says about each live listing, refreshed a few hundred a day in rotation. */
export const listingDetail = pgTable('listing_detail', {
  itemId: text('item_id').primaryKey(),
  sku: text('sku'),
  title: text('title'),
  categoryId: text('category_id'),
  conditionId: text('condition_id'),
  listingStatus: text('listing_status'),
  /** Item specific name → values. */
  specifics: jsonb('specifics').notNull().default({}),
  pictureCount: integer('picture_count').notNull().default(0),
  watchCount: integer('watch_count').notNull().default(0),
  upc: text('upc'),
  ean: text('ean'),
  mpn: text('mpn'),
  brand: text('brand'),
  /** The site the listing is on: "US" or "eBayMotors" (eBay Motors categories). */
  site: text('site'),
  /** The last GetItem error, if the last fetch failed. */
  error: text('error'),
  fetchedAt: ts('fetched_at').notNull().defaultNow(),
});

/** One problem the listing checks found on one listing. Rebuilt on each check run. */
export const listingCheck = pgTable(
  'listing_check',
  {
    itemId: text('item_id').notNull(),
    check: text('check').notNull(),
    severity: text('severity').notNull(), // critical | warning | info
    detail: text('detail').notNull(),
    foundAt: ts('found_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('listing_check_item_check_idx').on(t.itemId, t.check),
    index('listing_check_check_idx').on(t.check),
  ],
);

/** Listings eBay ended for a policy violation (GetSellerList AdminEndedItemsOnly). */
export const adminEndedListing = pgTable('admin_ended_listing', {
  itemId: text('item_id').primaryKey(),
  sku: text('sku'),
  title: text('title').notNull(),
  endTime: ts('end_time'),
  policyId: text('policy_id'),
  policyText: text('policy_text'),
  firstSeenAt: ts('first_seen_at').notNull().defaultNow(),
});

/** Traffic per live listing from eBay's traffic report: the last 30 days and the 30 before. */
export const listingTraffic = pgTable(
  'listing_traffic',
  {
    itemId: text('item_id').notNull(),
    period: text('period').notNull(), // current | previous
    startDate: text('start_date').notNull(), // YYYY-MM-DD
    endDate: text('end_date').notNull(),
    impressions: integer('impressions').notNull().default(0),
    searchImpressions: integer('search_impressions').notNull().default(0),
    views: integer('views').notNull().default(0),
    searchViews: integer('search_views').notNull().default(0),
    sold: integer('sold').notNull().default(0),
    fetchedAt: ts('fetched_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('listing_traffic_item_period_idx').on(t.itemId, t.period)],
);

/**
 * Live listings whose products are discontinued in Salsify: the approval list for ending them.
 * Rebuilt daily; ended rows are kept as history.
 */
export const discontinuedListing = pgTable(
  'discontinued_listing',
  {
    itemId: text('item_id').primaryKey(),
    sku: text('sku'),
    title: text('title').notNull(),
    /** The discontinued products' part numbers on this listing. */
    partNumbers: text('part_numbers').array().notNull().default([]),
    ebayQuantity: integer('ebay_quantity'),
    /** Free warehouse stock of those products; null when it could not be read. */
    freeStock: integer('free_stock'),
    // ready | in-stock | cannot-end | ended
    status: text('status').notNull(),
    /** Why it can't be ended here, or eBay's error from the last attempt. */
    note: text('note'),
    firstSeenAt: ts('first_seen_at').notNull().defaultNow(),
    checkedAt: ts('checked_at').notNull().defaultNow(),
    endedAt: ts('ended_at'),
    endedBy: integer('ended_by'),
  },
  (t) => [index('discontinued_listing_status_idx').on(t.status)],
);

/** eBay returns as the seller (Post-Order API), refreshed every few hours. No buyer details. */
export const ebayReturn = pgTable(
  'ebay_return',
  {
    returnId: text('return_id').primaryKey(),
    orderId: text('order_id'),
    itemId: text('item_id'),
    quantity: integer('quantity'),
    reason: text('reason'),
    reasonType: text('reason_type'),
    type: text('type'),
    state: text('state'),
    status: text('status'),
    createdAt: ts('created_at'),
    sellerAction: text('seller_action'),
    respondBy: ts('respond_by'),
    refund: numeric('refund', { precision: 12, scale: 2 }),
    currency: text('currency'),
    caseId: text('case_id'),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    index('ebay_return_created_idx').on(t.createdAt),
    index('ebay_return_item_idx').on(t.itemId),
  ],
);

/** eBay cases (not received / not as described claims), refreshed with the returns. */
export const ebayCase = pgTable('ebay_case', {
  caseId: text('case_id').primaryKey(),
  caseType: text('case_type'),
  status: text('status'),
  itemId: text('item_id'),
  claimAmount: numeric('claim_amount', { precision: 12, scale: 2 }),
  currency: text('currency'),
  createdAt: ts('created_at'),
  respondBy: ts('respond_by'),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

/** Sales on listings that were sent an offer, matched to the offer (Send Offers results). */
export const offerSale = pgTable(
  'offer_sale',
  {
    lineItemId: text('line_item_id').primaryKey(),
    orderId: text('order_id').notNull(),
    offerSentId: integer('offer_sent_id').notNull(),
    listingId: text('listing_id').notNull(),
    quantity: integer('quantity').notNull(),
    unitPrice: numeric('unit_price', { precision: 12, scale: 2 }).notNull(),
    /** offer: at or below the offer price (the buyer most likely took the offer); other: a sale
     * in the window at a higher price. */
    match: text('match').notNull(),
    soldAt: ts('sold_at').notNull(),
  },
  (t) => [index('offer_sale_offer_idx').on(t.offerSentId)],
);

/** The cheapest other seller for each of our listings with a UPC (Browse API, weekly rotation). */
export const competitorPrice = pgTable(
  'competitor_price',
  {
    itemId: text('item_id').primaryKey(),
    gtin: text('gtin').notNull(),
    ourPrice: numeric('our_price', { precision: 12, scale: 2 }),
    /** How many other sellers' new, fixed-price listings eBay found. */
    competitors: integer('competitors').notNull().default(0),
    lowestItemId: text('lowest_item_id'),
    lowestTitle: text('lowest_title'),
    lowestSeller: text('lowest_seller'),
    lowestPrice: numeric('lowest_price', { precision: 12, scale: 2 }),
    lowestShipping: numeric('lowest_shipping', { precision: 12, scale: 2 }),
    /** Price + shipping (shipping counted as 0 when eBay gives none). */
    lowestTotal: numeric('lowest_total', { precision: 12, scale: 2 }),
    error: text('error'),
    checkedAt: ts('checked_at').notNull().defaultNow(),
  },
  (t) => [index('competitor_price_checked_idx').on(t.checkedAt)],
);

/**
 * Listing updates: a live listing's field whose Salsify value differs from eBay, waiting for
 * review. One row per listing and field; it goes away when eBay matches Salsify again.
 */
export const contentChange = pgTable(
  'content_change',
  {
    id: serial('id').primaryKey(),
    itemId: text('item_id').notNull(),
    // title | description | price | package | country | images
    field: text('field').notNull(),
    sku: text('sku'),
    listingTitle: text('listing_title').notNull(),
    /** What eBay has now, for display (a description as plain text). */
    current: jsonb('current'),
    /** What will be sent to eBay. */
    proposed: jsonb('proposed').notNull(),
    proposedHash: text('proposed_hash').notNull(),
    // pending | queued | failed | skipped
    status: text('status').notNull().default('pending'),
    error: text('error'),
    detectedAt: ts('detected_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    queuedBy: integer('queued_by'),
    queuedAt: ts('queued_at'),
  },
  (t) => [
    uniqueIndex('content_change_item_field_idx').on(t.itemId, t.field),
    index('content_change_status_idx').on(t.status),
  ],
);

/**
 * The Salsify value a listing's field was last known to match, for fields eBay can't be compared
 * with directly (photos: eBay re-hosts them under its own URLs).
 */
export const contentBaseline = pgTable(
  'content_baseline',
  {
    itemId: text('item_id').notNull(),
    field: text('field').notNull(),
    hash: text('hash').notNull(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('content_baseline_item_field_idx').on(t.itemId, t.field)],
);

/** Every listing update sent to eBay, and how it went. */
/**
 * Item specific values someone filled in for a live listing (Listings → Missing item specifics),
 * waiting to be sent to eBay. Removed once eBay accepts them; kept with eBay's error if refused.
 */
export const specificFix = pgTable(
  'specific_fix',
  {
    id: serial('id').primaryKey(),
    itemId: text('item_id').notNull(),
    name: text('name').notNull(),
    values: jsonb('values').notNull(),
    status: text('status').notNull(), // queued | failed
    error: text('error'),
    queuedBy: integer('queued_by'),
    queuedAt: ts('queued_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('specific_fix_item_name_idx').on(t.itemId, t.name),
    index('specific_fix_status_idx').on(t.status),
  ],
);

/**
 * Listing Refresh: the last scan's listings with no sale in the set number of days (rebuilt each
 * scan). `status` is due (to be refreshed) or skipped (with the reason).
 */
export const refreshCandidate = pgTable('refresh_candidate', {
  itemId: text('item_id').primaryKey(),
  sku: text('sku'),
  title: text('title').notNull(),
  startedAt: ts('started_at'),
  quantity: integer('quantity'),
  status: text('status').notNull(), // due | skipped
  reason: text('reason'),
  scannedAt: ts('scanned_at').notNull().defaultNow(),
  /** Picked by someone to refresh now (Refresh selected now), whether or not it is switched on. */
  requestedAt: ts('requested_at'),
  requestedBy: integer('requested_by'),
});

/**
 * Listings ended and relisted by Listing Refresh. status: relisted (done on eBay), not-relisted
 * (ended, but eBay refused the relist: retried until it works) or not-ended (left as it was).
 * The new item ID is written to Salsify; salsifyError is set while that hasn't worked.
 */
export const listingRefresh = pgTable(
  'listing_refresh',
  {
    id: serial('id').primaryKey(),
    oldItemId: text('old_item_id').notNull(),
    newItemId: text('new_item_id'),
    sku: text('sku'),
    title: text('title').notNull(),
    status: text('status').notNull(),
    error: text('error'),
    endedAt: ts('ended_at'),
    relistedAt: ts('relisted_at'),
    salsifyWrittenAt: ts('salsify_written_at'),
    salsifyError: text('salsify_error'),
    /** The user who pressed Refresh or Retry; null for the nightly run. */
    userId: integer('user_id'),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    index('listing_refresh_old_idx').on(t.oldItemId),
    index('listing_refresh_new_idx').on(t.newItemId),
    index('listing_refresh_status_idx').on(t.status),
  ],
);

export const contentUpdateLog = pgTable(
  'content_update_log',
  {
    id: serial('id').primaryKey(),
    itemId: text('item_id').notNull(),
    sku: text('sku'),
    listingTitle: text('listing_title'),
    field: text('field').notNull(),
    before: jsonb('before'),
    after: jsonb('after'),
    ok: boolean('ok').notNull(),
    error: text('error'),
    userId: integer('user_id'),
    sentAt: ts('sent_at').notNull().defaultNow(),
  },
  (t) => [index('content_update_log_sent_idx').on(t.sentAt)],
);
