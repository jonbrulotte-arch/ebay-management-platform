import { describe, expect, it, vi } from 'vitest';
import { EbayOAuth, getUserAccessToken, type TokenSet, type TokenStore } from './oauth';

const cfg = {
  env: 'production' as const,
  clientId: 'cid',
  clientSecret: 'secret',
  ruName: 'My-RuName',
};

describe('EbayOAuth', () => {
  it('builds the consent URL with RuName, scopes and state', () => {
    const url = new URL(new EbayOAuth(cfg).authorizeUrl('st8'));
    expect(url.origin + url.pathname).toBe('https://auth.ebay.com/oauth2/authorize');
    expect(url.searchParams.get('redirect_uri')).toBe('My-RuName');
    expect(url.searchParams.get('state')).toBe('st8');
    expect(url.searchParams.get('scope')).toContain('sell.finances');
  });

  it('exchanges a code using Basic auth and computes expiries', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        access_token: 'at',
        expires_in: 7200,
        refresh_token: 'rt',
        refresh_token_expires_in: 47304000,
        token_type: 'User Access Token',
      }),
    );
    const now = new Date('2026-12-15T00:00:00Z');
    const t = await new EbayOAuth({ ...cfg, fetch: fetchMock }).exchangeCode('the-code', now);

    expect(t.accessTokenExpiresAt.toISOString()).toBe('2026-12-15T02:00:00.000Z');
    expect(t.refreshTokenExpiresAt.getTime() - now.getTime()).toBe(47304000 * 1000);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe('https://api.ebay.com/identity/v1/oauth2/token');
    expect((init!.headers as Record<string, string>).Authorization).toBe(
      `Basic ${Buffer.from('cid:secret').toString('base64')}`,
    );
    expect(String(init!.body)).toContain('grant_type=authorization_code');
    expect(String(init!.body)).toContain('code=the-code');
  });
});

describe('getUserAccessToken', () => {
  const base: TokenSet = {
    accessToken: 'old',
    accessTokenExpiresAt: new Date('2026-12-15T01:00:00Z'),
    refreshToken: 'rt',
    refreshTokenExpiresAt: new Date('2028-06-01T00:00:00Z'),
    scopes: ['s'],
  };
  const memoryStore = (t: TokenSet | null) => {
    const store: TokenStore & { current: TokenSet | null } = {
      current: t,
      load: async () => store.current,
      save: async (n) => {
        store.current = n;
      },
    };
    return store;
  };

  it('returns the stored token while it is fresh', async () => {
    const oauth = new EbayOAuth({ ...cfg, fetch: vi.fn() });
    const token = await getUserAccessToken(
      memoryStore(base),
      oauth,
      new Date('2026-12-15T00:00:00Z'),
    );
    expect(token).toBe('old');
  });

  it('refreshes and persists a token that is about to expire', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ access_token: 'new', expires_in: 7200, token_type: 'x' }));
    const store = memoryStore(base);
    const token = await getUserAccessToken(
      store,
      new EbayOAuth({ ...cfg, fetch: fetchMock }),
      new Date('2026-12-15T00:58:00Z'),
    );
    expect(token).toBe('new');
    expect(store.current!.accessToken).toBe('new');
    expect(store.current!.refreshToken).toBe('rt');
  });

  it('explains what to do when not connected or the refresh token expired', async () => {
    const oauth = new EbayOAuth({ ...cfg, fetch: vi.fn() });
    await expect(getUserAccessToken(memoryStore(null), oauth)).rejects.toThrow(/not connected/);
    await expect(
      getUserAccessToken(memoryStore(base), oauth, new Date('2029-01-01T00:00:00Z')),
    ).rejects.toThrow(/Reconnect/);
  });
});
