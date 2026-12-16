import { createHash, createSign, generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  challengeResponse,
  parseSignatureHeader,
  toPem,
  verifyNotificationSignature,
} from './accountDeletion';

describe('challengeResponse', () => {
  it('is sha256(challengeCode + verificationToken + endpoint) in hex', () => {
    const expected = createHash('sha256')
      .update(
        'abc123' + 'token_' + 'x'.repeat(30) + 'https://example.com/api/ebay/account-deletion',
      )
      .digest('hex');
    expect(
      challengeResponse(
        'abc123',
        'token_' + 'x'.repeat(30),
        'https://example.com/api/ebay/account-deletion',
      ),
    ).toBe(expected);
  });
});

describe('notification signature', () => {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const pem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const body = JSON.stringify({ notification: { notificationId: 'n1', data: { userId: 'u1' } } });
  const sign = (data: string) =>
    createSign('SHA1').update(data).end().sign(privateKey).toString('base64');
  const header = (signature: string) =>
    Buffer.from(JSON.stringify({ alg: 'ECDSA', kid: 'kid-1', signature, digest: 'SHA1' })).toString(
      'base64',
    );

  it('accepts a valid signature, including a key given without PEM newlines', () => {
    const sig = parseSignatureHeader(header(sign(body)));
    expect(sig.kid).toBe('kid-1');
    expect(verifyNotificationSignature(body, sig, pem)).toBe(true);
    expect(verifyNotificationSignature(body, sig, pem.replace(/\n/g, ''))).toBe(true);
  });

  it('rejects a modified body or garbage signature', () => {
    const sig = parseSignatureHeader(header(sign(body)));
    expect(verifyNotificationSignature(body + ' ', sig, pem)).toBe(false);
    expect(verifyNotificationSignature(body, { ...sig, signature: 'AAAA' }, pem)).toBe(false);
  });

  it('wraps a bare base64 key in PEM armor', () => {
    const bare = pem.replace(/-----(BEGIN|END) PUBLIC KEY-----|\s/g, '');
    expect(toPem(bare)).toBe(pem);
  });
});
