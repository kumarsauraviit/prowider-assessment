import { NextResponse, type NextRequest } from 'next/server';

const PUBLIC_PAGES = new Set(['/login', '/register']);

/**
 * Page-level guard for the Next.js app. It redirects visitors without a session
 * cookie to /login before rendering any service page. The backend independently
 * validates the session on every API request and Socket.IO connection.
 */
export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  if (PUBLIC_PAGES.has(pathname)) return NextResponse.next();
  const hasSession = Boolean(request.cookies.get('prowider_session')?.value);
  if (!hasSession) {
    const url = request.nextUrl.clone();
    url.pathname = '/login';
    url.search = '';
    return NextResponse.redirect(url);
  }
  return NextResponse.next();
}

export const config = {
  matcher: ['/((?!api|_next/static|_next/image|favicon.ico|icon.svg|config|robots.txt).*)'],
};
