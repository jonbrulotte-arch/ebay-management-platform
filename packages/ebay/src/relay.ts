import {
  type AccountDeletionNotification,
  parseSignatureHeader,
  verifyNotificationSignature,
} from './accountDeletion';

/** A deletion notice as stored by the relay Worker (apps/relay): the raw body plus eBay's signature. */
export interface RelayNotice {
  id: string;
  receivedAt: string;
  signature: string;
  body: string;
}

export class RelayClient {
  private readonly f: typeof fetch;
  constructor(
    private readonly baseUrl: string,
    private readonly token: string,
    f?: typeof fetch,
  ) {
    this.f = f ?? fetch;
  }

  private async req<T>(path: string, init: RequestInit = {}): Promise<T> {
    const res = await this.f(new URL(path, this.baseUrl), {
      ...init,
      headers: { Authorization: `Bearer ${this.token}`, 'Content-Type': 'application/json' },
    });
    if (!res.ok) throw new Error(`Relay ${path} failed: ${res.status}`);
    return (await res.json()) as T;
  }

  pull(): Promise<{ notices: RelayNotice[]; more: boolean }> {
    return this.req('/notices');
  }

  ack(ids: string[]): Promise<{ deleted: number }> {
    return this.req('/notices/ack', { method: 'POST', body: JSON.stringify({ ids }) });
  }
}

export type VerifiedNotice =
  { ok: true; notification: AccountDeletionNotification } | { ok: false; reason: string };

/**
 * Check a relayed notice against eBay's signature. `getPublicKey` may throw (e.g. eBay unreachable);
 * that propagates so the caller leaves the notice on the relay and retries later.
 */
export async function verifyRelayNotice(
  notice: RelayNotice,
  getPublicKey: (kid: string) => Promise<string>,
): Promise<VerifiedNotice> {
  let sig;
  try {
    sig = parseSignatureHeader(notice.signature);
  } catch {
    return { ok: false, reason: 'malformed signature header' };
  }
  const key = await getPublicKey(sig.kid);
  if (!verifyNotificationSignature(notice.body, sig, key)) {
    return { ok: false, reason: 'signature does not verify' };
  }
  const notification = JSON.parse(notice.body) as AccountDeletionNotification;
  if (notification.notification?.notificationId !== notice.id) {
    return { ok: false, reason: 'notificationId mismatch' };
  }
  return { ok: true, notification };
}
