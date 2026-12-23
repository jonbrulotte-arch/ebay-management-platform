import { createHash, createVerify } from 'node:crypto';

/**
 * eBay Marketplace Account Deletion/Closure notifications. eBay requires every production keyset to
 * either subscribe an endpoint or apply for an exemption.
 *
 * GET  ?challenge_code=… → respond { challengeResponse: sha256(challengeCode + verificationToken + endpointUrl) }
 * POST notification      → verify X-EBAY-SIGNATURE, then delete/anonymize data for that eBay user, reply 2xx.
 */
export function challengeResponse(
  challengeCode: string,
  verificationToken: string,
  endpointUrl: string,
): string {
  return createHash('sha256')
    .update(challengeCode)
    .update(verificationToken)
    .update(endpointUrl)
    .digest('hex');
}

export interface SignatureHeader {
  alg: string;
  kid: string;
  signature: string;
  digest: string;
}

/** X-EBAY-SIGNATURE is base64-encoded JSON: { alg, kid, signature, digest }. */
export function parseSignatureHeader(header: string): SignatureHeader {
  const decoded = JSON.parse(
    Buffer.from(header, 'base64').toString('utf8'),
  ) as Partial<SignatureHeader>;
  if (!decoded.kid || !decoded.signature) throw new Error('Malformed X-EBAY-SIGNATURE header');
  return {
    alg: decoded.alg ?? 'ECDSA',
    kid: decoded.kid,
    signature: decoded.signature,
    digest: decoded.digest ?? 'SHA1',
  };
}

/** eBay returns the key body without PEM armor in some responses; normalize to PEM. */
export function toPem(key: string): string {
  if (key.includes('BEGIN PUBLIC KEY')) {
    // Some responses put the armor and body on one line; rebuild with proper newlines.
    const body = key.replace(/-----(BEGIN|END) PUBLIC KEY-----/g, '').replace(/\s+/g, '');
    return `-----BEGIN PUBLIC KEY-----\n${body.match(/.{1,64}/g)!.join('\n')}\n-----END PUBLIC KEY-----\n`;
  }
  return toPem(`-----BEGIN PUBLIC KEY-----${key}-----END PUBLIC KEY-----`);
}

/** Verify a notification body against its X-EBAY-SIGNATURE using the key fetched for `kid`. */
export function verifyNotificationSignature(
  rawBody: string,
  sig: SignatureHeader,
  publicKey: string,
): boolean {
  const verifier = createVerify(sig.digest.toLowerCase() === 'sha256' ? 'SHA256' : 'SHA1');
  verifier.update(rawBody);
  verifier.end();
  try {
    return verifier.verify(toPem(publicKey), Buffer.from(sig.signature, 'base64'));
  } catch {
    return false;
  }
}

/** Fetch (and let the caller cache) the public key for a signature `kid`. */
export async function fetchNotificationPublicKey(
  apiHost: string,
  applicationToken: string,
  kid: string,
  f: typeof fetch = fetch,
): Promise<string> {
  const res = await f(`${apiHost}/commerce/notification/v1/public_key/${encodeURIComponent(kid)}`, {
    headers: { Authorization: `Bearer ${applicationToken}` },
  });
  if (!res.ok) throw new Error(`eBay public key lookup failed: ${res.status}`);
  const json = (await res.json()) as { key?: string };
  if (!json.key) throw new Error('eBay public key response had no key');
  return json.key;
}

export interface AccountDeletionNotification {
  metadata?: { topic?: string; schemaVersion?: string };
  notification: {
    notificationId: string;
    eventDate: string;
    publishDate?: string;
    data: { username: string; userId: string; eiasToken?: string };
  };
}
