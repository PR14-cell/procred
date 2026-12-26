/**
 * src/lib/auth/cookies.ts
 * Unified cookie security helper supporting HTTPS reverse proxies, direct LAN/public HTTP IPs, and localhost.
 *
 * COOKIE_SECURE modes:
 * - "false": always omit Secure attribute (direct HTTP deployments on any IP/port)
 * - "true":  always set Secure attribute (HTTPS-only deployments)
 * - unset / "auto": detect dynamically per request from x-forwarded-proto, request URL protocol,
 *                   or NEXTAUTH_URL so the same container works on any HTTP IP or HTTPS domain.
 */

export function isSecureContext(req?: Request): boolean {
  const cookieSecureEnv = process.env.COOKIE_SECURE?.trim().toLowerCase();
  if (cookieSecureEnv === 'false') {
    return false;
  }
  if (cookieSecureEnv === 'true') {
    return true;
  }

  // Auto-detect per request (supports any host IP, hostname, or reverse proxy)
  if (req) {
    const forwardedProto = req.headers.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase();
    if (forwardedProto === 'https') return true;
    if (forwardedProto === 'http') return false;

    try {
      const url = new URL(req.url);
      if (url.protocol === 'https:') return true;
      if (url.protocol === 'http:') return false;
    } catch {
      // Fallback below
    }
  }

  // Fallback when no request object is available: fail safe to secure in production
  if (process.env.NEXTAUTH_URL?.startsWith('https://')) {
    return true;
  }

  return process.env.NODE_ENV === 'production';
}

export interface SessionCookieOptions {
  httpOnly: boolean;
  secure: boolean;
  sameSite: 'lax' | 'strict' | 'none';
  path: string;
  expires?: Date;
}

export function getSessionCookieOptions(req?: Request, expires?: Date): SessionCookieOptions {
  return {
    httpOnly: true,
    secure: isSecureContext(req),
    sameSite: 'lax',
    path: '/',
    ...(expires ? { expires } : {}),
  };
}
