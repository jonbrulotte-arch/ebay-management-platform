import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { decryptSecret, encryptSecret } from './crypto';

const key = randomBytes(32).toString('base64');

describe('token encryption', () => {
  it('round-trips and uses a fresh IV each time', () => {
    const a = encryptSecret('v^1.1#refresh-token', key);
    const b = encryptSecret('v^1.1#refresh-token', key);
    expect(a).not.toEqual(b);
    expect(decryptSecret(a, key)).toBe('v^1.1#refresh-token');
  });

  it('rejects tampering and the wrong key', () => {
    const enc = encryptSecret('secret', key);
    const parts = enc.split('.');
    parts[3] = Buffer.from('tampered').toString('base64');
    expect(() => decryptSecret(parts.join('.'), key)).toThrow();
    expect(() => decryptSecret(enc, randomBytes(32).toString('base64'))).toThrow();
  });

  it('rejects a key of the wrong length', () => {
    expect(() => encryptSecret('x', Buffer.from('short').toString('base64'))).toThrow(/32 bytes/);
  });
});
