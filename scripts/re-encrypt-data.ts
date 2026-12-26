import { prisma } from '../src/lib/db/prisma';
import { encrypt, decrypt } from '../src/lib/encryption/aes';

/**
 * scripts/re-encrypt-data.ts
 *
 * Migrates and re-encrypts database records to Version 2 ciphertext format
 * under the current ENCRYPTION_KEY with bound Additional Authenticated Data (AAD) contexts:
 * - Provider SSN: "provider.ssn"
 * - Organization Tax ID: "organization.taxId"
 * - User TOTP Secret (active + pending): "user.totp_secret"
 * - Credential Password: "credential.password"
 *
 * Usage:
 *   npx tsx scripts/re-encrypt-data.ts --dry-run   # verify all rows decrypt cleanly
 *   npx tsx scripts/re-encrypt-data.ts             # re-encrypt all rows under ENCRYPTION_KEY
 *
 * Exit code is non-zero if any row fails decryption or re-encryption.
 * Do NOT remove ENCRYPTION_KEY_PREVIOUS until this script exits 0 with 0 failures.
 */
async function main() {
  const dryRun = process.argv.includes('--dry-run');
  console.log(
    `--- Data Re-Encryption Migration (Version 2 Ciphertext + AAD)${dryRun ? ' [DRY RUN]' : ''} ---`
  );

  let providerCount = 0;
  let orgCount = 0;
  let userCount = 0;
  let credCount = 0;
  let failureCount = 0;

  // 1. Re-encrypt Provider SSNs
  const providers = await prisma.provider.findMany({
    where: { ssnEncrypted: { not: null } },
    select: { id: true, ssnEncrypted: true },
  });

  for (const p of providers) {
    if (p.ssnEncrypted) {
      try {
        const raw = Buffer.from(p.ssnEncrypted);
        const plaintext = decrypt(raw, 'provider.ssn');
        if (!dryRun) {
          const reEncrypted = encrypt(plaintext, 'provider.ssn');
          await prisma.provider.update({
            where: { id: p.id },
            data: { ssnEncrypted: reEncrypted },
          });
        }
        providerCount++;
      } catch (err) {
        failureCount++;
        console.error(`Failed to re-encrypt provider ${p.id}:`, err);
      }
    }
  }

  // 2. Re-encrypt Organization Tax IDs
  const organizations = await prisma.organization.findMany({
    where: { taxIdEncrypted: { not: null } },
    select: { id: true, taxIdEncrypted: true },
  });

  for (const org of organizations) {
    if (org.taxIdEncrypted) {
      try {
        const raw = Buffer.from(org.taxIdEncrypted);
        const plaintext = decrypt(raw, 'organization.taxId');
        if (!dryRun) {
          const reEncrypted = encrypt(plaintext, 'organization.taxId');
          await prisma.organization.update({
            where: { id: org.id },
            data: { taxIdEncrypted: reEncrypted },
          });
        }
        orgCount++;
      } catch (err) {
        failureCount++;
        console.error(`Failed to re-encrypt organization ${org.id}:`, err);
      }
    }
  }

  // 3. Re-encrypt User MFA TOTP Secrets (active and pending)
  const users = await prisma.user.findMany({
    where: {
      OR: [
        { totpSecretEncrypted: { not: null } },
        { mfaPendingSecretEncrypted: { not: null } },
      ],
    },
    select: { id: true, totpSecretEncrypted: true, mfaPendingSecretEncrypted: true },
  });

  for (const u of users) {
    try {
      const updateData: { totpSecretEncrypted?: Buffer; mfaPendingSecretEncrypted?: Buffer } = {};
      if (u.totpSecretEncrypted) {
        const plaintext = decrypt(Buffer.from(u.totpSecretEncrypted), 'user.totp_secret');
        updateData.totpSecretEncrypted = encrypt(plaintext, 'user.totp_secret');
      }
      if (u.mfaPendingSecretEncrypted) {
        const plaintext = decrypt(Buffer.from(u.mfaPendingSecretEncrypted), 'user.totp_secret');
        updateData.mfaPendingSecretEncrypted = encrypt(plaintext, 'user.totp_secret');
      }
      if (Object.keys(updateData).length > 0) {
        if (!dryRun) {
          await prisma.user.update({
            where: { id: u.id },
            data: updateData,
          });
        }
        userCount++;
      }
    } catch (err) {
      failureCount++;
      console.error(`Failed to re-encrypt user ${u.id}:`, err);
    }
  }

  // 4. Re-encrypt CAQH Profile Passwords (if any)
  const caqhProfiles = await prisma.caqhProfile.findMany({
    where: { passwordEncrypted: { not: null } },
    select: { id: true, passwordEncrypted: true },
  });

  for (const c of caqhProfiles) {
    if (c.passwordEncrypted) {
      try {
        const raw = Buffer.from(c.passwordEncrypted);
        const plaintext = decrypt(raw, 'credential.password');
        if (!dryRun) {
          const reEncrypted = encrypt(plaintext, 'credential.password');
          await prisma.caqhProfile.update({
            where: { id: c.id },
            data: { passwordEncrypted: reEncrypted },
          });
        }
        credCount++;
      } catch (err) {
        failureCount++;
        console.error(`Failed to re-encrypt CAQH profile ${c.id}:`, err);
      }
    }
  }

  console.log(dryRun ? 'Dry-run verification complete:' : 'Re-encryption complete:');
  console.log(`- Providers ${dryRun ? 'verified' : 're-encrypted'}: ${providerCount}`);
  console.log(`- Organizations ${dryRun ? 'verified' : 're-encrypted'}: ${orgCount}`);
  console.log(`- Users ${dryRun ? 'verified' : 're-encrypted'}: ${userCount}`);
  console.log(`- Credentials ${dryRun ? 'verified' : 're-encrypted'}: ${credCount}`);
  console.log(`- Failures: ${failureCount}`);

  if (failureCount > 0) {
    console.error(
      'ERROR: One or more records failed decryption/re-encryption. Keep ENCRYPTION_KEY_PREVIOUS configured and investigate the IDs listed above.'
    );
    process.exitCode = 1;
  }
}

main()
  .catch((e) => {
    console.error('Migration failed:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
