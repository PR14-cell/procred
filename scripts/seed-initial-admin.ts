import { PrismaClient, UserRole } from '@prisma/client';
import bcrypt from 'bcryptjs';

const prisma = new PrismaClient();

async function main() {
  const tempPassword = process.env.INITIAL_ADMIN_PASSWORD || process.env.TESTING_BOOTSTRAP_PASSWORD;
  if (!tempPassword || tempPassword.length < 12) {
    throw new Error('Set INITIAL_ADMIN_PASSWORD to a unique password of at least 12 characters before provisioning the initial administrator.');
  }
  const passwordHash = await bcrypt.hash(tempPassword, 12);

  const existing = await prisma.user.findUnique({ where: { email: 'admin' } });
  if (existing && process.env.FORCE_RESET_INITIAL_ADMIN !== 'true') {
    console.log('Initial admin account already exists; skipping (set FORCE_RESET_INITIAL_ADMIN=true to reset).');
    return;
  }

  const admin = existing
    ? await prisma.user.update({
        where: { email: 'admin' },
        data: {
          passwordHash,
          mustChangePassword: true,
          isActive: true,
          mfaEnabled: false,
          mfaEnrolledAt: null,
          totpSecretEncrypted: null,
          mfaPendingSecretEncrypted: null,
          lastTotpTimestamp: null,
          failedLoginAttempts: 0,
          lockedUntil: null,
          role: UserRole.super_admin,
        },
      })
    : await prisma.user.create({
        data: {
          email: 'admin',
          passwordHash,
          firstName: 'Testing',
          lastName: 'Administrator',
          role: UserRole.super_admin,
          isActive: true,
          mustChangePassword: true,
          mfaEnabled: false,
        },
      });

  console.log(`✓ Initial testing administrator created:`);
  console.log(`  - ID: ${admin.id}`);
  console.log(`  - Username/Email: ${admin.email}`);
  console.log(`  - Role: ${admin.role}`);
  console.log(`  - mustChangePassword: ${admin.mustChangePassword}`);
  console.log(`  - mfaEnabled: ${admin.mfaEnabled}`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
