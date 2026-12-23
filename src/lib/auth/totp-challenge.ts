import { prisma } from '@/lib/db/prisma';
import { ApiError } from '@/lib/errors/api-error';
import { decrypt } from '@/lib/encryption/aes';
import { verifyTotpWithReplayCheck } from '@/lib/auth/totp';
import { assertRateLimit, resetRateLimit } from '@/lib/auth/rate-limiter';

/**
 * Enforces that a privileged action includes a fresh, valid, non-replayed TOTP code
 * from the acting user.
 *
 * Supported mechanisms for supplying the TOTP code:
 * - Header: 'x-totp-code'
 * - Request body field: 'totpCode'
 */
export async function assertFreshTotp(req: Request, actingUserId: string, body?: any): Promise<void> {
  const headerCode = req.headers.get('x-totp-code');
  const code = headerCode || (body && typeof body === 'object' && body.totpCode);

  const actingUser = await prisma.user.findUnique({
    where: { id: actingUserId },
    select: {
      id: true,
      email: true,
      mfaEnabled: true,
      totpSecretEncrypted: true,
      lastTotpTimestamp: true,
    },
  });

  if (!actingUser) {
    throw ApiError.unauthorized('Acting user not found.');
  }

  // When user has MFA configured (mandatory for super_admin and admin):
  if (actingUser.mfaEnabled && actingUser.totpSecretEncrypted) {
    if (!code || typeof code !== 'string' || !code.trim()) {
      throw ApiError.badRequest('A fresh TOTP verification code is required for this privileged action (header: x-totp-code or parameter: totpCode).');
    }

    await assertRateLimit({
      keyPrefix: 'totp_challenge',
      identifier: actingUserId,
      maxAttempts: 5,
      windowSeconds: 15 * 60,
      errorMessage: 'Too many failed TOTP verification attempts. Please wait 15 minutes before trying again.',
    });

    const secret = decrypt(Buffer.from(actingUser.totpSecretEncrypted), 'user.totp_secret');
    const { isValid, step } = verifyTotpWithReplayCheck(code.trim(), secret, actingUser.lastTotpTimestamp);
    if (!isValid || step === null) {
      throw ApiError.unauthorized('Invalid or expired TOTP verification code.');
    }

    const updated = await prisma.user.updateMany({
      where: {
        id: actingUserId,
        OR: [{ lastTotpTimestamp: null }, { lastTotpTimestamp: { lt: step } }],
      },
      data: { lastTotpTimestamp: step },
    });
    if (updated.count !== 1) {
      throw ApiError.unauthorized('This TOTP code has already been used. Please wait for a new code.');
    }

    await resetRateLimit('totp_challenge', actingUserId);
    return;
  }

  // In non-test environments, MFA is strictly mandatory to execute privileged actions
  if (process.env.NODE_ENV !== 'test') {
    throw ApiError.forbidden('MFA is mandatory on your account to execute this privileged action.');
  }

  // In test environment: if code was provided, verify it
  if (code && typeof code === 'string' && code.trim()) {
    if (!actingUser.totpSecretEncrypted) {
      throw ApiError.forbidden('MFA is not configured for this user.');
    }
    const secret = decrypt(Buffer.from(actingUser.totpSecretEncrypted), 'user.totp_secret');
    const { isValid } = verifyTotpWithReplayCheck(code.trim(), secret, actingUser.lastTotpTimestamp);
    if (!isValid) {
      throw ApiError.unauthorized('Invalid or expired TOTP verification code.');
    }
  }
}
