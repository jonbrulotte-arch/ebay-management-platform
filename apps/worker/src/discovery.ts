/**
 * Phase 0 discovery: sync Salsify + eBay, reconcile, and write a report folder.
 *
 *   pnpm discovery                 # full run
 *   pnpm discovery --skip-ebay     # Salsify-only (category breakdown + field coverage)
 *   pnpm discovery --no-sync       # re-use data already in the database
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { categoryBreakdown, fieldCoverage, toCsv, type ReconciliationResult } from '@emp/core';
import { salsifyProduct } from '@emp/db';
import { runMigrations } from '@emp/db/migrate';
import { COVERAGE_FIELDS, normalizeProduct, type RawProduct } from '@emp/salsify';
import { createContext } from './context';
import { syncEbayListings } from './jobs/syncEbayListings';
import { runReconciliation } from './jobs/reconcile';
import { syncSalsifyProducts } from './jobs/syncSalsify';
import { log } from './log';

const { values: args } = parseArgs({
  options: {
    'skip-ebay': { type: 'boolean', default: false },
    'no-sync': { type: 'boolean', default: false },
    out: { type: 'string', default: 'out' },
  },
});

const ctx = createContext();
try {
  await runMigrations(ctx.env.DATABASE_URL);

  if (!args['no-sync']) {
    await syncSalsifyProducts(ctx);
    if (!args['skip-ebay']) await syncEbayListings(ctx);
  }

  const raws = (await ctx.db.select({ raw: salsifyProduct.raw }).from(salsifyProduct)).map(
    (r) => r.raw as RawProduct,
  );
  const products = raws.map(normalizeProduct);
  const ebayActive = products.filter((p) => (p.ebayStatus ?? '').toLowerCase() === 'active');
  const ebayActiveRaw = raws.filter(
    (r) => String(r['eBay Status'] ?? '').toLowerCase() === 'active',
  );

  const dir = join(args.out!, `discovery-${new Date().toISOString().slice(0, 10)}`);
  await mkdir(dir, { recursive: true });

  for (const depth of [1, 2, 3]) {
    await writeFile(
      join(dir, `jsp-category-depth${depth}-ebay-active.csv`),
      toCsv(categoryBreakdown(ebayActive, depth), ['path', 'products']),
    );
  }
  await writeFile(
    join(dir, 'jsp-category-depth1-all-products.csv'),
    toCsv(categoryBreakdown(products, 1), ['path', 'products']),
  );
  await writeFile(
    join(dir, 'field-coverage-ebay-active.csv'),
    toCsv(fieldCoverage(ebayActiveRaw, COVERAGE_FIELDS), ['field', 'present', 'total', 'pct']),
  );

  let recon: ReconciliationResult | undefined;
  if (!args['skip-ebay']) {
    recon = await runReconciliation(ctx);
    await writeFile(
      join(dir, 'reconciliation-issues.csv'),
      toCsv(
        recon.issues.map((i) => ({
          ...i,
          fixProperty: i.suggestedFix?.property ?? '',
          fixValue: i.suggestedFix?.value ?? '',
        })),
        ['type', 'severity', 'salsifyId', 'ebayItemId', 'detail', 'fixProperty', 'fixValue'],
      ),
    );
  }

  const top = categoryBreakdown(ebayActive, 1);
  const md = [
    `# Phase 0 discovery report (${new Date().toISOString()})`,
    '',
    `- Salsify products: **${products.length}**`,
    `- Salsify products with eBay Status = Active: **${ebayActive.length}**`,
    ...(recon
      ? [
          `- Live eBay listings: **${recon.summary.liveListings}**`,
          `- Matched by eBay ID: ${recon.summary.matchedByEbayId}; matched by SKU: ${recon.summary.matchedBySku}`,
          '',
          '## Reconciliation issues',
          '',
          '| Type | Count |',
          '|---|---|',
          ...Object.entries(recon.summary.issuesByType).map(([t, n]) => `| ${t} | ${n} |`),
        ]
      : ['- eBay: skipped']),
    '',
    '## JSP Category (top level, eBay-active products)',
    '',
    '| Category | Products |',
    '|---|---|',
    ...top.map((c) => `| ${c.path} | ${c.products} |`),
    '',
    'Detailed CSVs are in this folder.',
    '',
  ].join('\n');
  await writeFile(join(dir, 'summary.md'), md);
  log('info', 'discovery report written', { dir });
} finally {
  await ctx.close();
}
