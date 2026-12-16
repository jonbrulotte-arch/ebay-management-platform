import { z } from 'zod';

const optional = z
  .string()
  .optional()
  .transform((v) => (v === '' ? undefined : v));

export const envSchema = z.object({
  DATABASE_URL: z.string().url(),
  APP_BASE_URL: z.string().url().default('http://localhost:3000'),
  TOKEN_ENCRYPTION_KEY: optional,

  EBAY_ENV: z.enum(['production', 'sandbox']).default('production'),
  EBAY_CLIENT_ID: optional,
  EBAY_CLIENT_SECRET: optional,
  EBAY_RU_NAME: optional,
  EBAY_DELETION_VERIFICATION_TOKEN: optional,
  /** Cloudflare relay Worker (apps/relay), e.g. https://ebay-relay.<account>.workers.dev */
  EBAY_RELAY_URL: optional.pipe(z.string().url().optional()),
  /** Bearer token the server uses to collect notices from the relay (same as the Worker secret). */
  EBAY_RELAY_TOKEN: optional,

  SALSIFY_ORG_ID: optional,
  SALSIFY_API_TOKEN: optional,
  SALSIFY_ONBOARDING_LIST_ID: optional,

  /** Microsoft Graph app registration (Entra ID) used to send report email. */
  MS_GRAPH_TENANT_ID: optional,
  MS_GRAPH_CLIENT_ID: optional,
  MS_GRAPH_CLIENT_SECRET: optional,
  /** Mailbox the reports are sent from, e.g. reports@example.com. */
  MAIL_FROM: optional,
  /** Time zone for dates inside payout reports (eBay's own export uses Pacific time). */
  PAYOUT_REPORT_TIME_ZONE: z.string().default('America/Los_Angeles'),

  /** Folder for encrypted database backups (the `backups` volume in Docker). */
  BACKUP_DIR: z.string().default('./backups'),
});

export type Env = z.infer<typeof envSchema>;

let cached: Env | undefined;

/** Parse and cache process.env. Throws a readable error listing every invalid variable. */
export function loadEnv(source: Record<string, string | undefined> = process.env): Env {
  if (cached && source === process.env) return cached;
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`);
    throw new Error(`Invalid environment configuration:\n${lines.join('\n')}`);
  }
  if (source === process.env) cached = parsed.data;
  return parsed.data;
}

/** Narrow an optional env var to a string, failing with a clear message when it is missing. */
export function requireEnv<K extends keyof Env>(env: Env, key: K): NonNullable<Env[K]> {
  const value = env[key];
  if (value === undefined || value === null || value === '') {
    throw new Error(`Missing required environment variable ${String(key)} (see .env.example)`);
  }
  return value as NonNullable<Env[K]>;
}
