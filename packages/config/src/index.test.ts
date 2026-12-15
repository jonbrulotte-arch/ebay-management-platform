import { describe, expect, it } from 'vitest';
import { loadEnv, requireEnv } from './index';

describe('loadEnv', () => {
  it('applies defaults and treats empty strings as unset', () => {
    const env = loadEnv({ DATABASE_URL: 'postgres://u:p@localhost/db', EBAY_CLIENT_ID: '' });
    expect(env.EBAY_ENV).toBe('production');
    expect(env.EBAY_CLIENT_ID).toBeUndefined();
    expect(() => requireEnv(env, 'EBAY_CLIENT_ID')).toThrow(/EBAY_CLIENT_ID/);
  });

  it('lists every invalid variable', () => {
    expect(() => loadEnv({ DATABASE_URL: 'nope', EBAY_ENV: 'qa' })).toThrow(
      /DATABASE_URL[\s\S]*EBAY_ENV/,
    );
  });
});
