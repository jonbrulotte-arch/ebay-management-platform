import 'server-only';
import { loadEnv, requireEnv } from '@emp/config';
import { createDb, DbTokenStore } from '@emp/db';
import { EbayOAuth } from '@emp/ebay';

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
