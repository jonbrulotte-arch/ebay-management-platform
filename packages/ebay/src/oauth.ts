import { ebayHosts, type EbayEnv, USER_SCOPES } from './environment';

export interface OAuthConfig {
  env: EbayEnv;
  clientId: string;
  clientSecret: string;
  /** eBay "RuName" (redirect URL name), not the redirect URL itself. */
  ruName: string;
  fetch?: typeof fetch;
}

export interface TokenSet {
  accessToken: string;
  accessTokenExpiresAt: Date;
  refreshToken: string;
  refreshTokenExpiresAt: Date;
  scopes: string[];
}

interface TokenResponse {
  access_token: string;
  expires_in: number;
  refresh_token?: string;
  refresh_token_expires_in?: number;
  token_type: string;
}

export class EbayOAuthError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body: string,
  ) {
    super(message);
    this.name = 'EbayOAuthError';
  }
}

export class EbayOAuth {
  private readonly f: typeof fetch;
  constructor(private readonly cfg: OAuthConfig) {
    this.f = cfg.fetch ?? fetch;
  }

  /** URL to send the seller to for consent. `state` must be verified on the callback (CSRF). */
  authorizeUrl(state: string, scopes: readonly string[] = USER_SCOPES): string {
    const qs = new URLSearchParams({
      client_id: this.cfg.clientId,
      redirect_uri: this.cfg.ruName,
      response_type: 'code',
      scope: scopes.join(' '),
      state,
    });
    return `${ebayHosts(this.cfg.env).auth}/oauth2/authorize?${qs.toString()}`;
  }

  private async tokenRequest(params: Record<string, string>): Promise<TokenResponse> {
    const basic = Buffer.from(`${this.cfg.clientId}:${this.cfg.clientSecret}`).toString('base64');
    const res = await this.f(`${ebayHosts(this.cfg.env).api}/identity/v1/oauth2/token`, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${basic}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams(params).toString(),
    });
    const text = await res.text();
    if (!res.ok) {
      throw new EbayOAuthError(`eBay token request failed: ${res.status}`, res.status, text);
    }
    return JSON.parse(text) as TokenResponse;
  }

  /** Exchange the authorization code from the consent callback for user tokens. */
  async exchangeCode(code: string, now = new Date()): Promise<TokenSet> {
    const t = await this.tokenRequest({
      grant_type: 'authorization_code',
      code,
      redirect_uri: this.cfg.ruName,
    });
    if (!t.refresh_token || !t.refresh_token_expires_in) {
      throw new EbayOAuthError('eBay did not return a refresh token', 200, '');
    }
    return {
      accessToken: t.access_token,
      accessTokenExpiresAt: new Date(now.getTime() + t.expires_in * 1000),
      refreshToken: t.refresh_token,
      refreshTokenExpiresAt: new Date(now.getTime() + t.refresh_token_expires_in * 1000),
      scopes: [...USER_SCOPES],
    };
  }

  /** Mint a new access token (~2h) from the long-lived refresh token. */
  async refresh(
    refreshToken: string,
    scopes: readonly string[] = USER_SCOPES,
    now = new Date(),
  ): Promise<{ accessToken: string; accessTokenExpiresAt: Date }> {
    const t = await this.tokenRequest({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      scope: scopes.join(' '),
    });
    return {
      accessToken: t.access_token,
      accessTokenExpiresAt: new Date(now.getTime() + t.expires_in * 1000),
    };
  }

  /** Application (client-credentials) token, used for e.g. the Notification public-key lookup. */
  async applicationToken(now = new Date()): Promise<{ accessToken: string; expiresAt: Date }> {
    const t = await this.tokenRequest({
      grant_type: 'client_credentials',
      scope: 'https://api.ebay.com/oauth/api_scope',
    });
    return {
      accessToken: t.access_token,
      expiresAt: new Date(now.getTime() + t.expires_in * 1000),
    };
  }
}

/** Anything that can persist the seller's token set (implemented by @emp/db). */
export interface TokenStore {
  load(): Promise<TokenSet | null>;
  save(tokens: TokenSet): Promise<void>;
}

/**
 * Return a usable user access token, refreshing (and persisting) it when it expires within
 * `skewMs`. Throws if the seller has never connected or the refresh token has expired.
 */
export async function getUserAccessToken(
  store: TokenStore,
  oauth: EbayOAuth,
  now = new Date(),
  skewMs = 5 * 60 * 1000,
): Promise<string> {
  const tokens = await store.load();
  if (!tokens)
    throw new Error('eBay account not connected. Open the web app and click "Connect eBay".');
  if (tokens.refreshTokenExpiresAt.getTime() <= now.getTime()) {
    throw new Error('eBay refresh token expired. Reconnect eBay in the web app.');
  }
  if (tokens.accessTokenExpiresAt.getTime() - skewMs > now.getTime()) return tokens.accessToken;
  const fresh = await oauth.refresh(tokens.refreshToken, tokens.scopes, now);
  await store.save({ ...tokens, ...fresh });
  return fresh.accessToken;
}
