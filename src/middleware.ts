import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { jwtVerify } from 'jose';
import { getJwtSecret } from '@/lib/auth/secrets';

// Routes that do NOT require authentication
const PUBLIC_PATHS = [
  '/login',
  '/setup',
  '/api/health',
  '/api/v1/auth/login',
  '/api/v1/auth/mfa',
  '/api/v1/auth/bootstrap',
];

// Allowlist of permitted static file extensions
const STATIC_EXTENSIONS = /\.(js|css|png|jpg|jpeg|gif|svg|ico|woff|woff2|ttf|eot|webp|map)$/i;

function getPublicOrigin(request: NextRequest): string {
  const forwardedProto = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim();
  const proto = forwardedProto || request.nextUrl.protocol.replace(/:$/, '') || 'http';
  const forwardedHost = request.headers.get('x-forwarded-host')?.split(',')[0]?.trim();
  const host = forwardedHost || request.headers.get('host')?.trim() || request.nextUrl.host;
  return `${proto}://${host}`;
}

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const publicOrigin = getPublicOrigin(request);

  // 1. Static file allowlist restricted strictly to /_next/, /public/, /static/, or favicon.ico
  const isStaticPath =
    pathname.startsWith('/_next/') ||
    pathname.startsWith('/public/') ||
    pathname.startsWith('/static/') ||
    pathname === '/favicon.ico';

  if (isStaticPath && (pathname.startsWith('/_next/') || STATIC_EXTENSIONS.test(pathname))) {
    return NextResponse.next();
  }

  // 2. Allow explicitly public paths
  const isPublicPath = PUBLIC_PATHS.some((path) => pathname === path || pathname.startsWith(`${path}/`));

  // Extract cookies
  const sessionToken = request.cookies.get('session_token')?.value;
  const preAuthToken = request.cookies.get('mfa_preauth_token')?.value;

  // Helper to add security headers to any response
  const applySecurityHeaders = (res: NextResponse) => {
    // Content-Security-Policy
    // Note: Next.js 14 static pages require 'unsafe-inline' for hydration scripts and inline styles.
    // A nonce-based policy is a later hardening that requires dynamic rendering.
    // Do NOT include 'unsafe-eval' in production.
    const s3Endpoint = process.env.S3_PUBLIC_ENDPOINT ? ` ${process.env.S3_PUBLIC_ENDPOINT}` : '';
    const csp = [
      "default-src 'self'",
      "script-src 'self' 'unsafe-inline'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob:",
      "font-src 'self' data:",
      `connect-src 'self'${s3Endpoint}`,
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "frame-ancestors 'none'",
    ].join('; ');

    res.headers.set('Content-Security-Policy', csp);
    res.headers.set('X-Frame-Options', 'DENY');
    res.headers.set('X-Content-Type-Options', 'nosniff');
    res.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');

    // HSTS when served over HTTPS (via direct connection or reverse proxy)
    const proto = request.headers.get('x-forwarded-proto') || request.nextUrl.protocol;
    if (proto === 'https' || proto === 'https:') {
      res.headers.set('Strict-Transport-Security', 'max-age=63072000; includeSubDomains; preload');
    }

    // Cache-Control: no-store on /api and authenticated pages
    if (pathname.startsWith('/api') || !isPublicPath) {
      res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.headers.set('Pragma', 'no-cache');
      res.headers.set('Expires', '0');
    }

    return res;
  };

  // 3. CSRF Protection for state-changing HTTP methods on /api/
  if (pathname.startsWith('/api/')) {
    const method = request.method.toUpperCase();
    const isMutation = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method);

    if (isMutation) {
      const authHeader = request.headers.get('authorization') || '';
      const isBearer = authHeader.startsWith('Bearer ') && authHeader.slice(7).trim().length > 0;

      // Skip requests with Authorization: Bearer <token>
      if (!isBearer) {
        const forwardedHost = request.headers.get('x-forwarded-host')?.split(',')[0]?.trim();
        const directHost = request.headers.get('host')?.trim();
        const allowedHosts = new Set(
          [forwardedHost, directHost, request.nextUrl.host].filter(Boolean) as string[]
        );
        const origin = request.headers.get('origin');
        const secFetchSite = request.headers.get('sec-fetch-site');
        const referer = request.headers.get('referer');

        let isValidCsrf = false;

        if (origin) {
          try {
            const originHost = new URL(origin).host;
            if (allowedHosts.has(originHost)) {
              isValidCsrf = true;
            }
          } catch {
            isValidCsrf = false;
          }
        } else if (secFetchSite === 'same-origin') {
          isValidCsrf = true;
        } else if (referer) {
          try {
            const refererHost = new URL(referer).host;
            if (allowedHosts.has(refererHost)) {
              isValidCsrf = true;
            }
          } catch {
            isValidCsrf = false;
          }
        }

        if (!isValidCsrf) {
          return new NextResponse(
            JSON.stringify({
              type: 'https://httpstatuses.com/403',
              title: 'Forbidden',
              status: 403,
              detail: 'CSRF validation failed: Origin or Referer does not match Host.',
            }),
            {
              status: 403,
              headers: {
                'Content-Type': 'application/problem+json',
              },
            }
          );
        }
      }
    }
  }

  // If user is already on a public path (like /login or /setup)
  if (isPublicPath) {
    return applySecurityHeaders(NextResponse.next());
  }

  // API routes handle their own structured JSON 401/403 responses via requireAuth
  if (pathname.startsWith('/api/')) {
    return applySecurityHeaders(NextResponse.next());
  }

  if (pathname === '/') {
    return applySecurityHeaders(NextResponse.redirect(new URL('/login', publicOrigin)));
  }

  // For all protected frontend pages (/dashboard, /providers, etc.)
  if (!sessionToken) {
    if (preAuthToken) {
      try {
        const { payload } = await jwtVerify(preAuthToken, getJwtSecret(), { algorithms: ['HS256'] });
        if (payload.authStage === 'mfa_pending') {
          const mfaUrl = new URL('/login', publicOrigin);
          mfaUrl.searchParams.set('step', 'mfa');
          return applySecurityHeaders(NextResponse.redirect(mfaUrl));
        }
        if (payload.authStage === 'mfa_enrollment_required' || payload.authStage === 'mfa_enrollment_optional') {
          const enrollUrl = new URL('/login', publicOrigin);
          enrollUrl.searchParams.set('step', 'setup-mfa');
          return applySecurityHeaders(NextResponse.redirect(enrollUrl));
        }
        if (payload.authStage === 'password_change_required') {
          const pwdUrl = new URL('/login', publicOrigin);
          pwdUrl.searchParams.set('step', 'change-password');
          return applySecurityHeaders(NextResponse.redirect(pwdUrl));
        }
      } catch {
        // Pre-auth expired or invalid, fall through to login
      }
    }

    const loginUrl = new URL('/login', publicOrigin);
    if (pathname !== '/' && pathname !== '/dashboard') {
      loginUrl.searchParams.set('callbackUrl', pathname);
    }
    return applySecurityHeaders(NextResponse.redirect(loginUrl));
  }

  // Session token is present - verify JWT signature, expiration, and authStage
  try {
    const { payload } = await jwtVerify(sessionToken, getJwtSecret(), { algorithms: ['HS256'] });

    if (payload.authStage === 'mfa_pending') {
      const mfaUrl = new URL('/login', publicOrigin);
      mfaUrl.searchParams.set('step', 'mfa');
      return applySecurityHeaders(NextResponse.redirect(mfaUrl));
    }

    if (payload.authStage === 'mfa_enrollment_required' || payload.authStage === 'mfa_enrollment_optional') {
      const enrollUrl = new URL('/login', publicOrigin);
      enrollUrl.searchParams.set('step', 'setup-mfa');
      return applySecurityHeaders(NextResponse.redirect(enrollUrl));
    }

    if (payload.authStage === 'password_change_required') {
      const pwdUrl = new URL('/login', publicOrigin);
      pwdUrl.searchParams.set('step', 'change-password');
      return applySecurityHeaders(NextResponse.redirect(pwdUrl));
    }

    if (payload.authStage !== 'authenticated') {
      return applySecurityHeaders(NextResponse.redirect(new URL('/login', publicOrigin)));
    }

    return applySecurityHeaders(NextResponse.next());
  } catch {
    const loginUrl = new URL('/login', publicOrigin);
    loginUrl.searchParams.set('expired', 'true');
    const response = applySecurityHeaders(NextResponse.redirect(loginUrl));
    response.cookies.delete('session_token');
    response.cookies.delete('mfa_preauth_token');
    return response;
  }
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};
