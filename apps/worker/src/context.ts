import { loadEnv, requireEnv, type Env } from '@emp/config';
import { createDb, DbTokenStore, type Db } from '@emp/db';
import { EbayOAuth, getUserAccessToken, TradingClient } from '@emp/ebay';
import { SalsifyClient } from '@emp/salsify';

export interface Context {
  env: Env;
  db: Db;
  close: () => Promise<void>;
  salsify: () => SalsifyClient;
  trading: () => TradingClient;
  ebayOAuth: () => EbayOAuth;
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
  return {
    env,
    db,
    close: () => sql.end(),
    salsify: () =>
      new SalsifyClient({
        orgId: requireEnv(env, 'SALSIFY_ORG_ID'),
        apiToken: requireEnv(env, 'SALSIFY_API_TOKEN'),
      }),
    ebayOAuth,
    trading: () => {
      const oauth = ebayOAuth();
      const store = new DbTokenStore(db, requireEnv(env, 'TOKEN_ENCRYPTION_KEY'));
      return new TradingClient({
        env: env.EBAY_ENV,
        getAccessToken: () => getUserAccessToken(store, oauth),
      });
    },
  };
}
