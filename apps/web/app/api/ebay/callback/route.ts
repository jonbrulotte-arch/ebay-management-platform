import { eq } from 'drizzle-orm';
import { auditEvent, oauthState } from '@emp/db';
import { loadEnv } from '@emp/config';
import { EbayOAuthError, getEbayUser } from '@emp/ebay';
import { currentUser } from '@/lib/auth';
import { db, ebayOAuth, tokenStore } from '@/lib/server';

export const dynamic = 'force-dynamic';

const STATE_TTL_MS = 10 * 60 * 1000;

/**
 * eBay redirects here after consent (via the relay Worker, or directly if the RuName's accepted URL
 * points at this app).
 */
export async function GET(req: Request) {
  const user = await currentUser();
  if (!user?.permissions.has('ebay.connect')) {
    return failPage(
      403,
      'Not allowed',
      'Your account does not have the "Connect eBay" permission.',
      'Ask an Admin to connect eBay, or to give your role that permission.',
    );
  }
  const url = new URL(req.url);
  const ebayError = url.searchParams.get('error');
  if (ebayError) {
    return failPage(
      400,
      'eBay sign-in was not completed',
      `eBay returned: ${ebayError}${describe(url.searchParams.get('error_description'))}`,
      'If you clicked "Not now", just start again. Otherwise check the RuName settings in the eBay developer portal.',
    );
  }

  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  if (!code || !state) {
    return failPage(
      400,
      'eBay did not return an authorization code',
      'The request has no code or state.',
      'Start from the dashboard with "Connect eBay". (eBay\'s "Test Sign-In" button has no state, so it always ends here.)',
    );
  }

  const [row] = await db().delete(oauthState).where(eq(oauthState.state, state)).returning();
  if (!row || Date.now() - row.createdAt.getTime() > STATE_TTL_MS) {
    return failPage(
      400,
      'This sign-in link has expired',
      'The sign-in state is unknown or older than 10 minutes.',
      'Start again from the dashboard with "Connect eBay".',
    );
  }

  try {
    const tokens = await ebayOAuth().exchangeCode(code);
    let identity: { userId?: string; username?: string } = {};
    try {
      identity = await getEbayUser(loadEnv().EBAY_ENV, tokens.accessToken);
    } catch (err) {
      // Identity is informational only; the connection still works without it.
      console.warn(JSON.stringify({ msg: 'ebay identity lookup failed', err: String(err) }));
    }
    await tokenStore().save(tokens, identity);
    await db()
      .insert(auditEvent)
      .values({
        actor: 'user',
        userId: user.id,
        action: 'ebay.connected',
        target: identity.username ?? null,
      });
  } catch (err) {
    return connectFailure(err);
  }

  return Response.redirect(new URL('/dashboard', loadEnv().APP_BASE_URL), 302);
}

/** Turn a failed code exchange or save into an actionable page; log the details (never tokens). */
function connectFailure(err: unknown): Response {
  if (err instanceof EbayOAuthError) {
    let error = '';
    let description: string;
    try {
      const body = JSON.parse(err.body) as { error?: string; error_description?: string };
      error = body.error ?? '';
      description = body.error_description ?? '';
    } catch {
      description = err.body.slice(0, 300);
    }
    console.error(
      JSON.stringify({ msg: 'ebay code exchange failed', status: err.status, error, description }),
    );
    const hint =
      error === 'invalid_client'
        ? 'eBay rejected the App ID / Cert ID pair. Check that EBAY_CLIENT_ID and EBAY_CLIENT_SECRET in deploy/.env are both from the same Production keyset (Cert ID = client secret), with no extra spaces. Then restart with "up -d".'
        : error === 'invalid_grant'
          ? 'eBay rejected the sign-in code. It may have expired (codes last 5 minutes) or already been used, or EBAY_RU_NAME may not match the RuName used to sign in. Start again from the dashboard.'
          : 'Check EBAY_CLIENT_ID, EBAY_CLIENT_SECRET and EBAY_RU_NAME in deploy/.env, then start again.';
    return failPage(
      502,
      'eBay refused to issue tokens',
      `eBay returned HTTP ${err.status}${error ? `: ${error}` : ''}${describe(description)}`,
      hint,
    );
  }

  const message = err instanceof Error ? err.message : String(err);
  console.error(JSON.stringify({ msg: 'ebay connect failed', err: message }));
  const hint = /environment variable|TOKEN_ENCRYPTION_KEY/.test(message)
    ? 'A required setting is missing from deploy/.env. Fill it in and restart with "up -d".'
    : 'See the web container log for details: docker compose ... logs web';
  return failPage(500, 'Could not finish connecting eBay', message, hint);
}

function describe(s: string | null): string {
  return s ? ` (${s})` : '';
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

function failPage(status: number, title: string, detail: string, hint: string): Response {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>
<style>body{font-family:system-ui,sans-serif;max-width:720px;margin:10vh auto;padding:0 24px;line-height:1.5}
code{background:#8882;padding:2px 6px;border-radius:4px}a{color:#3858e9}</style></head><body>
<h1>${escapeHtml(title)}</h1>
<p><strong>What happened:</strong> <code>${escapeHtml(detail)}</code></p>
<p><strong>What to do:</strong> ${escapeHtml(hint)}</p>
<p><a href="/">Back to the dashboard</a></p></body></html>`;
  return new Response(html, { status, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
}
