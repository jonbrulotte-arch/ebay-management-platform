import type { InventoryReader, SiteStock } from '@emp/onboarding';

/** The warehouse inventory database (MySQL `current_inventory`), read-only. */

export interface InventoryDbConfig {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
}

/** MANGO_DB_* settings, or null when MANGO_DB_HOST is not set (inventory is then not used). */
export function inventoryConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): InventoryDbConfig | null {
  const host = env.MANGO_DB_HOST?.trim();
  if (!host) return null;
  return {
    host,
    port: Number(env.MANGO_DB_PORT) || 3306,
    user: env.MANGO_DB_USER ?? '',
    password: env.MANGO_DB_PASSWORD ?? '',
    database: env.MANGO_DB_NAME?.trim() || 'product_management',
  };
}

type Pool = {
  query(sql: string, values: unknown[]): Promise<[unknown, unknown]>;
  end(): Promise<void>;
};

/** Reads `current_inventory` over a small, lazily opened MySQL pool. */
export function mysqlInventory(config: InventoryDbConfig): InventoryReader & {
  close(): Promise<void>;
} {
  let pool: Promise<Pool> | null = null;
  const getPool = () =>
    (pool ??= import('mysql2/promise').then(
      (m) =>
        m.createPool({
          ...config,
          connectionLimit: 2,
          connectTimeout: 10_000,
          // Numbers come back as numbers, not strings.
          decimalNumbers: true,
        }) as unknown as Pool,
    ));
  return {
    async stockBySite(productNumbers, sites) {
      const out = new Map<string, SiteStock[]>();
      const ids = [...new Set(productNumbers.map((p) => p.trim()).filter(Boolean))];
      const cols = sites.filter((s) => /^\d{1,2}$/.test(s));
      if (!ids.length || !cols.length) return out;
      const select = cols.map((s) => `quantitysite${s}, allocatedsite${s}`).join(', ');
      const [rows] = await (
        await getPool()
      ).query(
        `SELECT product_number, ${select} FROM current_inventory WHERE product_number IN (?)`,
        [ids],
      );
      for (const r of rows as Record<string, unknown>[]) {
        const key = String(r.product_number ?? '')
          .trim()
          .toUpperCase();
        if (!key) continue;
        out.set(
          key,
          cols.map((site) => ({
            site,
            available:
              (Number(r[`quantitysite${site}`]) || 0) - (Number(r[`allocatedsite${site}`]) || 0),
          })),
        );
      }
      return out;
    },
    async close() {
      if (pool) await (await pool).end();
      pool = null;
    },
  };
}
