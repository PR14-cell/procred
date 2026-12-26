import { describe, it, expect, vi } from 'vitest';
import {
  generateTotpSecret,
  generateTotpUri,
  verifyTotpToken,
  generateBackupCodes,
} from '@/lib/auth/totp';
import { authenticator } from 'otplib';
import { createSessionToken, verifySessionToken } from '@/lib/auth/jwt';
import { UserRole } from '@prisma/client';
import { NextRequest } from 'next/server';
import { middleware } from '@/middleware';
import { getSessionCookieOptions, isSecureContext } from '@/lib/auth/cookies';

describe('Auth & Session Foundation', () => {
  it('should generate valid TOTP secrets, create valid OTP tokens, and verify them', () => {
    const secret = generateTotpSecret();
    expect(secret).toBeDefined();
    expect(secret.length).toBeGreaterThanOrEqual(16);

    const token = authenticator.generate(secret);
    expect(token).toHaveLength(6);

    const isValid = verifyTotpToken(token, secret);
    expect(isValid).toBe(true);

    const isInvalid = verifyTotpToken('000000', secret);
    expect(isInvalid).toBe(false);
  });

  it('should generate 10 unique backup codes matching standard format with >= 80 bits entropy', () => {
    const codes = generateBackupCodes(10);
    expect(codes).toHaveLength(10);
    codes.forEach((code) => {
      expect(code).toMatch(/^[A-F0-9]{4}-[A-F0-9]{4}-[A-F0-9]{4}-[A-F0-9]{4}-[A-F0-9]{4}$/);
    });
    const uniqueSet = new Set(codes);
    expect(uniqueSet.size).toBe(10);
  });

  it('should create and verify JWT session tokens', async () => {
    const payload = {
      userId: '11111111-2222-3333-4444-555555555555',
      email: 'tester@example.com',
      role: UserRole.admin,
      sessionId: 'sess-12345',
    };

    const token = await createSessionToken(payload, '1h');
    expect(token).toBeDefined();

    const decoded = await verifySessionToken(token);
    expect(decoded).not.toBeNull();
    expect(decoded?.userId).toBe(payload.userId);
    expect(decoded?.email).toBe(payload.email);
    expect(decoded?.role).toBe(UserRole.admin);
    expect(decoded?.sessionId).toBe(payload.sessionId);
  });

  it('should reject invalid or tampered JWT session tokens', async () => {
    const invalidToken = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.invalid.signature';
    const decoded = await verifySessionToken(invalidToken);
    expect(decoded).toBeNull();
  });

  it('should send the application root to login even when a session token exists', async () => {
    const token = await createSessionToken({
      userId: '11111111-2222-3333-4444-555555555555',
      email: 'tester@example.com',
      role: UserRole.admin,
      sessionId: 'session-12345',
    });
    const request = new NextRequest('http://localhost:3000/', {
      headers: { cookie: `session_token=${token}` },
    });

    const response = await middleware(request);

    expect(response.status).toBe(307);
    expect(response.headers.get('location')).toBe('http://localhost:3000/login');
  });

  it('should keep login visible instead of auto-forwarding a valid session to dashboard', async () => {
    const token = await createSessionToken({
      userId: '11111111-2222-3333-4444-555555555555',
      email: 'tester@example.com',
      role: UserRole.admin,
      sessionId: 'session-12345',
    });
    const request = new NextRequest('http://localhost:3000/login', {
      headers: { cookie: `session_token=${token}` },
    });

    const response = await middleware(request);

    expect(response.status).toBe(200);
    expect(response.headers.get('location')).toBeNull();
  });

  it('should default to secure cookies in production, honor explicit COOKIE_SECURE=false for direct HTTP hosting, and keep cookies browser-session scoped', () => {
    vi.stubEnv('NODE_ENV', 'production');

    try {
      // Fail safe to Secure when no request or explicit override is present
      vi.stubEnv('COOKIE_SECURE', '');
      vi.stubEnv('NEXTAUTH_URL', '');
      expect(isSecureContext()).toBe(true);
      const options = getSessionCookieOptions();
      expect(options.secure).toBe(true);
      expect(options.httpOnly).toBe(true);
      expect(options.expires).toBeUndefined();

      // Auto mode sets Secure based on request protocol / reverse proxy header
      vi.stubEnv('COOKIE_SECURE', 'auto');
      expect(isSecureContext(new Request('http://192.168.100.10:3080/api/v1/auth/login'))).toBe(false);
      expect(
        isSecureContext(
          new Request('http://127.0.0.1:3000/api/v1/auth/login', {
            headers: { 'x-forwarded-proto': 'https' },
          })
        )
      ).toBe(true);

      // Explicit COOKIE_SECURE=false allows direct HTTP access on any IP
      vi.stubEnv('COOKIE_SECURE', 'false');
      expect(isSecureContext()).toBe(false);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
