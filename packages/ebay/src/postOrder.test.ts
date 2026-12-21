import { describe, expect, it, vi } from 'vitest';
import { PostOrderClient } from './postOrder';
import { EbayRestClient } from './rest';

const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });

describe('PostOrderClient', () => {
  it('pages through returns with the IAF token and reads them', async () => {
    const f = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        json({
          members: [
            {
              returnId: '5001',
              orderId: '12-345',
              buyerLoginName: 'someone',
              state: 'RETURN_REQUESTED',
              status: 'WAITING_FOR_RETURN_LABEL',
              creationInfo: {
                creationDate: { value: '2026-12-18T10:00:00.000Z' },
                item: { itemId: '166', returnQuantity: 1, transactionId: '99' },
                reason: 'DOES_NOT_FIT',
                reasonType: 'REMORSE',
                type: 'MONEY_BACK',
              },
              sellerResponseDue: {
                activityDue: 'SELLER_APPROVE_REQUEST',
                respondByDate: { value: '2026-12-21T10:00:00.000Z' },
              },
              sellerTotalRefund: { estimatedRefundAmount: { value: 24.99, currency: 'USD' } },
            },
          ],
          paginationOutput: { totalPages: 2 },
        }),
      )
      .mockResolvedValueOnce(
        json({ members: [{ returnId: '5002' }], paginationOutput: { totalPages: 2 } }),
      );
    const rest = new EbayRestClient({
      env: 'production',
      getAccessToken: async () => 'tok',
      authScheme: 'IAF',
      fetch: f,
    });
    const r = await new PostOrderClient(rest).searchReturns(
      new Date('2026-09-01'),
      new Date('2026-12-21'),
    );
    expect(r).toHaveLength(2);
    expect(r[0]).toEqual({
      returnId: '5001',
      orderId: '12-345',
      itemId: '166',
      transactionId: '99',
      quantity: 1,
      reason: 'DOES_NOT_FIT',
      reasonType: 'REMORSE',
      type: 'MONEY_BACK',
      state: 'RETURN_REQUESTED',
      status: 'WAITING_FOR_RETURN_LABEL',
      createdAt: '2026-12-18T10:00:00.000Z',
      sellerAction: 'SELLER_APPROVE_REQUEST',
      respondBy: '2026-12-21T10:00:00.000Z',
      refund: 24.99,
      currency: 'USD',
      caseId: null,
    });
    expect(JSON.stringify(r)).not.toContain('someone');
    const [url, init] = f.mock.calls[0]!;
    expect(String(url)).toContain('/post-order/v2/return/search');
    expect(String(url)).toContain('role=SELLER');
    expect((init!.headers as Record<string, string>).Authorization).toBe('IAF tok');
    expect(String(f.mock.calls[1]![0])).toContain('offset=2');
  });

  it('reads cases', async () => {
    const f = vi.fn<typeof fetch>().mockResolvedValue(
      json({
        members: [
          {
            caseId: '7001',
            caseStatusEnum: 'OPEN',
            claimAmount: { value: '59.99', currency: 'USD' },
            creationDate: { value: '2026-12-19T00:00:00.000Z' },
            itemId: '167',
            respondByDate: { value: '2026-12-22T00:00:00.000Z' },
          },
        ],
      }),
    );
    const rest = new EbayRestClient({
      env: 'production',
      getAccessToken: async () => 't',
      fetch: f,
    });
    const [c] = await new PostOrderClient(rest).searchCases(new Date('2026-09-01'));
    expect(c).toMatchObject({ caseId: '7001', status: 'OPEN', claimAmount: 59.99, itemId: '167' });
  });
});
