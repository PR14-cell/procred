import { NextResponse } from 'next/server';
import { z } from 'zod';
import bcrypt from 'bcryptjs';
import { prisma } from '@/lib/db/prisma';
import { ApiError, withErrorHandler } from '@/lib/errors/api-error';
import { requireAuth, invalidateAllUserSessions } from '@/lib/auth/server-auth';
import {
  generateTotpSecret,
  generateTotpUri,
  generateQrCodeDataUrl,
  verifyTotpToken,
  verifyTotpWithReplayCheck,
  generateBackupCodes,
  hashRecoveryCode,
  verifyRecoveryCode,
} from '@/lib/auth/totp';
import { encrypt, decrypt } from '@/lib/encryption/aes';
import { logAuditEvent } from '@/lib/audit/audit-logger';
import { getClientIp, assertRateLimit, resetRateLimit } from '@/lib/auth/rate-limiter';

export const dynamic = 'force-dynamic';

const mfaRequestSchema = z.object({
  action: z.enum(['setup', 'verify_and_enable', 'disable', 'regenerate_backup_codes']),
  token: z.string().max(64).optional(),
  password: z.string().optional(),
});

// GET /api/v1/profile/mfa - Get current user MFA configuration & status
export const GET = withErrorHandler(async (req: Request) => {
  const session = await requireAuth(req);

  const user = await prisma.user.findUnique({
    where: { id: session.userId },
    select: {
      id: true,
      email: true,
      mfaEnabled: true,
      mfaEnrolledAt: true,
      recoveryCodes: {
        select: {
          id: true,
          usedAt: true,
        },
      },
    },
  });

  if (!user) {
    throw ApiError.notFound('User not found.');
  }

  const mfaSetting = await prisma.systemSetting.findUnique({ where: { key: 'mfa_policy' } });
  const isMandatory =
    mfaSetting?.value === 'mandatory' ||
    process.env.MFA_MANDATORY === 'true';

  const unusedRecoveryCodes = user.recoveryCodes.filter((c) => !c.usedAt).length;

  return NextResponse.json({
    mfaEnabled: user.mfaEnabled,
    mfaEnrolledAt: user.mfaEnrolledAt,
    totalRecoveryCodes: user.recoveryCodes.length,
    unusedRecoveryCodes,
    isMandatory,
  });
});

// POST /api/v1/profile/mfa - Manage MFA enrollment, verification, backup codes, and disabling
export const POST = withErrorHandler(async (req: Request) => {
  const session = await requireAuth(req);
  const ipAddress = getClientIp(req);
  const userAgent = req.headers.get('user-agent') || 'unknown';

  const body = await req.json();
  const { action, token, password } = mfaRequestSchema.parse(body);

  const user = await prisma.user.findUnique({
    where: { id: session.userId },
    include: { recoveryCodes: true },
  });

  if (!user || !user.isActive) {
    throw ApiError.unauthorized('User not found or inactive.');
  }

  // Check system mandatory policy
  const mfaSetting = await prisma.systemSetting.findUnique({ where: { key: 'mfa_policy' } });
  const isMandatory =
    mfaSetting?.value === 'mandatory' ||
    process.env.MFA_MANDATORY === 'true';

  switch (action) {
    case 'setup': {
      // If MFA is already enabled, require re-authentication with current password + current TOTP before replacing
      if (user.mfaEnabled && user.totpSecretEncrypted) {
        await assertRateLimit({
          keyPrefix: 'profile_mfa',
          identifier: user.id,
          maxAttempts: 5,
          windowSeconds: 15 * 60,
          errorMessage: 'Too many MFA verification attempts. Please wait 15 minutes.',
        });
        if (!password || !(await bcrypt.compare(password, user.passwordHash))) {
          throw ApiError.badRequest('Current password is required to reconfigure an active authenticator.');
        }
        if (!token) {
          throw ApiError.badRequest('Current 6-digit authenticator code is required to reconfigure MFA.');
        }
        const currentSecret = decrypt(Buffer.from(user.totpSecretEncrypted), 'user.totp_secret');
        const check = verifyTotpWithReplayCheck(token.trim(), currentSecret, user.lastTotpTimestamp);
        if (!check.isValid || check.step === null) {
          throw ApiError.badRequest('Invalid current authenticator verification code.');
        }
        const replayGuard = await prisma.user.updateMany({
          where: { id: user.id, OR: [{ lastTotpTimestamp: null }, { lastTotpTimestamp: { lt: check.step } }] },
          data: { lastTotpTimestamp: check.step },
        });
        if (replayGuard.count !== 1) {
          throw ApiError.badRequest('This verification code was already used.');
        }
        await resetRateLimit('profile_mfa', user.id);
      }

      // Generate fresh TOTP secret & QR code
      const secret = generateTotpSecret();
      const uri = generateTotpUri(user.email, secret, 'Provider Credentialing');
      const qrCodeDataUrl = await generateQrCodeDataUrl(uri);

      // Store pending secret temporarily (does not activate until verified)
      await prisma.user.update({
        where: { id: user.id },
        data: {
          mfaPendingSecretEncrypted: encrypt(secret, 'user.totp_secret'),
        },
      });

      return NextResponse.json({
        success: true,
        secret,
        qrCodeDataUrl,
      });
    }

    case 'verify_and_enable': {
      await assertRateLimit({
        keyPrefix: 'profile_mfa',
        identifier: user.id,
        maxAttempts: 5,
        windowSeconds: 15 * 60,
        errorMessage: 'Too many MFA verification attempts. Please wait 15 minutes.',
      });

      // Prevent overwriting an already-active authenticator without re-auth password
      if (user.mfaEnabled && user.totpSecretEncrypted) {
        if (!password || !(await bcrypt.compare(password, user.passwordHash))) {
          throw ApiError.badRequest('Current password is required to replace an active authenticator.');
        }
      }

      if (!token) {
        throw ApiError.badRequest('Verification code is required.');
      }

      if (!user.mfaPendingSecretEncrypted) {
        throw ApiError.badRequest('No pending MFA setup found. Please generate a QR code first.');
      }

      const pendingSecret = decrypt(Buffer.from(user.mfaPendingSecretEncrypted), 'user.totp_secret');
      const isTokenValid = verifyTotpToken(token.trim(), pendingSecret);

      if (!isTokenValid) {
        throw ApiError.badRequest('Invalid verification code. Please check your authenticator app and try again.');
      }

      await resetRateLimit('profile_mfa', user.id);

      // Generate 10 cryptographically random backup recovery codes
      const backupCodes = generateBackupCodes(10);
      const recoveryCodeRecords = backupCodes.map((code) => ({
        userId: user.id,
        codeHash: hashRecoveryCode(code),
      }));

      // Atomically activate MFA, promote secret, and save hashed recovery codes
      await prisma.$transaction([
        prisma.user.update({
          where: { id: user.id },
          data: {
            mfaEnabled: true,
            mfaEnrolledAt: new Date(),
            totpSecretEncrypted: user.mfaPendingSecretEncrypted,
            mfaPendingSecretEncrypted: null,
          },
        }),
        prisma.userRecoveryCode.deleteMany({ where: { userId: user.id } }),
        prisma.userRecoveryCode.createMany({ data: recoveryCodeRecords }),
      ]);

      // Rotate/revoke other sessions when replacing an active authenticator
      if (user.mfaEnabled) {
        await invalidateAllUserSessions(user.id);
      }

      await logAuditEvent({
        userId: user.id,
        userEmail: user.email,
        action: 'mfa_enrolled_profile',
        entityType: 'user',
        entityId: user.id,
        metadata: { ipAddress, userAgent },
      });

      return NextResponse.json({
        success: true,
        message: 'Multi-Factor Authentication enabled successfully!',
        backupCodes,
      });
    }

    case 'disable': {
      await assertRateLimit({
        keyPrefix: 'profile_mfa',
        identifier: user.id,
        maxAttempts: 5,
        windowSeconds: 15 * 60,
        errorMessage: 'Too many MFA verification attempts. Please wait 15 minutes.',
      });

      if (isMandatory) {
        throw ApiError.badRequest('Multi-Factor Authentication is mandatory across this system and cannot be disabled.');
      }

      if (!user.mfaEnabled) {
        throw ApiError.badRequest('MFA is not currently enabled for your account.');
      }

      if (!password) {
        throw ApiError.badRequest('Your current password is required to disable Multi-Factor Authentication.');
      }

      const isPasswordValid = await bcrypt.compare(password, user.passwordHash);
      if (!isPasswordValid) {
        throw ApiError.badRequest('Incorrect password.');
      }

      if (!token) {
        throw ApiError.badRequest('A verification code or recovery code is required to confirm MFA deactivation.');
      }

      // Verify code against active TOTP secret (with replay check) or unused single-use recovery codes
      let tokenVerified = false;
      if (user.totpSecretEncrypted && /^\d{6}$/.test(token.trim())) {
        const secret = decrypt(Buffer.from(user.totpSecretEncrypted), 'user.totp_secret');
        const check = verifyTotpWithReplayCheck(token.trim(), secret, user.lastTotpTimestamp);
        if (check.isValid && check.step !== null) {
          const replayGuard = await prisma.user.updateMany({
            where: { id: user.id, OR: [{ lastTotpTimestamp: null }, { lastTotpTimestamp: { lt: check.step } }] },
            data: { lastTotpTimestamp: check.step },
          });
          tokenVerified = replayGuard.count === 1;
        }
      }

      if (!tokenVerified) {
        const matchedCode = user.recoveryCodes.find(
          (rc) => rc.usedAt === null && verifyRecoveryCode(token.trim(), rc.codeHash)
        );
        if (matchedCode) {
          const consumed = await prisma.userRecoveryCode.updateMany({
            where: { id: matchedCode.id, usedAt: null },
            data: { usedAt: new Date() },
          });
          tokenVerified = consumed.count === 1;
        }
      }

      if (!tokenVerified) {
        throw ApiError.badRequest('Invalid verification code or recovery code.');
      }

      await resetRateLimit('profile_mfa', user.id);

      // Atomically disable MFA and purge recovery codes
      await prisma.$transaction([
        prisma.user.update({
          where: { id: user.id },
          data: {
            mfaEnabled: false,
            mfaEnrolledAt: null,
            totpSecretEncrypted: null,
            mfaPendingSecretEncrypted: null,
          },
        }),
        prisma.userRecoveryCode.deleteMany({ where: { userId: user.id } }),
      ]);

      await invalidateAllUserSessions(user.id);

      await logAuditEvent({
        userId: user.id,
        userEmail: user.email,
        action: 'mfa_disabled_profile',
        entityType: 'user',
        entityId: user.id,
        metadata: { ipAddress, userAgent },
      });

      return NextResponse.json({
        success: true,
        message: 'Multi-Factor Authentication has been disabled.',
      });
    }

    case 'regenerate_backup_codes': {
      await assertRateLimit({
        keyPrefix: 'profile_mfa',
        identifier: user.id,
        maxAttempts: 5,
        windowSeconds: 15 * 60,
        errorMessage: 'Too many MFA verification attempts. Please wait 15 minutes.',
      });

      if (!user.mfaEnabled || !user.totpSecretEncrypted) {
        throw ApiError.badRequest('MFA must be enabled to regenerate backup codes.');
      }

      if (!password) {
        throw ApiError.badRequest('Your current password is required to regenerate backup codes.');
      }

      const isPasswordValid = await bcrypt.compare(password, user.passwordHash);
      if (!isPasswordValid) {
        throw ApiError.badRequest('Incorrect password.');
      }

      if (!token) {
        throw ApiError.badRequest('Your 6-digit authenticator code is required to regenerate backup codes.');
      }

      const secret = decrypt(Buffer.from(user.totpSecretEncrypted), 'user.totp_secret');
      const check = verifyTotpWithReplayCheck(token.trim(), secret, user.lastTotpTimestamp);
      if (!check.isValid || check.step === null) {
        throw ApiError.badRequest('Invalid authenticator verification code.');
      }
      const replayGuard = await prisma.user.updateMany({
        where: { id: user.id, OR: [{ lastTotpTimestamp: null }, { lastTotpTimestamp: { lt: check.step } }] },
        data: { lastTotpTimestamp: check.step },
      });
      if (replayGuard.count !== 1) {
        throw ApiError.badRequest('This verification code was already used.');
      }

      await resetRateLimit('profile_mfa', user.id);

      // Generate 10 new backup recovery codes
      const backupCodes = generateBackupCodes(10);
      const recoveryCodeRecords = backupCodes.map((code) => ({
        userId: user.id,
        codeHash: hashRecoveryCode(code),
      }));

      await prisma.$transaction([
        prisma.userRecoveryCode.deleteMany({ where: { userId: user.id } }),
        prisma.userRecoveryCode.createMany({ data: recoveryCodeRecords }),
      ]);

      await logAuditEvent({
        userId: user.id,
        userEmail: user.email,
        action: 'mfa_backup_codes_regenerated',
        entityType: 'user',
        entityId: user.id,
        metadata: { ipAddress, userAgent },
      });

      return NextResponse.json({
        success: true,
        message: 'New backup recovery codes have been generated.',
        backupCodes,
      });
    }

    default:
      throw ApiError.badRequest('Unsupported MFA action.');
  }
});
