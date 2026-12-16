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
    const url = new URL(path, ebayHosts(this.opts.env)[host]);
    for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
    for (let attempt = 0; ; attempt++) {
      const res = await this.f(url, {
        headers: {
          Authorization: `Bearer ${await this.opts.getAccessToken()}`,
          Accept: 'application/json',
          'X-EBAY-C-MARKETPLACE-ID': this.opts.marketplaceId ?? 'EBAY_US',
        },
      });
      if (res.ok) return (await res.json()) as T;
      const body = await res.text();
      if ((res.status === 429 || res.status >= 500) && attempt < 4) {
        await this.sleep(1000 * 2 ** attempt);
        continue;
      }
      throw new EbayApiError(
        `eBay GET ${url.pathname} failed (HTTP ${res.status}): ${body.slice(0, 300)}`,
        res.status,
        body,
      );
    }
  }
}
