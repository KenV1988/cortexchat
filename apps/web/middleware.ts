import { NextResponse, type NextRequest } from 'next/server';
import { loadSecurityConfig, SESSION_COOKIE } from './lib/security/config';
import { evaluateRequest } from './lib/security/policy';

/**
 * Applies the request admission policy (lib/security/policy.ts) to every
 * request before any page or API route runs.
 */
export async function middleware(request: NextRequest): Promise<NextResponse> {
  const config = loadSecurityConfig();
  const decision = await evaluateRequest(
    {
      method: request.method,
      pathname: request.nextUrl.pathname,
      headers: request.headers,
      sessionToken: request.cookies.get(SESSION_COOKIE)?.value,
    },
    config,
  );

  if (decision.action === 'allow') return NextResponse.next();

  if (decision.action === 'login') {
    // Build the redirect from the Host header the client used; behind a
    // reverse proxy nextUrl can carry the internal bind address instead.
    const proto = request.headers.get('x-forwarded-proto') ?? request.nextUrl.protocol.replace(':', '');
    return NextResponse.redirect(`${proto}://${request.headers.get('host')}/login`, 303);
  }

  if (request.nextUrl.pathname.startsWith('/api/')) {
    return NextResponse.json({ error: decision.error }, { status: decision.status });
  }
  return new NextResponse(decision.error, { status: decision.status, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
}

export const config = {
  // Everything except Next's own static bundles, which carry no data and must load for the login page.
  matcher: ['/((?!_next/static|_next/image).*)'],
};
