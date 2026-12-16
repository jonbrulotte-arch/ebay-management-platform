import { sql } from 'drizzle-orm';
import { salsifyProduct } from '@emp/db';
import { F } from '@emp/salsify';
import type { Context } from '../context';
import { log } from '../log';

/** Pull every Salsify product (optionally filtered) and upsert its raw JSON. */
export async function syncSalsifyProducts(ctx: Context, opts: { filter?: string } = {}) {
  const client = ctx.salsify();
  let count = 0;
  for await (const page of client.iterateProducts({ filter: opts.filter, perPage: 100 })) {
    const rows = page.map((raw) => ({
      salsifyId: String(raw[F.id]),
      version: typeof raw[F.version] === 'number' ? (raw[F.version] as number) : null,
      salsifyUpdatedAt: raw[F.updatedAt] ? new Date(String(raw[F.updatedAt])) : null,
      raw,
      fetchedAt: new Date(),
    }));
    await ctx.db
      .insert(salsifyProduct)
      .values(rows)
      .onConflictDoUpdate({
        target: salsifyProduct.salsifyId,
        set: {
          version: sql`excluded.version`,
          salsifyUpdatedAt: sql`excluded.salsify_updated_at`,
          raw: sql`excluded.raw`,
          fetchedAt: sql`excluded.fetched_at`,
        },
      });
    count += rows.length;
    if (count % 1000 < rows.length) log('info', 'salsify sync progress', { count });
  }
  log('info', 'salsify sync done', { count });
  return { count };
}
