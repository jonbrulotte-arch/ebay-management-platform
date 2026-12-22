/**
 * End-to-end job test against a real Postgres (set TEST_DATABASE_URL; skipped otherwise).
 * Salsify and eBay are faked at the HTTP layer.
 */
import { createSign, generateKeyPairSync, randomBytes } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { loadEnv } from '@emp/config';
import { createDb, DbTokenStore, ebayListing, reconciliationIssue, salsifyProduct } from '@emp/db';
import { runMigrations } from '@emp/db/migrate';
import {
  EbayRestClient,
  FinancesClient,
  FulfillmentClient,
  RelayClient,
  TradingClient,
} from '@emp/ebay';
import { GraphMailer } from '@emp/mail';
import {
  archivePayoutReports,
  payoutFile,
  payoutLog,
  savePayoutReportSettings,
  sendPayoutReports,
} from '@emp/payouts';
import relayWorker, { type Env as RelayEnv } from '../../../relay/src/index';
import { auditEvent, accountDeletionNotice, ebayConnection } from '@emp/db';
import { pullDeletionNotices } from './pullDeletionNotices';
import { SalsifyClient } from '@emp/salsify';
import type { Context } from '../context';
import { runReconciliation } from './reconcile';
import { syncEbayListings } from './syncEbayListings';
import { syncSalsifyProducts } from './syncSalsify';

const url = process.env.TEST_DATABASE_URL;

const products = [
  {
    'salsify:id': 'A',
    'Part Number': 'A',
    'eBay ID': '1',
    'eBay Status': 'Active',
    'eBay Item Title': 'Item A',
  },
  { 'salsify:id': 'B', 'Part Number': 'B', 'eBay ID': '2', 'eBay Status': 'Active' }, // not live
  { 'salsify:id': 'C', 'Part Number': 'C', 'eBay Status': 'Inactive' }, // live by SKU, no eBay ID
];

const tradingXml = (
  items: { id: string; sku: string; title: string }[],
) => `<GetMyeBaySellingResponse>
  <Ack>Success</Ack><ActiveList><ItemArray>${items
    .map(
      (i) => `<Item><ItemID>${i.id}</ItemID><SKU>${i.sku}</SKU><Title>${i.title}</Title>
      <SellingStatus><CurrentPrice currencyID="USD">9.99</CurrentPrice></SellingStatus>
      <QuantityAvailable>3</QuantityAvailable></Item>`,
    )
    .join(
      '',
    )}</ItemArray><PaginationResult><TotalNumberOfPages>1</TotalNumberOfPages></PaginationResult></ActiveList>
  </GetMyeBaySellingResponse>`;

describe.skipIf(!url)('worker jobs (integration)', () => {
  const { db, sql: client } = createDb(url ?? 'postgres://unused/x', { max: 2 });
  let liveItems = [
    { id: '1', sku: 'A', title: 'Item A' },
    { id: '3', sku: 'C', title: 'Item C' },
  ];

  const ctx: Context = {
    env: loadEnv({ DATABASE_URL: url ?? 'postgres://unused/x' }),
    db,
    close: async () => {},
    ebayOAuth: () => {
      throw new Error('eBay OAuth is not used in these tests');
    },
    backupConfig: () => {
      throw new Error('Backups are tested in packages/backup');
    },
    offerResultsDeps: () => {
      throw new Error('Offer results are tested in packages/offers');
    },
    offerDeps: () => {
      throw new Error('Offers are tested in packages/offers');
    },
    standingDeps: () => {
      throw new Error('Seller standing is tested in packages/insights');
    },
    weeklyDeps: () => {
      throw new Error('The weekly email is tested in packages/insights');
    },
    competitorDeps: () => {
      throw new Error('Competitor prices are tested in packages/insights');
    },
    returnsDeps: () => {
      throw new Error('Returns are tested in packages/insights');
    },
    discontinuedDeps: () => {
      throw new Error('Discontinued listings are tested in packages/insights');
    },
    performanceDeps: () => {
      throw new Error('Listing performance is tested in packages/insights');
    },
    updatesDeps: () => {
      throw new Error('not used');
    },
    refreshDeps: () => {
      throw new Error('Listing Refresh is tested in packages/updates');
    },
    listingCheckDeps: () => {
      throw new Error('Listing checks are tested in packages/insights');
    },
    onboardingDeps: () => {
      throw new Error('Onboarding is tested in packages/onboarding');
    },
    taxonomy: () => {
      throw new Error('Categories are tested in packages/onboarding');
    },
    salsify: () =>
      new SalsifyClient({
        orgId: 'o',
        apiToken: 't',
        fetch: vi.fn<typeof fetch>().mockResolvedValue(Response.json({ data: products, meta: {} })),
      }),
    trading: () =>
      new TradingClient({
        env: 'production',
        getAccessToken: async () => 'tok',
        fetch: vi
          .fn<typeof fetch>()
          .mockImplementation(async () => new Response(tradingXml(liveItems))),
      }),
    payoutDeps: () => {
      throw new Error('replaced below');
    },
    mailer: () => {
      throw new Error('replaced below');
    },
  };

  // Fake eBay Finances + Fulfillment and Microsoft Graph at the HTTP layer.
  const ebayFetch = vi.fn<typeof fetch>().mockImplementation(async (input) => {
    const u = new URL(String(input));
    const usd = (value: string) => ({ value, currency: 'USD' });
    const payout = (id: string, date: string, status = 'SUCCEEDED') => ({
      payoutId: id,
      payoutStatus: status,
      amount: usd('5.34'),
      payoutDate: date,
      payoutInstrument: { nickname: 'Bank', accountLastFourDigits: '1234' },
    });
    const payouts = [
      payout('P-NEW', '2026-12-08T10:00:00.000Z'),
      payout('P-PENDING', '2026-12-09T10:00:00.000Z', 'INITIATED'),
      payout('P-OLD', '2026-11-20T10:00:00.000Z'),
    ];
    if (u.pathname === '/sell/finances/v1/payout') return Response.json({ payouts });
    if (u.pathname.startsWith('/sell/finances/v1/payout/')) {
      return Response.json(payouts.find((p) => u.pathname.endsWith(p.payoutId)));
    }
    if (u.pathname === '/sell/finances/v1/transaction') {
      return Response.json({
        transactions: [
          {
            transactionId: 'T1',
            orderId: 'O-1',
            transactionType: 'SALE',
            bookingEntry: 'CREDIT',
            amount: usd('5.34'),
            transactionDate: '2026-12-01T18:00:00.000Z',
            orderLineItems: [
              {
                lineItemId: 'L1',
                marketplaceFees: [{ feeType: 'FINAL_VALUE_FEE', amount: usd('1.09') }],
              },
            ],
          },
        ],
      });
    }
    if (u.pathname === '/sell/fulfillment/v1/order') {
      return Response.json({
        orders: [
          {
            orderId: 'O-1',
            lineItems: [
              {
                lineItemId: 'L1',
                legacyItemId: '9',
                title: 'Socket',
                sku: 'S1',
                quantity: 1,
                lineItemCost: usd('6.43'),
              },
            ],
          },
        ],
      });
    }
    return new Response('not found', { status: 404 });
  });
  const sentMail: { to: string[]; subject: string; files: string[] }[] = [];
  const graphFetch = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
    if (String(input).includes('login.microsoftonline.com')) {
      return Response.json({ access_token: 'g', expires_in: 3600 });
    }
    const body = JSON.parse(String(init!.body));
    sentMail.push({
      to: body.message.toRecipients.map(
        (r: { emailAddress: { address: string } }) => r.emailAddress.address,
      ),
      subject: body.message.subject,
      files: body.message.attachments.map((a: { name: string }) => a.name),
    });
    return new Response(null, { status: 202 });
  });
  const payoutDeps = () => {
    const rest = new EbayRestClient({
      env: 'production',
      getAccessToken: async () => 'tok',
      fetch: ebayFetch,
    });
    return {
      db,
      finances: new FinancesClient(rest),
      fulfillment: new FulfillmentClient(rest),
      timeZone: 'America/Los_Angeles',
      now: () => new Date('2026-12-15T14:00:00Z'),
    };
  };
  const mailer = () =>
    new GraphMailer({
      tenantId: 't',
      clientId: 'c',
      clientSecret: 's',
      sender: 'reports@example.com',
      fetch: graphFetch,
    });
  ctx.payoutDeps = payoutDeps;
  ctx.mailer = mailer;

  beforeAll(async () => {
    await db.execute(
      sql`drop schema if exists public cascade; drop schema if exists drizzle cascade; create schema public;`,
    );
    await runMigrations(url!);
  });
  afterAll(() => client.end());

  it('syncs, reconciles and persists issues', async () => {
    expect(await syncSalsifyProducts(ctx)).toEqual({ count: 3 });
    expect(await syncSalsifyProducts(ctx)).toEqual({ count: 3 }); // idempotent upsert
    expect(await syncEbayListings(ctx)).toEqual({ active: 2 });

    const result = await runReconciliation(ctx);
    const stored = await db
      .select({ type: reconciliationIssue.type, salsifyId: reconciliationIssue.salsifyId })
      .from(reconciliationIssue)
      .where(eq(reconciliationIssue.runId, result.runId));

    expect(stored.map((i) => `${i.type}:${i.salsifyId}`).sort()).toEqual([
      'LIVE_NOT_ACTIVE_IN_SALSIFY:C',
      'MISSING_EBAY_ID:C',
      'SALSIFY_ACTIVE_NOT_LIVE:B',
    ]);
    expect((await db.select().from(salsifyProduct)).length).toBe(3);
  });

  it('marks listings that disappear from eBay as inactive', async () => {
    liveItems = [{ id: '1', sku: 'A', title: 'Item A' }];
    await syncEbayListings(ctx);
    const rows = await db.select().from(ebayListing);
    expect(Object.fromEntries(rows.map((r) => [r.itemId, r.active]))).toEqual({
      '1': true,
      '3': false,
    });
  });

  it('stores eBay tokens encrypted and reads them back', async () => {
    const key = randomBytes(32).toString('base64');
    const store = new DbTokenStore(db, key);
    const tokens = {
      accessToken: 'access-123',
      accessTokenExpiresAt: new Date('2026-12-15T02:00:00Z'),
      refreshToken: 'refresh-456',
      refreshTokenExpiresAt: new Date('2028-06-15T00:00:00Z'),
      scopes: ['https://api.ebay.com/oauth/api_scope'],
    };
    await store.save(tokens, { userId: 'u1', username: 'seller1' });
    await store.save({ ...tokens, accessToken: 'access-789' });
    expect(await store.load()).toEqual({ ...tokens, accessToken: 'access-789' });

    const [raw] = await db.execute<{ access_token_enc: string; ebay_username: string }>(
      sql`select access_token_enc, ebay_username from ebay_connection`,
    );
    expect(raw!.access_token_enc).not.toContain('access-789');
    expect(raw!.ebay_username).toBe('seller1');
  });

  it('relay → server: verifies relayed deletion notices, deletes data, acks, rejects forgeries', async () => {
    // A real relay Worker instance with in-memory KV, called over its HTTP interface.
    const store = new Map<string, string>();
    const kv = {
      get: async (k: string) => store.get(k) ?? null,
      put: async (k: string, v: string) => void store.set(k, v),
      delete: async (k: string) => void store.delete(k),
      list: async ({ prefix = '' }: { prefix?: string }) => ({
        keys: [...store.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })),
        list_complete: true,
      }),
    };
    const relayEnv = {
      NOTICES: kv,
      APP_URL: 'http://10.0.10.106:8022',
      RELAY_PULL_TOKEN: 'r'.repeat(40),
      EBAY_DELETION_VERIFICATION_TOKEN: 'v'.repeat(40),
    } satisfies RelayEnv;
    const relayFetch: typeof fetch = async (input, init) =>
      relayWorker.fetch(new Request(input as string | URL, init), relayEnv);

    // eBay's signing key (the server fetches the public half by kid).
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const pem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const postNotice = async (id: string, userId: string, signWith = privateKey) => {
      const body = JSON.stringify({
        notification: {
          notificationId: id,
          eventDate: '2026-12-15T00:00:00Z',
          data: { username: 'x', userId },
        },
      });
      const signature = createSign('SHA1').update(body).end().sign(signWith).toString('base64');
      const header = Buffer.from(
        JSON.stringify({ alg: 'ECDSA', kid: 'k1', signature, digest: 'SHA1' }),
      ).toString('base64');
      const res = await relayFetch('https://relay.test/ebay/account-deletion', {
        method: 'POST',
        body,
        headers: { 'X-EBAY-SIGNATURE': header },
      });
      expect(res.status).toBe(204);
    };

    // The connected seller is u1 (saved by the token-store test above).
    await postNotice('n-valid', 'u1');
    await postNotice(
      'n-forged',
      'u1',
      generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey,
    );

    const result = await pullDeletionNotices(ctx, {
      relay: new RelayClient('https://relay.test', 'r'.repeat(40), relayFetch),
      getPublicKey: async () => pem,
    });

    expect(result).toEqual({ processed: 1, rejected: 1, skipped: false });
    expect(store.size).toBe(0); // both acknowledged on the relay
    expect(await db.select().from(ebayConnection)).toEqual([]); // seller data deleted
    const notices = await db.select().from(accountDeletionNotice);
    expect(notices.map((n) => [n.notificationId, n.ebayUserId, !!n.processedAt])).toEqual([
      ['n-valid', 'u1', true],
    ]);
    const audits = (await db.select().from(auditEvent)).map((a) => `${a.action}:${a.target}`);
    expect(audits).toContain('ebay.account_deletion:u1');
    expect(audits).toContain('ebay.account_deletion_rejected:n-forged');

    // A redelivery of the same notice is a no-op.
    await postNotice('n-valid', 'u1');
    expect(
      await pullDeletionNotices(ctx, {
        relay: new RelayClient('https://relay.test', 'r'.repeat(40), relayFetch),
        getPublicKey: async () => pem,
      }),
    ).toEqual({ processed: 1, rejected: 0, skipped: false });
    expect((await db.select().from(accountDeletionNotice)).length).toBe(1);
  });

  it('skips cleanly when the relay is not configured', async () => {
    expect(await pullDeletionNotices(ctx)).toEqual({ processed: 0, rejected: 0, skipped: true });
  });

  it('payout report: sends unsent completed payouts once, skips pending ones, records them', async () => {
    await new DbTokenStore(db, randomBytes(32).toString('base64')).save(
      {
        accessToken: 'a',
        accessTokenExpiresAt: new Date('2030-01-01'),
        refreshToken: 'r',
        refreshTokenExpiresAt: new Date('2030-01-01'),
        scopes: [],
      },
      { userId: 'u1', username: 'rakdistribution' },
    );
    const deps = { ...payoutDeps(), mailer: mailer() };

    expect((await sendPayoutReports(deps, { trigger: 'schedule' })).status).toBe('no-recipients');
    await savePayoutReportSettings(db, { enabled: true, recipients: ['books@example.com'] });

    // First run: only the last 8 days, only SUCCEEDED.
    const first = await sendPayoutReports(deps, { trigger: 'schedule' });
    expect(first.status).toBe('sent');
    expect(first.reports.map((r) => r.payout.payoutId)).toEqual(['P-NEW']);
    expect(sentMail.at(-1)).toEqual({
      to: ['books@example.com'],
      subject: 'eBay payout P-NEW: $5.34',
      files: ['Payout_P-NEW_20261215.csv'],
    });

    // Next week: P-NEW already sent; the lookback now reaches P-OLD.
    const second = await sendPayoutReports(deps, { trigger: 'schedule' });
    expect(second.reports.map((r) => r.payout.payoutId)).toEqual(['P-OLD']);
    const third = await sendPayoutReports(deps, { trigger: 'schedule' });
    expect(third.status).toBe('nothing-new');
    expect(sentMail.at(-1)!.subject).toBe('eBay payout report: no new payouts');

    // Manual resend works even though it was sent; disabled stops only the schedule.
    await savePayoutReportSettings(db, { enabled: false, recipients: ['books@example.com'] });
    expect((await sendPayoutReports(deps, { trigger: 'schedule' })).status).toBe('disabled');
    const manual = await sendPayoutReports(deps, { trigger: 'manual', payoutIds: ['P-NEW'] });
    expect(manual.status).toBe('sent');

    const rows = await db.execute<{ payout_id: string; trigger: string; row_count: number }>(
      sql`select payout_id, trigger, row_count from payout_report_sent order by payout_id`,
    );
    expect(rows.map((r) => `${r.payout_id}:${r.trigger}:${r.row_count}`)).toEqual([
      'P-NEW:manual:1',
      'P-OLD:schedule:1',
    ]);
  });

  it('payout log: archives completed payouts in the retention window and prunes older ones', async () => {
    const deps = payoutDeps();
    await db.execute(sql`delete from payout_report_file`);
    // 2 weeks back from 2026-12-15 reaches P-NEW (Dec 8) but not P-OLD (Nov 20).
    await savePayoutReportSettings(db, { retentionWeeks: 2 });
    const a = await archivePayoutReports(deps);
    expect(a).toMatchObject({ archived: ['P-NEW'], failed: [], pruned: 0, retentionWeeks: 2 });
    expect((await archivePayoutReports(deps)).archived).toEqual([]); // already stored

    await savePayoutReportSettings(db, { retentionWeeks: 12 });
    expect((await archivePayoutReports(deps)).archived).toEqual(['P-OLD']);
    const log = await payoutLog(db);
    expect(log.map((r) => r.payoutId)).toEqual(['P-NEW', 'P-OLD']);
    expect(log[0]).not.toHaveProperty('csv');
    expect(log[0]!.sentAt).toBeInstanceOf(Date);
    const file = await payoutFile(db, 'P-NEW');
    expect(file!.fileName).toBe('Payout_P-NEW_20261215.csv');
    expect(file!.csv.startsWith('\uFEFF')).toBe(true);

    // Shrinking the window prunes entries older than it.
    await savePayoutReportSettings(db, { retentionWeeks: 2 });
    expect((await archivePayoutReports(deps)).pruned).toBe(1);
    expect((await payoutLog(db)).map((r) => r.payoutId)).toEqual(['P-NEW']);
    // Settings are clamped and keep the other fields.
    expect(await savePayoutReportSettings(db, { retentionWeeks: 500 })).toMatchObject({
      retentionWeeks: 104,
      recipients: ['books@example.com'],
    });
  });
});
