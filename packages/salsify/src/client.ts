import type { RawProduct } from './normalize';

export interface SalsifyClientOptions {
  orgId: string;
  apiToken: string;
  baseUrl?: string;
  fetch?: typeof fetch;
  /** Max retries for 429/5xx. */
  maxRetries?: number;
  sleep?: (ms: number) => Promise<void>;
}

export class SalsifyError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body: string,
  ) {
    super(message);
    this.name = 'SalsifyError';
  }
}

interface ProductPage {
  data: RawProduct[];
  meta?: { cursor?: string | null; total_entries?: number | string; per_page?: number | string };
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class SalsifyClient {
  private readonly base: string;
  private readonly f: typeof fetch;
  private readonly maxRetries: number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly opts: SalsifyClientOptions) {
    this.base = `${opts.baseUrl ?? 'https://app.salsify.com/api/v1'}/orgs/${encodeURIComponent(opts.orgId)}`;
    this.f = opts.fetch ?? fetch;
    this.maxRetries = opts.maxRetries ?? 4;
    this.sleep = opts.sleep ?? defaultSleep;
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      const res = await this.f(`${this.base}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${this.opts.apiToken}`,
          Accept: 'application/json',
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (res.ok) {
        const text = await res.text();
        return (text ? JSON.parse(text) : {}) as T;
      }
      const retryable = res.status === 429 || res.status >= 500;
      if (retryable && attempt < this.maxRetries) {
        const retryAfter = Number(res.headers.get('retry-after'));
        await this.sleep(
          Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 500 * 2 ** attempt,
        );
        continue;
      }
      const text = await res.text();
      throw new SalsifyError(`Salsify ${method} ${path} failed: ${res.status}`, res.status, text);
    }
  }

  getProduct(productId: string): Promise<RawProduct> {
    return this.request('GET', `/products/${encodeURIComponent(productId)}`);
  }

  /** Update properties on one product. Only the properties given are changed. */
  updateProduct(productId: string, properties: Record<string, unknown>): Promise<unknown> {
    return this.request('PUT', `/products/${encodeURIComponent(productId)}`, properties);
  }

  /** Fetch a list's definition (smart lists carry their filter criteria). */
  getList(listId: string): Promise<Record<string, unknown>> {
    return this.request('GET', `/lists/${encodeURIComponent(listId)}`);
  }

  /**
   * Iterate all products matching an optional Salsify filter expression, page by page.
   * Uses the cursor in `meta.cursor` when the API returns one, falling back to page numbers.
   */
  async *iterateProducts(
    opts: { filter?: string; perPage?: number } = {},
  ): AsyncGenerator<RawProduct[], void, void> {
    const perPage = opts.perPage ?? 100;
    let cursor: string | undefined;
    let page = 1;
    const seenCursors = new Set<string>();
    for (;;) {
      const qs = new URLSearchParams({ per_page: String(perPage) });
      if (opts.filter) qs.set('filter', opts.filter);
      if (cursor) qs.set('cursor', cursor);
      else qs.set('page', String(page));
      const res = await this.request<ProductPage>('GET', `/products?${qs.toString()}`);
      const data = res.data ?? [];
      if (data.length) yield data;
      if (data.length < perPage) return;
      const next = res.meta?.cursor ?? undefined;
      if (next) {
        if (seenCursors.has(next)) return;
        seenCursors.add(next);
        cursor = next;
      } else {
        page++;
      }
    }
  }

  async listAllProducts(opts: { filter?: string; perPage?: number } = {}): Promise<RawProduct[]> {
    const all: RawProduct[] = [];
    for await (const page of this.iterateProducts(opts)) all.push(...page);
    return all;
  }
}
