/**
 * eBay relay Worker (workers.dev). It gives eBay the two public HTTPS endpoints it needs, while
 * the platform server stays LAN-only:
 *
 *   GET  /ebay/account-deletion?challenge_code=…  endpoint-validation challenge
 *   POST /ebay/account-deletion                    store a deletion notice as received (with its
 *                                                  signature header) for the server to collect
 *   GET  /ebay/callback?code=…&state=…             forward the seller's browser to the platform
 *                                                  on the LAN (APP_URL) after eBay sign-in
 *   GET  /notices                                  (Bearer RELAY_PULL_TOKEN) stored notices
 *   POST /notices/ack {"ids":[…]}                  (Bearer RELAY_PULL_TOKEN) delete collected notices
 *
 * The Worker deliberately holds no eBay client secret. Notices are verified against eBay's
 * signature by the server (which has the secret needed to fetch eBay's public key) before any data
 * is deleted. Unverifiable notices are discarded there.
 */

/** The subset of Cloudflare KV the relay uses (a KVNamespace binding satisfies it). */
export interface NoticeStore {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
  delete(key: string): Promise<void>;
  list(options: {
    prefix?: string;
    limit?: number;
  }): Promise<{ keys: { name: string }[]; list_complete: boolean }>;
}

export interface Env {
  NOTICES: NoticeStore;
  APP_URL: string;
  RELAY_PULL_TOKEN: string;
  EBAY_DELETION_VERIFICATION_TOKEN: string;
}

export interface StoredNotice {
  id: string;
  receivedAt: string;
  signature: string;
  body: string;
}

const NOTICE_PREFIX = 'notice:';
const NOTICE_TTL_SECONDS = 30 * 24 * 60 * 60;
const MAX_BODY_BYTES = 16 * 1024;
const MAX_PULL = 100;

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    try {
      switch (`${req.method} ${url.pathname}`) {
        case 'GET /ebay/account-deletion':
          return await challenge(url, env);
        case 'POST /ebay/account-deletion':
          return await receiveNotice(req, env);
        case 'GET /ebay/callback':
          return forwardCallback(url, env);
        case 'GET /notices':
          return (await authorized(req, env)) ? await listNotices(env) : unauthorized();
        case 'POST /notices/ack':
          return (await authorized(req, env)) ? await ackNotices(req, env) : unauthorized();
        case 'GET /health':
          return Response.json({ ok: true });
        default:
          return new Response('Not found', { status: 404 });
      }
    } catch (err) {
      console.error('relay error', String(err));
      return new Response('Internal error', { status: 500 });
    }
  },
};

/** sha256(challengeCode + verificationToken + endpoint), hex. The endpoint is this request's URL
 *  without the query string, which is exactly the URL registered with eBay. */
async function challenge(url: URL, env: Env): Promise<Response> {
  const code = url.searchParams.get('challenge_code');
  if (!code) return new Response('Missing challenge_code', { status: 400 });
  if (!env.EBAY_DELETION_VERIFICATION_TOKEN) {
    return new Response('EBAY_DELETION_VERIFICATION_TOKEN secret is not set', { status: 500 });
  }
  const endpoint = `${url.origin}${url.pathname}`;
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(code + env.EBAY_DELETION_VERIFICATION_TOKEN + endpoint),
  );
  const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return Response.json({ challengeResponse: hex });
}

async function receiveNotice(req: Request, env: Env): Promise<Response> {
  const signature = req.headers.get('x-ebay-signature');
  if (!signature) return new Response('Missing signature', { status: 412 });

  const body = await req.text();
  if (new TextEncoder().encode(body).byteLength > MAX_BODY_BYTES) {
    return new Response('Payload too large', { status: 413 });
  }
  let id: string | undefined;
  try {
    const parsed = JSON.parse(body) as {
      notification?: { notificationId?: unknown; data?: { userId?: unknown } };
    };
    const n = parsed.notification;
    if (typeof n?.notificationId === 'string' && typeof n.data?.userId === 'string') {
      id = n.notificationId;
    }
  } catch {
    // fall through
  }
  if (!id || !/^[\w-]{1,128}$/.test(id))
    return new Response('Malformed notification', { status: 400 });

  const notice: StoredNotice = { id, receivedAt: new Date().toISOString(), signature, body };
  // Keyed by notificationId, so eBay's retries of the same notice are idempotent.
  await env.NOTICES.put(NOTICE_PREFIX + id, JSON.stringify(notice), {
    expirationTtl: NOTICE_TTL_SECONDS,
  });
  return new Response(null, { status: 204 });
}

/** Only the OAuth parameters are forwarded, and only to the fixed APP_URL (no open redirect). */
function forwardCallback(url: URL, env: Env): Response {
  const target = new URL('/api/ebay/callback', env.APP_URL);
  for (const key of ['code', 'state', 'expires_in', 'error', 'error_description']) {
    const v = url.searchParams.get(key);
    if (v !== null) target.searchParams.set(key, v);
  }
  return new Response(null, {
    status: 302,
    headers: {
      Location: target.toString(),
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
    },
  });
}

async function listNotices(env: Env): Promise<Response> {
  const keys = await env.NOTICES.list({ prefix: NOTICE_PREFIX, limit: MAX_PULL });
  const notices: StoredNotice[] = [];
  for (const k of keys.keys) {
    const raw = await env.NOTICES.get(k.name);
    if (raw) notices.push(JSON.parse(raw) as StoredNotice);
  }
  return Response.json({ notices, more: !keys.list_complete });
}

async function ackNotices(req: Request, env: Env): Promise<Response> {
  const { ids } = (await req.json()) as { ids?: unknown };
  if (!Array.isArray(ids) || ids.some((i) => typeof i !== 'string')) {
    return new Response('Expected {"ids": string[]}', { status: 400 });
  }
  await Promise.all(
    (ids as string[]).slice(0, MAX_PULL).map((id) => env.NOTICES.delete(NOTICE_PREFIX + id)),
  );
  return Response.json({ deleted: Math.min(ids.length, MAX_PULL) });
}

async function authorized(req: Request, env: Env): Promise<boolean> {
  const header = req.headers.get('authorization') ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (!env.RELAY_PULL_TOKEN || env.RELAY_PULL_TOKEN.length < 32 || !token) return false;
  // Compare digests so the comparison time doesn't depend on where the strings differ.
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(token)),
    crypto.subtle.digest('SHA-256', enc.encode(env.RELAY_PULL_TOKEN)),
  ]);
  const x = new Uint8Array(a);
  const y = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i]! ^ y[i]!;
  return diff === 0;
}

function unauthorized(): Response {
  return new Response('Unauthorized', { status: 401, headers: { 'WWW-Authenticate': 'Bearer' } });
}
