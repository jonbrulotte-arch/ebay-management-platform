import { NextResponse, type NextRequest } from 'next/server';

/**
 * Single-user HTTP Basic auth (Phase 0 stop-gap; passkey login comes later).
 * eBay must reach the account-deletion endpoint unauthenticated, and /api/health is for uptime checks.
 */
const PUBLIC = ['/api/ebay/account-deletion', '/api/health'];

export function proxy(req: NextRequest) {
  if (PUBLIC.some((p) => req.nextUrl.pathname.startsWith(p))) return NextResponse.next();

  const user = process.env.ADMIN_USER ?? 'admin';
  const pass = process.env.ADMIN_PASSWORD;
  if (!pass) {
    return new NextResponse('ADMIN_PASSWORD is not set', { status: 503 });
  }
  const header = req.headers.get('authorization') ?? '';
  const [scheme, encoded] = header.split(' ');
  if (scheme === 'Basic' && encoded) {
    const decoded = atob(encoded);
    const idx = decoded.indexOf(':');
    if (
      timingSafeEqual(decoded.slice(0, idx), user) &&
      timingSafeEqual(decoded.slice(idx + 1), pass)
    ) {
      return NextResponse.next();
    }
  }
  return new NextResponse('Authentication required', {
    status: 401,
    headers: { 'WWW-Authenticate': 'Basic realm="eBay Management Platform"' },
  });
}

function timingSafeEqual(a: string, b: string): boolean {
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
}

export const config = { matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'] };
