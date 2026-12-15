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
import { RelayClient, TradingClient } from '@emp/ebay';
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
  };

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
});
