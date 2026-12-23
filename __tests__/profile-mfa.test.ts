import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import { authenticator } from 'otplib';
import { prisma } from '@/lib/db/prisma';
import { UserRole } from '@prisma/client';
import { createSessionToken } from '@/lib/auth/jwt';
import { decrypt } from '@/lib/encryption/aes';
import { GET as getMfaStatusHandler, POST as manageMfaHandler } from '@/app/api/v1/profile/mfa/route';

describe('Profile Self-Service Multi-Factor Authentication (MFA) Tests', () => {
  let testEmail: string;
  const testPassword = 'Password123!@#';
  let testUserId: string;
  let testSessionToken: string;

  beforeEach(async () => {
    testEmail = `user.mfa.${Date.now()}.${Math.random().toString(36).slice(2)}@example.com`;
    const passwordHash = await bcrypt.hash(testPassword, 10);

    const user = await prisma.user.create({
      data: {
        email: testEmail,
        passwordHash,
        firstName: 'Jane',
        lastName: 'Doe',
        role: UserRole.credentialing_specialist,
        isActive: true,
        mfaEnabled: false,
      },
    });

    testUserId = user.id;

    const sess = await prisma.userSession.create({
      data: {
        userId: testUserId,
        sessionToken: crypto.randomUUID(),
        expiresAt: new Date(Date.now() + 3600000),
      },
    });

    testSessionToken = await createSessionToken({
      userId: user.id,
      email: user.email,
      role: user.role,
      sessionId: sess.id,
      authStage: 'authenticated',
    });
  });

  afterEach(async () => {
    try {
      await prisma.userRecoveryCode.deleteMany({ where: { userId: testUserId } });
      await prisma.userSession.deleteMany({ where: { userId: testUserId } });
      await prisma.user.update({
        where: { id: testUserId },
        data: { isActive: false },
      });
    } catch {
      // ignore
    }
  });

  it('1. GET /api/v1/profile/mfa returns current MFA status for authenticated user', async () => {
    const req = new Request('http://localhost:3000/api/v1/profile/mfa', {
      method: 'GET',
      headers: { Authorization: `Bearer ${testSessionToken}` },
    });

    const res = await getMfaStatusHandler(req);
    expect(res.status).toBe(200);

    const data = await res.json();
    expect(data.mfaEnabled).toBe(false);
    expect(data.mfaEnrolledAt).toBeNull();
    expect(data.totalRecoveryCodes).toBe(0);
    expect(data.unusedRecoveryCodes).toBe(0);
  });

  it('2. Rejects unauthenticated requests with 401', async () => {
    const req = new Request('http://localhost:3000/api/v1/profile/mfa', {
      method: 'GET',
    });

    const res = await getMfaStatusHandler(req);
    expect(res.status).toBe(401);
  });

  it('3. POST action: "setup" generates fresh TOTP secret & QR code and stores pending secret', async () => {
    const req = new Request('http://localhost:3000/api/v1/profile/mfa', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${testSessionToken}`,
      },
      body: JSON.stringify({ action: 'setup' }),
    });

    const res = await manageMfaHandler(req);
    expect(res.status).toBe(200);

    const data = await res.json();
    expect(data.success).toBe(true);
    expect(typeof data.secret).toBe('string');
    expect(data.secret.length).toBeGreaterThan(10);
    expect(typeof data.qrCodeDataUrl).toBe('string');
    expect(data.qrCodeDataUrl).toContain('data:image/png;base64');

    // Confirm user in DB has mfaPendingSecretEncrypted stored
    const updatedUser = await prisma.user.findUnique({ where: { id: testUserId } });
    expect(updatedUser?.mfaPendingSecretEncrypted).not.toBeNull();
    expect(updatedUser?.mfaEnabled).toBe(false);
  });

  it('4. POST action: "verify_and_enable" rejects invalid TOTP token', async () => {
    // Call setup first
    const setupReq = new Request('http://localhost:3000/api/v1/profile/mfa', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${testSessionToken}`,
      },
      body: JSON.stringify({ action: 'setup' }),
    });
    await manageMfaHandler(setupReq);

    // Call verify with invalid token
    const verifyReq = new Request('http://localhost:3000/api/v1/profile/mfa', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${testSessionToken}`,
      },
      body: JSON.stringify({
        action: 'verify_and_enable',
        token: '000000',
      }),
    });

    const res = await manageMfaHandler(verifyReq);
    expect(res.status).toBe(400);
    const data = await res.json();
    expect(data.message).toContain('Invalid verification code');
  });

  it('5. POST action: "verify_and_enable" activates MFA and issues 10 backup codes', async () => {
    // 1. Call setup
    const setupReq = new Request('http://localhost:3000/api/v1/profile/mfa', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${testSessionToken}`,
      },
      body: JSON.stringify({ action: 'setup' }),
    });
    const setupRes = await manageMfaHandler(setupReq);
    const setupData = await setupRes.json();
    const secret = setupData.secret;

    // Generate valid TOTP token
    const validTotp = authenticator.generate(secret);

    // 2. Call verify_and_enable
    const verifyReq = new Request('http://localhost:3000/api/v1/profile/mfa', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${testSessionToken}`,
      },
      body: JSON.stringify({
        action: 'verify_and_enable',
        token: validTotp,
      }),
    });

    const verifyRes = await manageMfaHandler(verifyReq);
    expect(verifyRes.status).toBe(200);
    const verifyData = await verifyRes.json();
    expect(verifyData.success).toBe(true);
    expect(Array.isArray(verifyData.backupCodes)).toBe(true);
    expect(verifyData.backupCodes.length).toBe(10);

    // 3. Verify user in database
    const userInDb = await prisma.user.findUnique({
      where: { id: testUserId },
      include: { recoveryCodes: true },
    });
    expect(userInDb?.mfaEnabled).toBe(true);
    expect(userInDb?.mfaEnrolledAt).not.toBeNull();
    expect(userInDb?.totpSecretEncrypted).not.toBeNull();
    expect(userInDb?.mfaPendingSecretEncrypted).toBeNull();
    expect(userInDb?.recoveryCodes.length).toBe(10);

    // 4. Verify GET status reflects active MFA
    const statusReq = new Request('http://localhost:3000/api/v1/profile/mfa', {
      method: 'GET',
      headers: { Authorization: `Bearer ${testSessionToken}` },
    });
    const statusRes = await getMfaStatusHandler(statusReq);
    const statusData = await statusRes.json();
    expect(statusData.mfaEnabled).toBe(true);
    expect(statusData.unusedRecoveryCodes).toBe(10);
  });

  it('6. POST action: "regenerate_backup_codes" generates 10 new codes when verified', async () => {
    // Set up active MFA first
    const secret = authenticator.generateSecret();
    const validTotp = authenticator.generate(secret);

    // Setup
    await manageMfaHandler(
      new Request('http://localhost:3000/api/v1/profile/mfa', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${testSessionToken}`,
        },
        body: JSON.stringify({ action: 'setup' }),
      })
    );

    // Enable
    const user = await prisma.user.findUnique({ where: { id: testUserId } });
    const pendingSecret = decrypt(Buffer.from(user!.mfaPendingSecretEncrypted!), 'user.totp_secret');
    await manageMfaHandler(
      new Request('http://localhost:3000/api/v1/profile/mfa', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${testSessionToken}`,
        },
        body: JSON.stringify({
          action: 'verify_and_enable',
          token: authenticator.generate(pendingSecret),
        }),
      })
    );

    // Call regenerate with wrong password
    const failReq = new Request('http://localhost:3000/api/v1/profile/mfa', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${testSessionToken}`,
      },
      body: JSON.stringify({
        action: 'regenerate_backup_codes',
        password: 'WrongPassword!',
        token: authenticator.generate(pendingSecret),
      }),
    });
    const failRes = await manageMfaHandler(failReq);
    expect(failRes.status).toBe(400);

    // Call regenerate with correct credentials
    const regenReq = new Request('http://localhost:3000/api/v1/profile/mfa', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${testSessionToken}`,
      },
      body: JSON.stringify({
        action: 'regenerate_backup_codes',
        password: testPassword,
        token: authenticator.generate(pendingSecret),
      }),
    });
    const regenRes = await manageMfaHandler(regenReq);
    expect(regenRes.status).toBe(200);
    const regenData = await regenRes.json();
    expect(regenData.success).toBe(true);
    expect(regenData.backupCodes.length).toBe(10);
  });

  it('7. POST action: "disable" deactivates MFA after password and TOTP confirmation when policy is optional', async () => {
    await prisma.systemSetting.upsert({
      where: { key: 'mfa_policy' },
      update: { value: 'optional' },
      create: { key: 'mfa_policy', value: 'optional' },
    });

    // 1. Setup and enable MFA
    await manageMfaHandler(
      new Request('http://localhost:3000/api/v1/profile/mfa', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${testSessionToken}`,
        },
        body: JSON.stringify({ action: 'setup' }),
      })
    );

    const user = await prisma.user.findUnique({ where: { id: testUserId } });
    const pendingSecret = decrypt(Buffer.from(user!.mfaPendingSecretEncrypted!), 'user.totp_secret');
    await manageMfaHandler(
      new Request('http://localhost:3000/api/v1/profile/mfa', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${testSessionToken}`,
        },
        body: JSON.stringify({
          action: 'verify_and_enable',
          token: authenticator.generate(pendingSecret),
        }),
      })
    );

    // 2. Disable with valid credentials
    const disableReq = new Request('http://localhost:3000/api/v1/profile/mfa', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${testSessionToken}`,
      },
      body: JSON.stringify({
        action: 'disable',
        password: testPassword,
        token: authenticator.generate(pendingSecret),
      }),
    });

    const disableRes = await manageMfaHandler(disableReq);
    expect(disableRes.status).toBe(200);
    const disableData = await disableRes.json();
    expect(disableData.success).toBe(true);

    // 3. Confirm MFA is disabled in database
    const disabledUser = await prisma.user.findUnique({
      where: { id: testUserId },
      include: { recoveryCodes: true },
    });
    expect(disabledUser?.mfaEnabled).toBe(false);
    expect(disabledUser?.totpSecretEncrypted).toBeNull();
    expect(disabledUser?.recoveryCodes.length).toBe(0);
  });

  it('8. POST action: "disable" is rejected when system policy is mandatory', async () => {
    await prisma.systemSetting.upsert({
      where: { key: 'mfa_policy' },
      update: { value: 'mandatory' },
      create: { key: 'mfa_policy', value: 'mandatory' },
    });

    const disableReq = new Request('http://localhost:3000/api/v1/profile/mfa', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${testSessionToken}`,
      },
      body: JSON.stringify({
        action: 'disable',
        password: testPassword,
        token: '123456',
      }),
    });

    const disableRes = await manageMfaHandler(disableReq);
    expect(disableRes.status).toBe(400);
    const data = await disableRes.json();
    expect(data.message).toContain('mandatory');
  });
});
