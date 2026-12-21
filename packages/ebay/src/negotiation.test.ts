import { describe, expect, it, vi } from 'vitest';
import { NegotiationClient } from './negotiation';
import { ebayErrorMessages, EbayApiError, EbayRestClient } from './rest';

const client = (fetchMock: typeof fetch) =>
  new NegotiationClient(
    new EbayRestClient({
      env: 'production',
      getAccessToken: async () => 'token',
      fetch: fetchMock,
      sleep: async () => {},
    }),
  );

describe('NegotiationClient', () => {
  it('pages through eligible listings and treats 204 as none', async () => {
    const page1 = {
      eligibleItems: Array.from({ length: 200 }, (_, i) => ({ listingId: `L${i}` })),
      next: 'x',
    };
    const page2 = { eligibleItems: [{ listingId: 'L200' }, { listingId: 'L0' }] };
    const f = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify(page1)))
      .mockResolvedValueOnce(new Response(JSON.stringify(page2)));
    const ids = await client(f).eligibleListingIds();
    expect(ids).toHaveLength(201);
    const url = new URL(String(f.mock.calls[1]![0]));
    expect(url.pathname).toBe('/sell/negotiation/v1/find_eligible_items');
    expect(url.searchParams.get('offset')).toBe('200');
    const none = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 204 }));
    expect(await client(none).eligibleListingIds()).toEqual([]);
  });

  it('sends one listing per offer with counter-offers off', async () => {
    const f = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          offers: [{ offerId: 'O1', offerStatus: 'PENDING', buyer: { maskedUsername: 'j***n' } }],
        }),
      ),
    );
    const offers = await client(f).sendOffer({
      listingId: '1234',
      discountPercentage: 10,
      message: 'Thanks for watching',
    });
    expect(offers).toEqual([{ offerId: 'O1', offerStatus: 'PENDING', buyer: 'j***n' }]);
    const [, init] = f.mock.calls[0]!;
    expect(init!.method).toBe('POST');
    expect((init!.headers as Record<string, string>)['X-EBAY-C-MARKETPLACE-ID']).toBe('EBAY_US');
    expect(JSON.parse(String(init!.body))).toEqual({
      allowCounterOffer: false,
      message: 'Thanks for watching',
      offeredItems: [{ listingId: '1234', discountPercentage: '10.0', quantity: 1 }],
    });
  });

  it("reads eBay's error messages", () => {
    const e = new EbayApiError(
      'x',
      409,
      JSON.stringify({ errors: [{ errorId: 150020, message: 'No interested buyers.' }] }),
    );
    expect(ebayErrorMessages(e)).toEqual(['[150020] No interested buyers.']);
    expect(ebayErrorMessages(new Error('boom'))).toEqual(['boom']);
  });
});
