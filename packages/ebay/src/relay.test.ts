import { createSign, generateKeyPairSync } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { RelayClient, type RelayNotice, verifyRelayNotice } from './relay';

const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const pem = publicKey.export({ type: 'spki', format: 'pem' }).toString();

export function signedNotice(id: string, userId = 'u1', bodyOverride?: string): RelayNotice {
  const body =
    bodyOverride ??
    JSON.stringify({
      notification: {
        notificationId: id,
        eventDate: '2026-12-15T00:00:00Z',
        data: { username: 'x', userId },
      },
    });
  const signature = createSign('SHA1').update(body).end().sign(privateKey).toString('base64');
  const header = Buffer.from(
    JSON.stringify({ alg: 'ECDSA', kid: 'k1', signature, digest: 'SHA1' }),
  ).toString('base64');
  return { id, receivedAt: '2026-12-15T00:00:01Z', signature: header, body };
}

describe('verifyRelayNotice', () => {
  const getKey = vi.fn(async () => pem);

  it('accepts a correctly signed notice', async () => {
    const r = await verifyRelayNotice(signedNotice('n1'), getKey);
    expect(r.ok && r.notification.notification.data.userId).toBe('u1');
    expect(getKey).toHaveBeenCalledWith('k1');
  });

  it('rejects a tampered body, a malformed header and an id mismatch', async () => {
    const good = signedNotice('n1');
    expect(
      await verifyRelayNotice({ ...good, body: good.body.replace('u1', 'u2') }, getKey),
    ).toEqual({
      ok: false,
      reason: 'signature does not verify',
    });
    expect(await verifyRelayNotice({ ...good, signature: '!!' }, getKey)).toEqual({
      ok: false,
      reason: 'malformed signature header',
    });
    expect(await verifyRelayNotice({ ...good, id: 'other' }, getKey)).toEqual({
      ok: false,
      reason: 'notificationId mismatch',
    });
  });

  it('propagates key-lookup failures so the notice is retried', async () => {
    await expect(
      verifyRelayNotice(signedNotice('n1'), async () => {
        throw new Error('eBay down');
      }),
    ).rejects.toThrow('eBay down');
  });
});

describe('RelayClient', () => {
  it('pulls and acks with the bearer token', async () => {
    const f = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ notices: [], more: false }))
      .mockResolvedValueOnce(Response.json({ deleted: 2 }));
    const c = new RelayClient('https://relay.example.workers.dev', 'tok', f);
    expect(await c.pull()).toEqual({ notices: [], more: false });
    expect(await c.ack(['a', 'b'])).toEqual({ deleted: 2 });
    expect(String(f.mock.calls[0]![0])).toBe('https://relay.example.workers.dev/notices');
    expect((f.mock.calls[1]![1]!.headers as Record<string, string>).Authorization).toBe(
      'Bearer tok',
    );
    expect(JSON.parse(String(f.mock.calls[1]![1]!.body))).toEqual({ ids: ['a', 'b'] });
  });

  it('throws on HTTP errors', async () => {
    const c = new RelayClient(
      'https://r',
      't',
      vi.fn<typeof fetch>().mockResolvedValue(new Response('no', { status: 401 })),
    );
    await expect(c.pull()).rejects.toThrow(/401/);
  });
});
