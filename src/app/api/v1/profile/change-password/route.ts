import { NextResponse } from 'next/server';
import bcrypt from 'bcryptjs';
import { withErrorHandler, ApiError } from '@/lib/errors/api-error';
import { requireAuth, invalidateSession } from '@/lib/auth/server-auth';
import { prisma } from '@/lib/db/prisma';
import { changePasswordSchema } from '@/lib/validation/user';
import { logAuditEvent } from '@/lib/audit/audit-logger';
import { assertRateLimit, resetRateLimit } from '@/lib/auth/rate-limiter';

export const dynamic = 'force-dynamic';

const MAX_ATTEMPTS = 5;
const WINDOW_SECONDS = 900; // 15 minutes

// POST /api/v1/profile/change-password - Change own password
export const POST = withErrorHandler(async (req: Request) => {
  const session = await requireAuth(req);

  const body = await req.json();
  const data = changePasswordSchema.parse(body);

  const user = await prisma.user.findUnique({
    where: { id: session.userId },
  });

  if (!user) {
    throw ApiError.notFound('User not found.');
  }

  // 1. Verify current password with atomic Redis rate limiting on failures
  const isMatch = await bcrypt.compare(data.currentPassword, user.passwordHash);
  if (!isMatch) {
    await assertRateLimit({
      keyPrefix: 'pwd_change',
      identifier: session.userId,
      maxAttempts: MAX_ATTEMPTS,
      windowSeconds: WINDOW_SECONDS,
      errorMessage: 'Too many failed password change attempts. Please try again after 15 minutes.',
    });
    await logAuditEvent({
      userId: session.userId,
      userEmail: session.email,
      action: 'password_change_failed',
      entityType: 'user',
      entityId: session.userId,
      metadata: { reason: 'incorrect_current_password' },
    });
    throw ApiError.badRequest('Incorrect current password.');
  }

  // 2. Reset rate limit counter on success
  await resetRateLimit('pwd_change', session.userId);

  // 3. Hash new password
  const newPasswordHash = await bcrypt.hash(data.newPassword, 12);

  // 4. Update password in database and clear mustChangePassword
  await prisma.user.update({
    where: { id: session.userId },
    data: { passwordHash: newPasswordHash, mustChangePassword: false },
  });

  // 5. Invalidate all other sessions in both DB and in-memory cache
  const otherSessions = await prisma.userSession.findMany({
    where: {
      userId: session.userId,
      id: { not: session.sessionId },
    },
    select: { id: true, sessionToken: true },
  });
  for (const s of otherSessions) {
    invalidateSession(s.id);
    invalidateSession(s.sessionToken);
  }
  await prisma.userSession.deleteMany({
    where: {
      userId: session.userId,
      id: { not: session.sessionId },
    },
  });

  // 6. Audit log (never log passwords or hashes)
  await logAuditEvent({
    userId: session.userId,
    userEmail: session.email,
    action: 'password_changed',
    entityType: 'user',
    entityId: session.userId,
  });

  return NextResponse.json({
    success: true,
    message: 'Password changed successfully. Other active sessions have been invalidated.',
  });
});
