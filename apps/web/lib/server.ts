import { inventoryConfigFromEnv, mysqlInventory } from '@emp/inventory';
import 'server-only';
import type { BackupConfig } from '@emp/backup';
import { loadEnv, requireEnv } from '@emp/config';
import { createDb, DbTokenStore } from '@emp/db';
import {
  AccountClient,
  AnalyticsClient,
  EbayOAuth,
  EbayRestClient,
  FinancesClient,
  FulfillmentClient,
  getUserAccessToken,
  NegotiationClient,
  PoliciesClient,
  TaxonomyClient,
  TradingClient,
} from '@emp/ebay';
import type { WeeklyDeps } from '@emp/insights';
import type { OfferDeps } from '@emp/offers';
import type { InventoryReader, OnboardingDeps } from '@emp/onboarding';
import { SalsifyClient } from '@emp/salsify';
import { GraphMailer } from '@emp/mail';
import type { PayoutDeps } from '@emp/payouts';

const globalForDb = globalThis as unknown as { __emp?: ReturnType<typeof createDb> };

/** Shared DB connection (survives Next.js dev hot reloads). */
export function db() {
  const env = loadEnv();
  globalForDb.__emp ??= createDb(env.DATABASE_URL);
  return globalForDb.__emp.db;
}

export function ebayOAuth() {
  const env = loadEnv();
  return new EbayOAuth({
    env: env.EBAY_ENV,
    clientId: requireEnv(env, 'EBAY_CLIENT_ID'),
    clientSecret: requireEnv(env, 'EBAY_CLIENT_SECRET'),
    ruName: requireEnv(env, 'EBAY_RU_NAME'),
  });
}

export function tokenStore() {
  return new DbTokenStore(db(), requireEnv(loadEnv(), 'TOKEN_ENCRYPTION_KEY'));
}

export function payoutDeps(): PayoutDeps {
  const env = loadEnv();
  const rest = new EbayRestClient({
    env: env.EBAY_ENV,
    getAccessToken: () => getUserAccessToken(tokenStore(), ebayOAuth()),
  });
  return {
    db: db(),
    finances: new FinancesClient(rest),
    fulfillment: new FulfillmentClient(rest),
    account: new AccountClient(rest),
    timeZone: env.PAYOUT_REPORT_TIME_ZONE,
  };
}

/** Microsoft Graph mailer, or undefined when mail is not configured. */
export function mailer(): GraphMailer | undefined {
  const env = loadEnv();
  if (
    !env.MS_GRAPH_TENANT_ID ||
    !env.MS_GRAPH_CLIENT_ID ||
    !env.MS_GRAPH_CLIENT_SECRET ||
    !env.MAIL_FROM
  ) {
    return undefined;
  }
  return new GraphMailer({
    tenantId: env.MS_GRAPH_TENANT_ID,
    clientId: env.MS_GRAPH_CLIENT_ID,
    clientSecret: env.MS_GRAPH_CLIENT_SECRET,
    sender: env.MAIL_FROM,
  });
}

export function backupConfig(): BackupConfig {
  const env = loadEnv();
  return {
    databaseUrl: env.DATABASE_URL,
    dir: env.BACKUP_DIR,
    encryptionKey: requireEnv(env, 'TOKEN_ENCRYPTION_KEY'),
  };
}

function userRest() {
  const env = loadEnv();
  return new EbayRestClient({
    env: env.EBAY_ENV,
    getAccessToken: () => getUserAccessToken(tokenStore(), ebayOAuth()),
  });
}

/**
 * Clients for onboarding actions on the board. Built on first use, so checking a listing works
 * without Salsify credentials and only the actions that need Salsify or eBay report them missing.
 */
const globalInventory = globalThis as unknown as { empInventory?: InventoryReader | null };
/** The warehouse inventory reader (MANGO_DB_*), one pool per server process; null if not set. */
function inventory(): InventoryReader | null {
  if (globalInventory.empInventory === undefined) {
    const config = inventoryConfigFromEnv();
    globalInventory.empInventory = config ? mysqlInventory(config) : null;
  }
  return globalInventory.empInventory;
}

export function onboardingDeps(): OnboardingDeps {
  const env = loadEnv();
  let salsify: SalsifyClient | undefined;
  let trading: TradingClient | undefined;
  const s = () =>
    (salsify ??= new SalsifyClient({
      orgId: requireEnv(env, 'SALSIFY_ORG_ID'),
      apiToken: requireEnv(env, 'SALSIFY_API_TOKEN'),
    }));
  const t = () =>
    (trading ??= new TradingClient({
      env: env.EBAY_ENV,
      getAccessToken: () => getUserAccessToken(tokenStore(), ebayOAuth()),
    }));
  const taxonomy = new TaxonomyClient(userRest());
  return {
    db: db(),
    salsify: {
      iterateProducts: (opts) => s().iterateProducts(opts),
      getProduct: (id) => s().getProduct(id),
      updateProduct: (id, props) => s().updateProduct(id, props),
    },
    trading: {
      verifyAddFixedPriceItem: (d) => t().verifyAddFixedPriceItem(d),
      addFixedPriceItem: (d) => t().addFixedPriceItem(d),
    },
    fetchAspects: (categoryId, treeId) => taxonomy.aspects(categoryId, treeId),
    listId: env.SALSIFY_ONBOARDING_LIST_ID,
    inventory: inventory(),
  };
}

/** The seller's eBay business policies, for the onboarding settings pickers. */
export function policiesClient() {
  return new PoliciesClient(userRest());
}

/** eBay Taxonomy API (category tree and suggestions) with the seller's token. */
/** What the weekly report email needs, for "send it now". */
export function weeklyDeps(): WeeklyDeps {
  const m = mailer();
  return {
    db: db(),
    fulfillment: new FulfillmentClient(userRest()),
    analytics: new AnalyticsClient(userRest()),
    send: m ? (msg) => m.send(msg) : null,
    baseUrl: loadEnv().APP_BASE_URL.replace(/\/$/, ''),
  };
}

/** The Trading API client for the signed-in seller account. */
export function tradingClient(): TradingClient {
  const env = loadEnv();
  return new TradingClient({
    env: env.EBAY_ENV,
    getAccessToken: () => getUserAccessToken(tokenStore(), ebayOAuth()),
  });
}

export function taxonomyClient() {
  return new TaxonomyClient(userRest());
}

const policyCache = globalThis as unknown as {
  empShippingPolicies?: { at: number; list: { id: string; name: string }[] };
};

/**
 * The seller's eBay shipping (fulfillment) policies, for the listing and bulk-edit pickers. Kept
 * for five minutes; null when eBay can't be asked (not connected), so pages fall back to an ID box.
 */
export async function shippingPolicies(): Promise<{ id: string; name: string }[] | null> {
  const hit = policyCache.empShippingPolicies;
  if (hit && Date.now() - hit.at < 5 * 60_000) return hit.list;
  try {
    const list = (await policiesClient().all())
      .filter((p) => p.kind === 'fulfillment')
      .map((p) => ({ id: p.id, name: p.name }))
      .sort((a, b) => a.name.localeCompare(b.name));
    policyCache.empShippingPolicies = { at: Date.now(), list };
    return list;
  } catch {
    return null;
  }
}

/** Clients for the Send Offers pages (eBay Negotiation API with the seller's token). */
export function offerDeps(): OfferDeps {
  return { db: db(), negotiation: new NegotiationClient(userRest()) };
}
