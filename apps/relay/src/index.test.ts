import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import worker, { type Env, type NoticeStore, type StoredNotice } from './index';

class MemoryKV implements NoticeStore {
  store = new Map<string, string>();
  async get(k: string) {
    return this.store.get(k) ?? null;
  }
  async put(k: string, v: string) {
    this.store.set(k, v);
  }
  async delete(k: string) {
    this.store.delete(k);
  }
  async list({ prefix = '', limit = 1000 }: { prefix?: string; limit?: number }) {
    const names = [...this.store.keys()].filter((k) => k.startsWith(prefix)).sort();
    return {
      keys: names.slice(0, limit).map((name) => ({ name })),
      list_complete: names.length <= limit,
    };
  }
}

const BASE = 'https://ebay-relay.example.workers.dev';
const PULL = 'p'.repeat(48);
let kv: MemoryKV;
let env: Env;

const call = (path: string, init?: RequestInit) =>
  worker.fetch(new Request(BASE + path, init), env);
const notice = (id: string, userId = 'u1') =>
  JSON.stringify({
    metadata: { topic: 'MARKETPLACE_ACCOUNT_DELETION' },
    notification: {
      notificationId: id,
      eventDate: '2026-12-15T00:00:00Z',
      data: { username: 'x', userId },
    },
  });

beforeEach(() => {
  kv = new MemoryKV();
  env = {
    NOTICES: kv,
    APP_URL: 'http://10.0.10.106:8022',
    RELAY_PULL_TOKEN: PULL,
    EBAY_DELETION_VERIFICATION_TOKEN: 'verification_token_abcdefghijklmnopqrstuvwxyz',
  };
});

describe('account deletion challenge', () => {
  it('hashes code + token + the endpoint URL without its query string', async () => {
    const res = await call('/ebay/account-deletion?challenge_code=abc123');
    const expected = createHash('sha256')
      .update('abc123' + env.EBAY_DELETION_VERIFICATION_TOKEN + `${BASE}/ebay/account-deletion`)
      .digest('hex');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ challengeResponse: expected });
  });

  it('rejects a missing challenge code', async () => {
    expect((await call('/ebay/account-deletion')).status).toBe(400);
  });
});

describe('deletion notices', () => {
  const post = (body: string, signature: string | null = 'c2ln') =>
    call('/ebay/account-deletion', {
      method: 'POST',
      body,
      headers: signature ? { 'X-EBAY-SIGNATURE': signature } : {},
    });

  it('stores a notice with its signature, idempotently per notificationId', async () => {
    expect((await post(notice('n-1'))).status).toBe(204);
    expect((await post(notice('n-1'))).status).toBe(204);
    expect(kv.store.size).toBe(1);
    const stored = JSON.parse(kv.store.get('notice:n-1')!) as StoredNotice;
    expect(stored).toMatchObject({ id: 'n-1', signature: 'c2ln', body: notice('n-1') });
  });

  it('rejects unsigned, malformed and oversized posts without storing them', async () => {
    expect((await post(notice('n-2'), null)).status).toBe(412);
    expect((await post('not json')).status).toBe(400);
    expect((await post(JSON.stringify({ notification: { notificationId: '../x' } }))).status).toBe(
      400,
    );
    expect((await post(notice('n-3').padEnd(20_000, ' '))).status).toBe(413);
    expect(kv.store.size).toBe(0);
  });

  it('lets the server pull and acknowledge notices with the bearer token only', async () => {
    await post(notice('n-1'));
    await post(notice('n-2'));

    expect((await call('/notices')).status).toBe(401);
    expect((await call('/notices', { headers: { Authorization: 'Bearer wrong' } })).status).toBe(
      401,
    );

    const auth = { Authorization: `Bearer ${PULL}` };
    const list = (await (await call('/notices', { headers: auth })).json()) as {
      notices: StoredNotice[];
      more: boolean;
    };
    expect(list.notices.map((n) => n.id)).toEqual(['n-1', 'n-2']);
    expect(list.more).toBe(false);

    const ack = await call('/notices/ack', {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ ids: ['n-1'] }),
    });
    expect(await ack.json()).toEqual({ deleted: 1 });
    expect([...kv.store.keys()]).toEqual(['notice:n-2']);
  });

  it('refuses all pulls when the configured token is missing or too short', async () => {
    env.RELAY_PULL_TOKEN = 'short';
    expect((await call('/notices', { headers: { Authorization: 'Bearer short' } })).status).toBe(
      401,
    );
  });
});

describe('OAuth callback forwarding', () => {
  it('forwards only OAuth parameters to the fixed LAN URL', async () => {
    const res = await call(
      '/ebay/callback?code=v%5E1.1%23abc&state=st8&expires_in=299&evil=https://x.test',
    );
    expect(res.status).toBe(302);
    const loc = new URL(res.headers.get('location')!);
    expect(loc.origin + loc.pathname).toBe('http://10.0.10.106:8022/api/ebay/callback');
    expect(Object.fromEntries(loc.searchParams)).toEqual({
      code: 'v^1.1#abc',
      state: 'st8',
      expires_in: '299',
    });
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
  });
});

it('returns 404 for anything else', async () => {
  expect((await call('/')).status).toBe(404);
  expect((await call('/ebay/account-deletion', { method: 'PUT' })).status).toBe(404);
});
