import { PrismaClient, UserRole } from '@prisma/client';
import bcrypt from 'bcryptjs';
import { Redis } from 'ioredis';

const prisma = new PrismaClient();

async function main() {
  if (process.env.NODE_ENV === 'production' || process.env.CONFIRM_TESTING_RESET !== 'yes') {
    throw new Error(
      'Refusing to run destructive testing reset. Set CONFIRM_TESTING_RESET=yes in a non-production environment.'
    );
  }
  const tempPassword = process.env.TESTING_BOOTSTRAP_PASSWORD;
  if (!tempPassword || tempPassword.length < 12) {
    throw new Error('TESTING_BOOTSTRAP_PASSWORD must be set to at least 12 characters before running this script.');
  }

  console.log('===============================================================');
  console.log('RESETTING PROVIDER CREDENTIALING TESTING INSTALLATION DATA');
  console.log('Target database: PostgreSQL "credentialing"');
  console.log('===============================================================\n');

  // 1. Temporarily disable triggers on audit_logs and truncate all application testing tables
  console.log('1. Truncating all testing application tables...');
  await prisma.$executeRawUnsafe('ALTER TABLE audit_logs DISABLE TRIGGER ALL;');

  await prisma.$executeRawUnsafe(`
    TRUNCATE TABLE
      audit_logs,
      user_recovery_codes,
      user_sessions,
      notification_preferences,
      notifications,
      notes,
      tasks,
      verification_history,
      document_versions,
      documents,
      enrollment_follow_ups,
      enrollment_status_history,
      payer_enrollments,
      payers,
      caqh_profiles,
      state_licenses,
      dea_registrations,
      board_certifications,
      malpractice_insurance,
      provider_specialties,
      provider_locations,
      provider_organizations,
      providers,
      locations,
      organizations,
      system_settings,
      users
    RESTART IDENTITY CASCADE;
  `);

  await prisma.$executeRawUnsafe('ALTER TABLE audit_logs ENABLE TRIGGER ALL;');
  console.log('✓ All testing records truncated successfully.');

  // 2. Ensure Standard CMS/NUCC Taxonomy Codes are present (Static Healthcare Reference Data)
  console.log('2. Ensuring standard healthcare taxonomy codes are present...');
  const taxonomyData = [
    {
      code: '207Q00000X',
      classification: 'Allopathic & Osteopathic Physicians',
      specialization: 'Family Medicine',
      definition: 'A physician who provides comprehensive personal care in an ambulatory setting.',
    },
    {
      code: '207R00000X',
      classification: 'Allopathic & Osteopathic Physicians',
      specialization: 'Internal Medicine',
      definition: 'A personal physician who provides long-term, comprehensive care in the office and the hospital.',
    },
    {
      code: '207RC0000X',
      classification: 'Allopathic & Osteopathic Physicians',
      specialization: 'Cardiovascular Disease',
      definition: 'An internist who specializes in diseases of the heart and blood vessels.',
    },
    {
      code: '207N00000X',
      classification: 'Allopathic & Osteopathic Physicians',
      specialization: 'Dermatology',
      definition: 'A physician trained to diagnose and treat pediatric and adult patients with benign and malignant disorders of the skin.',
    },
    {
      code: '363L00000X',
      classification: 'Physician Assistants & Advanced Practice Nursing',
      specialization: 'Nurse Practitioner',
      definition: 'A registered nurse who has completed advanced education and clinical training.',
    },
    {
      code: '363A00000X',
      classification: 'Physician Assistants & Advanced Practice Nursing',
      specialization: 'Physician Assistant',
      definition: 'A healthcare professional licensed to practice medicine with physician supervision.',
    },
  ];

  for (const item of taxonomyData) {
    await prisma.taxonomyCode.upsert({
      where: { code: item.code },
      update: {},
      create: item,
    });
  }
  console.log(`✓ Seeded ${taxonomyData.length} reference taxonomy codes.`);

  // 3. Ensure Default Expiration Rules exist (90, 60, 30, 14 days)
  console.log('3. Seeding standard credential expiration alert rules...');
  const defaultRules = [
    { credentialType: 'state_license', alertDaysBefore: [90, 60, 30, 14] },
    { credentialType: 'dea', alertDaysBefore: [90, 60, 30, 14] },
    { credentialType: 'board_certification', alertDaysBefore: [90, 60, 30, 14] },
    { credentialType: 'malpractice_insurance', alertDaysBefore: [90, 60, 30, 14] },
    { credentialType: 'caqh_attestation', alertDaysBefore: [90, 60, 30, 14] },
    { credentialType: 'document', alertDaysBefore: [90, 60, 30, 14] },
  ];

  for (const rule of defaultRules) {
    await prisma.credentialExpirationRule.upsert({
      where: { credentialType: rule.credentialType },
      update: {},
      create: rule,
    });
  }
  console.log(`✓ Seeded ${defaultRules.length} credential expiration alert rules.`);

  // 4. Record System Settings for Fresh Installation
  console.log('4. Initializing system settings...');
  await prisma.systemSetting.upsert({
    where: { key: 'is_fresh_install' },
    update: { value: 'true' },
    create: { key: 'is_fresh_install', value: 'true' },
  });
  await prisma.systemSetting.upsert({
    where: { key: 'mfa_policy' },
    update: { value: 'mandatory' },
    create: { key: 'mfa_policy', value: 'mandatory' },
  });
  await prisma.systemSetting.upsert({
    where: { key: 'bootstrap_completed' },
    update: { value: 'true' },
    create: { key: 'bootstrap_completed', value: 'true' },
  });
  console.log('✓ System settings initialized (mfa_policy: mandatory, fresh_install: true).');

  // 5. Create Initial Testing Administrator with Temporary Password
  console.log('5. Provisioning initial administrator account for testing...');
  const passwordHash = await bcrypt.hash(tempPassword, 12);

  const adminUser = await prisma.user.create({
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
  console.log(`  - Username/Email: ${adminUser.email}`);
  console.log(`  - Role: ${adminUser.role}`);
  console.log(`  - mustChangePassword: ${adminUser.mustChangePassword}`);
  console.log(`  - mfaEnabled: ${adminUser.mfaEnabled}`);

  // 6. Flush Redis cache and sessions
  console.log('6. Flushing Redis cache...');
  if (process.env.REDIS_URL) {
    try {
      const redis = new Redis(process.env.REDIS_URL);
      await redis.flushall();
      await redis.quit();
      console.log('✓ Redis cache flushed successfully.');
    } catch (err) {
      console.log('Notice: Redis flush skipped or handled independently.');
    }
  }

  // 7. Verify Final Counts
  console.log('\n===============================================================');
  console.log('VERIFYING DATABASE ROW COUNTS AFTER RESET:');
  console.log('===============================================================');
  const [usersCount, orgsCount, providersCount, enrollmentsCount, docsCount, tasksCount, notesCount, notifsCount, sessionsCount] =
    await Promise.all([
      prisma.user.count(),
      prisma.organization.count(),
      prisma.provider.count(),
      prisma.payerEnrollment.count(),
      prisma.document.count(),
      prisma.task.count(),
      prisma.note.count(),
      prisma.notification.count(),
      prisma.userSession.count(),
    ]);

  console.log(`- users: ${usersCount} (Initial Administrator)`);
  console.log(`- organizations: ${orgsCount}`);
  console.log(`- providers: ${providersCount}`);
  console.log(`- payer_enrollments: ${enrollmentsCount}`);
  console.log(`- documents: ${docsCount}`);
  console.log(`- tasks: ${tasksCount}`);
  console.log(`- notes: ${notesCount}`);
  console.log(`- notifications: ${notifsCount}`);
  console.log(`- user_sessions: ${sessionsCount}`);
  console.log('===============================================================');
  console.log('FRESH INSTALLATION RESET COMPLETED SUCCESSFULLY!');
  console.log('===============================================================');
}

main()
  .catch((e) => {
    console.error('Reset error:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
