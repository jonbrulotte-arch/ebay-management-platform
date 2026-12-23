import { ebayHosts, type EbayEnv } from './environment';

export class EbayApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body: string,
  ) {
    super(message);
    this.name = 'EbayApiError';
  }
}

export interface RestClientOptions {
  env: EbayEnv;
  getAccessToken: () => Promise<string>;
  fetch?: typeof fetch;
  marketplaceId?: string;
  /** "IAF" for the Post-Order API, which wants `Authorization: IAF <token>`. */
  authScheme?: 'Bearer' | 'IAF';
  /** Wait between retries; overridable in tests. */
  sleep?: (ms: number) => Promise<void>;
}

/** Minimal client for eBay's REST APIs: bearer token, marketplace header, retry on 429/5xx. */
export class EbayRestClient {
  private readonly f: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  constructor(private readonly opts: RestClientOptions) {
    this.f = opts.fetch ?? fetch;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  async get<T>(host: 'api' | 'apiz', path: string, query: Record<string, string> = {}): Promise<T> {
    return (await this.request<T>('GET', host, path, query)) as T;
  }

  /** GET that also accepts 204 No Content (returned as null). */
  async getOptional<T>(
    host: 'api' | 'apiz',
    path: string,
    query: Record<string, string> = {},
  ): Promise<T | null> {
    return this.request<T>('GET', host, path, query);
  }

  /** POST a JSON body; 204 No Content comes back as null. */
  async post<T>(host: 'api' | 'apiz', path: string, body: unknown): Promise<T | null> {
    return this.request<T>('POST', host, path, {}, body);
  }

  private async request<T>(
    method: 'GET' | 'POST',
    host: 'api' | 'apiz',
    path: string,
    query: Record<string, string>,
    body?: unknown,
  ): Promise<T | null> {
    const url = new URL(path, ebayHosts(this.opts.env)[host]);
    for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
    for (let attempt = 0; ; attempt++) {
      const res = await this.f(url, {
        method,
        headers: {
          Authorization: `${this.opts.authScheme ?? 'Bearer'} ${await this.opts.getAccessToken()}`,
          Accept: 'application/json',
          'X-EBAY-C-MARKETPLACE-ID': this.opts.marketplaceId ?? 'EBAY_US',
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      if (res.status === 204) return null;
      if (res.ok) return (await res.json()) as T;
      const text = await res.text();
      if ((res.status === 429 || res.status >= 500) && attempt < 4) {
        await this.sleep(1000 * 2 ** attempt);
        continue;
      }
      throw new EbayApiError(
        `eBay ${method} ${url.pathname} failed (HTTP ${res.status}): ${text.slice(0, 300)}`,
        res.status,
        text,
      );
    }
  }
}

/** eBay's own messages from an error body ({ errors: [{ errorId, message }] }), else the error's. */
export function ebayErrorMessages(err: unknown): string[] {
  if (err instanceof EbayApiError) {
    try {
      const parsed = JSON.parse(err.body) as { errors?: { errorId?: number; message?: string }[] };
      const msgs = (parsed.errors ?? [])
        .map((e) => [e.errorId ? `[${e.errorId}]` : '', e.message ?? ''].join(' ').trim())
        .filter(Boolean);
      if (msgs.length) return msgs;
    } catch {
      // not JSON
    }
  }
  return [err instanceof Error ? err.message : String(err)];
}
