import { inventoryConfigFromEnv, mysqlInventory } from '@emp/inventory';
import type { BackupConfig } from '@emp/backup';
import { loadEnv, requireEnv, type Env } from '@emp/config';
import { createDb, DbTokenStore, type Db } from '@emp/db';
import {
  AccountClient,
  AnalyticsClient,
  BrowseClient,
  cachedApplicationToken,
  EbayOAuth,
  EbayRestClient,
  FinancesClient,
  FulfillmentClient,
  getUserAccessToken,
  NegotiationClient,
  PostOrderClient,
  TaxonomyClient,
  TradingClient,
} from '@emp/ebay';
import { GraphMailer } from '@emp/mail';
import type {
  CompetitorDeps,
  DiscontinuedDeps,
  ListingCheckDeps,
  PerformanceDeps,
  ReturnsDeps,
  StandingDeps,
  WeeklyDeps,
} from '@emp/insights';
import type { OfferDeps, OfferResultsDeps } from '@emp/offers';
import { categoryTreeOf, type OnboardingDeps } from '@emp/onboarding';
import type { PayoutDeps } from '@emp/payouts';
import type { RefreshDeps, UpdatesDeps } from '@emp/updates';
import { SalsifyClient } from '@emp/salsify';

export interface Context {
  env: Env;
  db: Db;
  close: () => Promise<void>;
  salsify: () => SalsifyClient;
  trading: () => TradingClient;
  ebayOAuth: () => EbayOAuth;
  payoutDeps: () => PayoutDeps;
  mailer: () => GraphMailer;
  backupConfig: () => BackupConfig;
  onboardingDeps: () => OnboardingDeps;
  taxonomy: () => TaxonomyClient;
  offerDeps: () => OfferDeps;
  offerResultsDeps: () => OfferResultsDeps;
  standingDeps: () => StandingDeps;
  performanceDeps: () => PerformanceDeps;
  discontinuedDeps: () => DiscontinuedDeps;
  returnsDeps: () => ReturnsDeps;
  competitorDeps: () => CompetitorDeps;
  weeklyDeps: () => WeeklyDeps;
  listingCheckDeps: () => ListingCheckDeps;
  updatesDeps: () => UpdatesDeps;
  refreshDeps: () => RefreshDeps;
}

/** Wire up clients lazily, so Salsify-only commands work before eBay is configured and vice versa. */
export function createContext(env: Env = loadEnv()): Context {
  const { db, sql } = createDb(env.DATABASE_URL);
  const ebayOAuth = () =>
    new EbayOAuth({
      env: env.EBAY_ENV,
      clientId: requireEnv(env, 'EBAY_CLIENT_ID'),
      clientSecret: requireEnv(env, 'EBAY_CLIENT_SECRET'),
      ruName: requireEnv(env, 'EBAY_RU_NAME'),
    });
  const invConfig = inventoryConfigFromEnv();
  const inventory = invConfig ? mysqlInventory(invConfig) : null;
  const userToken = () =>
    getUserAccessToken(new DbTokenStore(db, requireEnv(env, 'TOKEN_ENCRYPTION_KEY')), ebayOAuth());
  return {
    env,
    db,
    close: async () => {
      await inventory?.close();
      await sql.end();
    },
    salsify: () =>
      new SalsifyClient({
        orgId: requireEnv(env, 'SALSIFY_ORG_ID'),
        apiToken: requireEnv(env, 'SALSIFY_API_TOKEN'),
      }),
    ebayOAuth,
    trading: () => new TradingClient({ env: env.EBAY_ENV, getAccessToken: userToken }),
    payoutDeps: () => {
      const rest = new EbayRestClient({ env: env.EBAY_ENV, getAccessToken: userToken });
      return {
        db,
        finances: new FinancesClient(rest),
        fulfillment: new FulfillmentClient(rest),
        account: new AccountClient(rest),
        timeZone: env.PAYOUT_REPORT_TIME_ZONE,
      };
    },
    mailer: () =>
      new GraphMailer({
        tenantId: requireEnv(env, 'MS_GRAPH_TENANT_ID'),
        clientId: requireEnv(env, 'MS_GRAPH_CLIENT_ID'),
        clientSecret: requireEnv(env, 'MS_GRAPH_CLIENT_SECRET'),
        sender: requireEnv(env, 'MAIL_FROM'),
      }),
    taxonomy: () =>
      new TaxonomyClient(new EbayRestClient({ env: env.EBAY_ENV, getAccessToken: userToken })),
    onboardingDeps: () => {
      const rest = new EbayRestClient({ env: env.EBAY_ENV, getAccessToken: userToken });
      const salsify = new SalsifyClient({
        orgId: requireEnv(env, 'SALSIFY_ORG_ID'),
        apiToken: requireEnv(env, 'SALSIFY_API_TOKEN'),
      });
      const taxonomy = new TaxonomyClient(rest);
      return {
        db,
        salsify,
        trading: new TradingClient({ env: env.EBAY_ENV, getAccessToken: userToken }),
        fetchAspects: (categoryId, treeId) => taxonomy.aspects(categoryId, treeId),
        listId: env.SALSIFY_ONBOARDING_LIST_ID,
        inventory,
      };
    },
    offerResultsDeps: () => ({
      db,
      fulfillment: new FulfillmentClient(
        new EbayRestClient({ env: env.EBAY_ENV, getAccessToken: userToken }),
      ),
    }),
    offerDeps: () => ({
      db,
      negotiation: new NegotiationClient(
        new EbayRestClient({ env: env.EBAY_ENV, getAccessToken: userToken }),
      ),
    }),
    standingDeps: () => ({
      db,
      analytics: new AnalyticsClient(
        new EbayRestClient({ env: env.EBAY_ENV, getAccessToken: userToken }),
      ),
    }),
    discontinuedDeps: () => ({ db, inventory }),
    weeklyDeps: () => {
      const rest = new EbayRestClient({ env: env.EBAY_ENV, getAccessToken: userToken });
      const mail =
        env.MS_GRAPH_TENANT_ID &&
        env.MS_GRAPH_CLIENT_ID &&
        env.MS_GRAPH_CLIENT_SECRET &&
        env.MAIL_FROM
          ? new GraphMailer({
              tenantId: env.MS_GRAPH_TENANT_ID,
              clientId: env.MS_GRAPH_CLIENT_ID,
              clientSecret: env.MS_GRAPH_CLIENT_SECRET,
              sender: env.MAIL_FROM,
            })
          : null;
      return {
        db,
        fulfillment: new FulfillmentClient(rest),
        analytics: new AnalyticsClient(rest),
        send: mail ? (m) => mail.send(m) : null,
        baseUrl: env.APP_BASE_URL.replace(/\/$/, ''),
      };
    },
    competitorDeps: () => ({
      db,
      browse: new BrowseClient(
        new EbayRestClient({
          env: env.EBAY_ENV,
          getAccessToken: cachedApplicationToken(ebayOAuth()),
        }),
      ),
    }),
    returnsDeps: () => ({
      db,
      postOrder: new PostOrderClient(
        new EbayRestClient({ env: env.EBAY_ENV, getAccessToken: userToken, authScheme: 'IAF' }),
      ),
    }),
    performanceDeps: () => ({
      db,
      analytics: new AnalyticsClient(
        new EbayRestClient({ env: env.EBAY_ENV, getAccessToken: userToken }),
      ),
    }),
    refreshDeps: () => {
      const salsify = new SalsifyClient({
        orgId: requireEnv(env, 'SALSIFY_ORG_ID'),
        apiToken: requireEnv(env, 'SALSIFY_API_TOKEN'),
      });
      return {
        db,
        trading: new TradingClient({ env: env.EBAY_ENV, getAccessToken: userToken }),
        fulfillment: new FulfillmentClient(
          new EbayRestClient({ env: env.EBAY_ENV, getAccessToken: userToken }),
        ),
        salsify: {
          getProduct: (id) => salsify.getProduct(id),
          updateProduct: (id, props) => salsify.updateProduct(id, props),
        },
      };
    },
    updatesDeps: () => ({
      db,
      trading: new TradingClient({ env: env.EBAY_ENV, getAccessToken: userToken }),
    }),
    listingCheckDeps: () => {
      const taxonomy = new TaxonomyClient(
        new EbayRestClient({ env: env.EBAY_ENV, getAccessToken: userToken }),
      );
      return {
        db,
        trading: new TradingClient({ env: env.EBAY_ENV, getAccessToken: userToken }),
        // A listing in an eBay Motors category: its item specifics come from eBay Motors' tree.
        fetchAspects: async (categoryId: string) =>
          taxonomy.aspects(categoryId, (await categoryTreeOf(db, categoryId)) ?? undefined),
      };
    },
    backupConfig: () => ({
      databaseUrl: env.DATABASE_URL,
      dir: env.BACKUP_DIR,
      encryptionKey: requireEnv(env, 'TOKEN_ENCRYPTION_KEY'),
    }),
  };
}
