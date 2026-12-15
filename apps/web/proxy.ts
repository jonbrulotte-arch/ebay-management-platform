import { NextResponse, type NextRequest } from 'next/server';

/**
 * Cheap gate in front of every page: without a session cookie, pages redirect to /login and APIs
 * answer 401. The session itself (expiry, disabled accounts, permissions) is checked on the server
 * for every request by lib/auth.ts.
 */
const PUBLIC = [
  '/login',
  '/forgot-password',
  '/reset-password',
  '/invite',
  '/api/health',
  '/api/ebay/account-deletion', // eBay calls this
  '/favicon.svg',
];

export function proxy(req: NextRequest) {
  const path = req.nextUrl.pathname;
  if (PUBLIC.some((p) => path === p || path.startsWith(`${p}/`))) return NextResponse.next();
  if (req.cookies.has('emp_session')) return NextResponse.next();
  if (path.startsWith('/api/')) {
    return NextResponse.json({ error: 'Sign in first.' }, { status: 401 });
  }
  const login = new URL('/login', req.url);
  if (path !== '/') login.searchParams.set('next', path + req.nextUrl.search);
  return NextResponse.redirect(login);
}

export const config = { matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'] };
