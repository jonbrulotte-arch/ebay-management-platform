import { eq } from 'drizzle-orm';
import { decryptSecret, encryptSecret } from '@emp/core';
import type { TokenSet, TokenStore } from '@emp/ebay';
import type { Db } from './client';
import { ebayConnection } from './schema';

/** Persists the seller's eBay tokens, encrypted, in the single-row ebay_connection table. */
export class DbTokenStore implements TokenStore {
  constructor(
    private readonly db: Db,
    private readonly encryptionKey: string,
  ) {}

  async load(): Promise<TokenSet | null> {
    const [row] = await this.db.select().from(ebayConnection).where(eq(ebayConnection.id, 1));
    if (!row) return null;
    return {
      accessToken: decryptSecret(row.accessTokenEnc, this.encryptionKey),
      accessTokenExpiresAt: row.accessTokenExpiresAt,
      refreshToken: decryptSecret(row.refreshTokenEnc, this.encryptionKey),
      refreshTokenExpiresAt: row.refreshTokenExpiresAt,
      scopes: row.scopes,
    };
  }

  async save(t: TokenSet, identity?: { userId?: string; username?: string }): Promise<void> {
    const values = {
      id: 1,
      accessTokenEnc: encryptSecret(t.accessToken, this.encryptionKey),
      accessTokenExpiresAt: t.accessTokenExpiresAt,
      refreshTokenEnc: encryptSecret(t.refreshToken, this.encryptionKey),
      refreshTokenExpiresAt: t.refreshTokenExpiresAt,
      scopes: t.scopes,
      updatedAt: new Date(),
      ...(identity?.userId ? { ebayUserId: identity.userId } : {}),
      ...(identity?.username ? { ebayUsername: identity.username } : {}),
    };
    await this.db
      .insert(ebayConnection)
      .values(values)
      .onConflictDoUpdate({ target: ebayConnection.id, set: values });
  }
}
