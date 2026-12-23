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

  it('should enforce secure cookies in production and keep authenticated cookies browser-session scoped', () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('COOKIE_SECURE', 'false');

    try {
      expect(isSecureContext()).toBe(true);
      const options = getSessionCookieOptions();
      expect(options.secure).toBe(true);
      expect(options.httpOnly).toBe(true);
      expect(options.expires).toBeUndefined();
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
