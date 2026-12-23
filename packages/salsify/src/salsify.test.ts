import { describe, expect, it, vi } from 'vitest';
import { SalsifyClient, SalsifyError } from './client';
import { normalizeProduct, pickLocale } from './normalize';

// Trimmed from a real product in the org (December 2026).
const RAW = {
  'salsify:id': '00028-S-KH',
  'salsify:updated_at': '2026-12-12T18:57:06.765Z',
  'salsify:version': 5726,
  'Part Number': '00028-S-KH',
  'Item Name': { 'en-US': 'Tire Inner Liner Scraper', 'fr-CA': 'Grattoir' },
  'JSP Category': [
    'Automotive Tools|Tire Shop|Tire Repair',
    'Automotive Tools|Wheel and Tire Service',
  ],
  'Inventory Status': 'Active',
  'eBay ID': '168843133914',
  'eBay Status': 'Active',
  'eBay Item Title': 'Steelman Professional Tire Inner Liner Scraper Patch Repair Tool 00028-S-KH',
};

describe('normalizeProduct', () => {
  it('extracts the platform fields', () => {
    expect(normalizeProduct(RAW)).toEqual({
      salsifyId: '00028-S-KH',
      partNumber: '00028-S-KH',
      ebayId: '168843133914',
      ebayStatus: 'Active',
      ebayItemTitle: 'Steelman Professional Tire Inner Liner Scraper Patch Repair Tool 00028-S-KH',
      ebayCategoryNumber: null,
      inventoryStatuses: ['Active'],
      jspCategories: [
        'Automotive Tools|Tire Shop|Tire Repair',
        'Automotive Tools|Wheel and Tire Service',
      ],
      updatedAt: '2026-12-12T18:57:06.765Z',
    });
  });

  it('accepts a single-valued JSP Category', () => {
    expect(normalizeProduct({ ...RAW, 'JSP Category': 'Hand Tools|Pliers' }).jspCategories).toEqual(
      ['Hand Tools|Pliers'],
    );
  });

  it('picks a locale from localized values', () => {
    expect(pickLocale(RAW['Item Name'])).toBe('Tire Inner Liner Scraper');
    expect(pickLocale(RAW['Item Name'], 'es-MX')).toBeNull();
    expect(pickLocale('plain')).toBe('plain');
  });
});

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers });

describe('SalsifyClient', () => {
  it('follows meta.cursor until a short page', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        json({ data: [{ 'salsify:id': '1' }, { 'salsify:id': '2' }], meta: { cursor: 'c1' } }),
      )
      .mockResolvedValueOnce(json({ data: [{ 'salsify:id': '3' }], meta: { cursor: 'c2' } }));
    const client = new SalsifyClient({ orgId: 'org1', apiToken: 'tok', fetch: fetchMock });

    const all = await client.listAllProducts({ perPage: 2, filter: "='eBay Status':'Active'" });

    expect(all.map((p) => p['salsify:id'])).toEqual(['1', '2', '3']);
    const [firstUrl, init] = fetchMock.mock.calls[0]!;
    expect(String(firstUrl)).toContain('/api/v1/orgs/org1/products?');
    expect(String(firstUrl)).toContain('filter=%3D%27eBay+Status%27%3A%27Active%27');
    expect((init!.headers as Record<string, string>).Authorization).toBe('Bearer tok');
    expect(String(fetchMock.mock.calls[1]![0])).toContain('cursor=c1');
  });

  it('retries 429 using Retry-After, then surfaces other errors', async () => {
    const sleep = vi.fn(async () => {});
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json({}, 429, { 'retry-after': '2' }))
      .mockResolvedValueOnce(json({ 'salsify:id': 'X' }))
      .mockResolvedValueOnce(json({ error: 'nope' }, 404));
    const client = new SalsifyClient({ orgId: 'o', apiToken: 't', fetch: fetchMock, sleep });

    expect(await client.getProduct('X')).toEqual({ 'salsify:id': 'X' });
    expect(sleep).toHaveBeenCalledWith(2000);
    await expect(client.getProduct('Y')).rejects.toBeInstanceOf(SalsifyError);
  });

  it('updates only the given properties', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 204 }));
    const client = new SalsifyClient({ orgId: 'o', apiToken: 't', fetch: fetchMock });
    await client.updateProduct('00028-S', { 'eBay Status': 'Active' });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toMatch(/\/products\/00028-S$/);
    expect(init!.method).toBe('PUT');
    expect(JSON.parse(String(init!.body))).toEqual({ 'eBay Status': 'Active' });
  });
});
