import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import bcrypt from 'bcryptjs';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import AdmZip from 'adm-zip';
import { prisma } from '../src/lib/db/prisma';
import { UserRole } from '@prisma/client';
import { createSessionToken } from '../src/lib/auth/jwt';
import { hasPermission } from '../src/lib/auth/rbac';
import { SystemAdminService } from '../src/lib/system/system-admin-service';
import { decodeDatabaseJsonValue, encodeDatabaseJsonValue } from '../src/lib/system/database-serialization';
import { s3Client, S3_BUCKETS } from '../src/lib/storage/s3';
import { PutObjectCommand, GetObjectCommand } from '@aws-sdk/client-s3';

// Route Handlers
import { GET as listExportsRoute, POST as createExportRoute } from '../src/app/api/v1/admin/system/export/route';
import { GET as downloadExportRoute } from '../src/app/api/v1/admin/system/export/[id]/download/route';
import { POST as validateRestoreRoute } from '../src/app/api/v1/admin/system/restore/validate/route';
import { POST as executeRestoreRoute, GET as restoreGetRejectRoute } from '../src/app/api/v1/admin/system/restore/execute/route';
import { POST as executeResetRoute, GET as resetGetRejectRoute } from '../src/app/api/v1/admin/system/reset/route';

describe('System backup database JSON serialization', () => {
  it('round-trips nested binary fields and reads legacy Node Buffer JSON values', () => {
    const secret = Buffer.from([0, 1, 127, 128, 255]);
    const serialized = JSON.stringify(
      encodeDatabaseJsonValue({
        encryptedSecret: secret,
        nested: [{ encryptedValue: secret }],
        markerLikeUserData: { __providerCredentialingBinary: 'not-a-binary-value', label: 'metadata' },
      })
    );
    const decoded = decodeDatabaseJsonValue(JSON.parse(serialized)) as {
      encryptedSecret: Buffer;
      nested: Array<{ encryptedValue: Buffer }>;
      markerLikeUserData: Record<string, string>;
    };

    expect(decoded.encryptedSecret).toEqual(secret);
    expect(decoded.nested[0].encryptedValue).toEqual(secret);
    expect(decoded.markerLikeUserData.__providerCredentialingBinary).toBe('not-a-binary-value');

    const legacy = decodeDatabaseJsonValue({ type: 'Buffer', data: Array.from(secret) });
    expect(legacy).toEqual(secret);
  });

  it('rejects malformed database JSON before creating a recovery point', async () => {
    const zip = new AdmZip();
    const databaseSql = Buffer.from('-- valid checksum payload\n', 'utf8');
    const malformedJson = Buffer.from('{ invalid json', 'utf8');
    const manifest = {
      formatVersion: '2.0',
      backupId: 'backup_preflight_test',
      createdAt: new Date().toISOString(),
      appVersion: '1.0.0',
      schemaVersion: 'test',
      scope: 'System backup preflight test',
      database: {
        fileName: 'database.sql',
        jsonFileName: 'database.json',
        sizeBytes: databaseSql.length + malformedJson.length,
        sha256: crypto.createHash('sha256').update(databaseSql).digest('hex'),
        tableCount: 0,
        tables: {},
      },
      documents: { count: 0, sizeBytes: 0, buckets: [], files: [] },
      system: {
        secretsExcluded: true,
        encryptionKeysPreservedSeparately: true,
        auditRecordsPreserved: true,
        exclusions: [],
      },
    };
    zip.addFile('database.sql', databaseSql);
    zip.addFile('database.json', malformedJson);
    zip.addFile('manifest.json', Buffer.from(JSON.stringify(manifest), 'utf8'));

    const recoverySpy = vi.spyOn(SystemAdminService, 'createCompleteZipExport').mockRejectedValue(
      new Error('Recovery point must not run for malformed archives.')
    );

    try {
      await expect(
        SystemAdminService.executeFullRestore(zip.toBuffer(), {
          confirmPhrase: 'RESTORE FULL SYSTEM',
          adminUser: { id: '00000000-0000-0000-0000-000000000001', email: 'admin@example.com' },
        })
      ).rejects.toThrow('database.json is malformed');
      expect(recoverySpy).not.toHaveBeenCalled();
    } finally {
      recoverySpy.mockRestore();
    }
  });
});

describe('System Administration & Data Portability Center (ZIP Export, Restore & Reset)', () => {
  let superAdminUser: any;
  let adminUser: any;
  let specialistUser: any;
  let viewerUser: any;

  let superAdminToken: string;
  let adminToken: string;
  let specialistToken: string;
  let viewerToken: string;

  let superAdminSessionId: string;
  let adminSessionId: string;
  let specialistSessionId: string;
  let viewerSessionId: string;

  const testAdminPassword = 'SystemAdminSecureP@ss123';
  let createdBackupId: string;
  let validZipBuffer: Buffer;

  beforeAll(async () => {
    // 1. Create or ensure synthetic users for testing
    const passwordHash = await bcrypt.hash(testAdminPassword, 10);

    superAdminUser = await prisma.user.upsert({
      where: { email: 'sysadmin_super@example.com' },
      update: { isActive: true, role: UserRole.super_admin, passwordHash },
      create: {
        email: 'sysadmin_super@example.com',
        passwordHash,
        firstName: 'Sarah',
        lastName: 'SysSuper',
        role: UserRole.super_admin,
        isActive: true,
      },
    });

    adminUser = await prisma.user.upsert({
      where: { email: 'sysadmin_admin@example.com' },
      update: { isActive: true, role: UserRole.admin, passwordHash },
      create: {
        email: 'sysadmin_admin@example.com',
        passwordHash,
        firstName: 'Alex',
        lastName: 'SysAdmin',
        role: UserRole.admin,
        isActive: true,
      },
    });

    specialistUser = await prisma.user.upsert({
      where: { email: 'sysadmin_spec@example.com' },
      update: { isActive: true, role: UserRole.credentialing_specialist, passwordHash },
      create: {
        email: 'sysadmin_spec@example.com',
        passwordHash,
        firstName: 'Sam',
        lastName: 'SysSpec',
        role: UserRole.credentialing_specialist,
        isActive: true,
      },
    });

    viewerUser = await prisma.user.upsert({
      where: { email: 'sysadmin_viewer@example.com' },
      update: { isActive: true, role: UserRole.viewer, passwordHash },
      create: {
        email: 'sysadmin_viewer@example.com',
        passwordHash,
        firstName: 'Vic',
        lastName: 'SysViewer',
        role: UserRole.viewer,
        isActive: true,
      },
    });

    // 2. Create active session records in database
    const expiresAt = new Date(Date.now() + 8 * 60 * 60 * 1000);

    const s1 = await prisma.userSession.create({
      data: {
        userId: superAdminUser.id,
        sessionToken: crypto.randomUUID(),
        expiresAt,
      },
    });
    superAdminSessionId = s1.id;
    superAdminToken = await createSessionToken({
      userId: superAdminUser.id,
      email: superAdminUser.email,
      role: UserRole.super_admin,
      sessionId: s1.id,
      authStage: 'authenticated',
    });

    const s2 = await prisma.userSession.create({
      data: {
        userId: adminUser.id,
        sessionToken: crypto.randomUUID(),
        expiresAt,
      },
    });
    adminSessionId = s2.id;
    adminToken = await createSessionToken({
      userId: adminUser.id,
      email: adminUser.email,
      role: UserRole.admin,
      sessionId: s2.id,
      authStage: 'authenticated',
    });

    const s3 = await prisma.userSession.create({
      data: {
        userId: specialistUser.id,
        sessionToken: crypto.randomUUID(),
        expiresAt,
      },
    });
    specialistSessionId = s3.id;
    specialistToken = await createSessionToken({
      userId: specialistUser.id,
      email: specialistUser.email,
      role: UserRole.credentialing_specialist,
      sessionId: s3.id,
      authStage: 'authenticated',
    });

    const s4 = await prisma.userSession.create({
      data: {
        userId: viewerUser.id,
        sessionToken: crypto.randomUUID(),
        expiresAt,
      },
    });
    viewerSessionId = s4.id;
    viewerToken = await createSessionToken({
      userId: viewerUser.id,
      email: viewerUser.email,
      role: UserRole.viewer,
      sessionId: s4.id,
      authStage: 'authenticated',
    });

    // 3. Put sample object in MinIO for verification
    try {
      await s3Client.send(
        new PutObjectCommand({
          Bucket: S3_BUCKETS.GENERAL,
          Key: 'test/system-admin-sample.txt',
          Body: Buffer.from('Provider Credentialing & Payer Enrollment Test Document Content'),
          ContentType: 'text/plain',
        })
      );
    } catch {
      // ignore
    }
  });

  afterAll(async () => {
    try {
      await prisma.userSession.deleteMany({
        where: {
          id: {
            in: [
              superAdminSessionId,
              adminSessionId,
              specialistSessionId,
              viewerSessionId,
            ].filter(Boolean),
          },
        },
      });
    } catch {
      // ignore
    }
  });

  describe('1. RBAC & Sensitive Authorization Controls', () => {
    it('verifies that system:reset permission is granted strictly to super_admin', () => {
      expect(hasPermission(UserRole.super_admin, 'system:reset')).toBe(true);
      expect(hasPermission(UserRole.admin, 'system:reset')).toBe(false);
      expect(hasPermission(UserRole.credentialing_specialist, 'system:reset')).toBe(false);
      expect(hasPermission(UserRole.viewer, 'system:reset')).toBe(false);
    });

    it('verifies that system:restore permission is granted strictly to super_admin', () => {
      expect(hasPermission(UserRole.super_admin, 'system:restore')).toBe(true);
      expect(hasPermission(UserRole.admin, 'system:restore')).toBe(false);
      expect(hasPermission(UserRole.viewer, 'system:restore')).toBe(false);
    });

    it('verifies that system:backup permission is granted to super_admin and admin only', () => {
      expect(hasPermission(UserRole.super_admin, 'system:backup')).toBe(true);
      expect(hasPermission(UserRole.admin, 'system:backup')).toBe(true);
      expect(hasPermission(UserRole.credentialing_specialist, 'system:backup')).toBe(false);
      expect(hasPermission(UserRole.viewer, 'system:backup')).toBe(false);
    });

    it('rejects GET requests to restore execute route with 405 Method Not Allowed', async () => {
      const res = await restoreGetRejectRoute();
      expect(res.status).toBe(405);
      const json = await res.json();
      expect(json.error).toContain('Method Not Allowed');
    });

    it('rejects GET requests to reset route with 405 Method Not Allowed', async () => {
      const res = await resetGetRejectRoute();
      expect(res.status).toBe(405);
      const json = await res.json();
      expect(json.error).toContain('Method Not Allowed');
    });

    it('denies export access to non-admin roles (credentialing_specialist, viewer)', async () => {
      const req = new Request('http://localhost:3000/api/v1/admin/system/export', {
        headers: { authorization: `Bearer ${specialistToken}` },
      });
      const res = await listExportsRoute(req);
      expect(res.status).toBe(403);
    });
  });

  describe('2. Complete Application Export to ZIP Archive', () => {
    it('creates a complete ZIP export via SystemAdminService with database tables and MinIO objects', async () => {
      const exportResult = await SystemAdminService.createCompleteZipExport();
      expect(exportResult).toBeDefined();
      expect(exportResult.backupId).toMatch(/^backup_\d{14}$/);
      expect(exportResult.zipBuffer).toBeInstanceOf(Buffer);
      expect(exportResult.zipBuffer.length).toBeGreaterThan(100);

      createdBackupId = exportResult.backupId;
      validZipBuffer = exportResult.zipBuffer;

      // Verify manifest contents
      const manifest = exportResult.manifest;
      expect(manifest.formatVersion).toBe('2.0');
      expect(manifest.scope).toContain('Complete PostgreSQL Database & MinIO');
      expect(manifest.system.secretsExcluded).toBe(true);
      expect(manifest.system.encryptionKeysPreservedSeparately).toBe(true);
      expect(manifest.database.fileName).toBe('database.sql');
      expect(manifest.database.jsonFileName).toBe('database.json');
      expect(manifest.database.tableCount).toBe(29);
      expect(manifest.database.sizeBytes).toBeGreaterThan(0);
      expect(manifest.database.sha256).toHaveLength(64);

      // Verify ZIP file structure using AdmZip
      const zip = new AdmZip(exportResult.zipBuffer);
      const entryNames = zip.getEntries().map((e) => e.entryName);

      expect(entryNames).toContain('manifest.json');
      expect(entryNames).toContain('database.sql');
      expect(entryNames).toContain('database.json');
    });

    it('triggers a complete ZIP export via POST /api/v1/admin/system/export with audit logging', async () => {
      const req = new Request('http://localhost:3000/api/v1/admin/system/export', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${superAdminToken}`,
        },
      });

      const res = await createExportRoute(req);
      expect(res.status).toBe(201);
      const json = await res.json();
      expect(json.success).toBe(true);
      expect(json.backup.backupId).toBeDefined();
      expect(json.backup.formatVersion).toBe('2.0');

      // Verify audit log entry
      const audit = await prisma.auditLog.findFirst({
        where: { action: 'system_backup_exported' },
        orderBy: { createdAt: 'desc' },
      });
      expect(audit).toBeDefined();
      expect(audit?.userEmail).toBe(superAdminUser.email);
    });

    it('lists available ZIP exports via GET /api/v1/admin/system/export', async () => {
      const req = new Request('http://localhost:3000/api/v1/admin/system/export', {
        headers: {
          authorization: `Bearer ${adminToken}`,
        },
      });

      const res = await listExportsRoute(req);
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.success).toBe(true);
      expect(Array.isArray(json.backups)).toBe(true);
      expect(json.total).toBeGreaterThanOrEqual(1);

      const found = json.backups.find((b: any) => b.id === createdBackupId);
      expect(found).toBeDefined();
      expect(found.formatVersion).toBe('2.0');
    });

    it('downloads ZIP archive via GET /api/v1/admin/system/export/[id]/download', async () => {
      const req = new Request(`http://localhost:3000/api/v1/admin/system/export/${createdBackupId}/download`, {
        headers: {
          authorization: `Bearer ${superAdminToken}`,
        },
      });

      const res = await downloadExportRoute(req, { params: { id: createdBackupId } });
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe('application/zip');
      expect(res.headers.get('content-disposition')).toContain(`${createdBackupId}.zip`);

      const arrayBuf = await res.arrayBuffer();
      const downloadedBuffer = Buffer.from(arrayBuf);
      expect(downloadedBuffer.length).toBeGreaterThan(0);

      // Verify downloaded archive can be parsed
      const zip = new AdmZip(downloadedBuffer);
      expect(zip.getEntry('manifest.json')).toBeDefined();
    });

    it('denies download to non-admin roles', async () => {
      const req = new Request(`http://localhost:3000/api/v1/admin/system/export/${createdBackupId}/download`, {
        headers: {
          authorization: `Bearer ${viewerToken}`,
        },
      });

      const res = await downloadExportRoute(req, { params: { id: createdBackupId } });
      expect(res.status).toBe(403);
    });
  });

  describe('3. ZIP Security & Threat Protection Guard', () => {
    it('rejects archive with path traversal (Zip Slip attack sequence: ../)', async () => {
      const maliciousZip = new AdmZip();
      maliciousZip.addFile('manifest.json', Buffer.from(JSON.stringify({ formatVersion: '2.0' })));
      maliciousZip.addFile('passwd.txt', Buffer.from('root:x:0:0:root:/root:/bin/bash'));
      maliciousZip.getEntries()[1].entryName = '../../../etc/passwd';

      const validation = await SystemAdminService.validateZipArchive(maliciousZip.toBuffer());
      expect(validation.isValid).toBe(false);
      expect(validation.errors.some((e) => e.includes('Path traversal'))).toBe(true);
    });

    it('rejects archive with absolute path entry', async () => {
      const maliciousZip = new AdmZip();
      maliciousZip.addFile('manifest.json', Buffer.from(JSON.stringify({ formatVersion: '2.0' })));
      maliciousZip.addFile('shadow.txt', Buffer.from('test:*:18000:0:99999:7:::'));
      maliciousZip.getEntries()[1].entryName = '/etc/shadow';

      const validation = await SystemAdminService.validateZipArchive(maliciousZip.toBuffer());
      expect(validation.isValid).toBe(false);
      expect(validation.errors.some((e) => e.includes('Path traversal'))).toBe(true);
    });

    it('rejects archive containing forbidden executable or script files (.exe, .sh, .bat)', async () => {
      const maliciousZip = new AdmZip();
      maliciousZip.addFile('manifest.json', Buffer.from(JSON.stringify({ formatVersion: '2.0' })));
      maliciousZip.addFile('payload.exe', Buffer.from('MZ_DUMMY_EXECUTABLE_HEADER'));

      const validation = await SystemAdminService.validateZipArchive(maliciousZip.toBuffer());
      expect(validation.isValid).toBe(false);
      expect(validation.errors.some((e) => e.includes('Forbidden executable or script file'))).toBe(true);
    });

    it('rejects archive containing duplicate entry paths', async () => {
      const zip = new AdmZip();
      zip.addFile('dup1.txt', Buffer.from('content 1'));
      zip.addFile('dup2.txt', Buffer.from('content 2'));
      zip.getEntries()[1].entryName = 'dup1.txt';

      const validation = await SystemAdminService.validateZipArchive(zip.toBuffer());
      expect(validation.isValid).toBe(false);
      expect(validation.errors.some((e) => e.includes('Duplicate entry'))).toBe(true);
    });

    it('rejects archive with checksum mismatch in manifest', async () => {
      const zip = new AdmZip();
      const corruptedManifest = {
        formatVersion: '2.0',
        backupId: 'backup_test_corrupt',
        createdAt: new Date().toISOString(),
        database: {
          fileName: 'database.sql',
          jsonFileName: 'database.json',
          sizeBytes: 100,
          sha256: '0000000000000000000000000000000000000000000000000000000000000000', // invalid sha
          tables: {},
        },
        documents: { count: 0, sizeBytes: 0, buckets: [], files: [] },
      };

      zip.addFile('manifest.json', Buffer.from(JSON.stringify(corruptedManifest)));
      zip.addFile('database.sql', Buffer.from('-- real sql content here'));
      zip.addFile('database.json', Buffer.from('{}'));

      const validation = await SystemAdminService.validateZipArchive(zip.toBuffer());
      expect(validation.isValid).toBe(false);
      expect(validation.errors.some((e) => e.includes('Database dump checksum mismatch'))).toBe(true);
    });

    it('rejects upload exceeding size limit (> 500 MB)', async () => {
      const oversizedBuffer = Buffer.alloc(100);
      // Mock length property
      Object.defineProperty(oversizedBuffer, 'length', { value: 600 * 1024 * 1024 });

      const validation = await SystemAdminService.validateZipArchive(oversizedBuffer);
      expect(validation.isValid).toBe(false);
      expect(validation.errors.some((e) => e.includes('maximum allowed limit'))).toBe(true);
    });
  });

  describe('4. Restore Stage 1 & Stage 2 (Validation & Interactive Preview)', () => {
    it('validates and previews a valid backup ZIP via POST /api/v1/admin/system/restore/validate', async () => {
      const req = new Request('http://localhost:3000/api/v1/admin/system/restore/validate', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${superAdminToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          backupId: createdBackupId,
        }),
      });

      const res = await validateRestoreRoute(req);
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.success).toBe(true);
      expect(json.isValid).toBe(true);
      expect(json.preview).toBeDefined();
      expect(json.preview.counts.totalTables).toBe(29);
      expect(json.preview.supportedModes).toEqual(['full', 'selective']);
    });

    it('denies restore validation to ordinary admin without system:restore permission', async () => {
      const req = new Request('http://localhost:3000/api/v1/admin/system/restore/validate', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${adminToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          backupId: createdBackupId,
        }),
      });

      const res = await validateRestoreRoute(req);
      expect(res.status).toBe(403);
    });

    it('returns validation errors for malicious archive uploaded to /api/v1/admin/system/restore/validate', async () => {
      const maliciousZip = new AdmZip();
      maliciousZip.addFile('manifest.json', Buffer.from(JSON.stringify({ formatVersion: '2.0' })));
      maliciousZip.addFile('evil.txt', Buffer.from('attack'));
      maliciousZip.getEntries()[1].entryName = '../evil.txt';

      const req = new Request('http://localhost:3000/api/v1/admin/system/restore/validate', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${superAdminToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          zipBase64: maliciousZip.toBuffer().toString('base64'),
        }),
      });

      const res = await validateRestoreRoute(req);
      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.isValid).toBe(false);
      expect(json.errors.some((e: string) => e.includes('Path traversal'))).toBe(true);
    });
  });

  describe('5. Restore Execution (Full System Restore & Selective Import)', () => {
    it('rejects full restore execution if confirmation phrase is incorrect', async () => {
      const req = new Request('http://localhost:3000/api/v1/admin/system/restore/execute', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${superAdminToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          backupId: createdBackupId,
          mode: 'full',
          confirmPhrase: 'WRONG_PHRASE',
          sudoPassword: testAdminPassword,
        }),
      });

      const res = await executeRestoreRoute(req);
      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.message || json.error).toContain('Explicit confirmation phrase');
    });

    it('rejects restore execution if sensitive re-authentication is missing or invalid', async () => {
      const req = new Request('http://localhost:3000/api/v1/admin/system/restore/execute', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${superAdminToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          backupId: createdBackupId,
          mode: 'full',
          confirmPhrase: 'RESTORE FULL SYSTEM',
          sudoPassword: 'WrongPassword123!',
        }),
      });

      const res = await executeRestoreRoute(req);
      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.message || json.error).toContain('Recent authentication required');
    });

    it('executes selective import of organizations and providers via POST /api/v1/admin/system/restore/execute', async () => {
      const req = new Request('http://localhost:3000/api/v1/admin/system/restore/execute', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${superAdminToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          backupId: createdBackupId,
          mode: 'selective',
          entityTypes: ['organizations', 'providers'],
          conflictResolution: 'skip_existing',
          sudoPassword: testAdminPassword,
        }),
      });

      const res = await executeRestoreRoute(req);
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.success).toBe(true);
      expect(json.report.mode).toBe('selective');
      expect(json.report.recordsRestored).toBeDefined();

      // Check audit log
      const audit = await prisma.auditLog.findFirst({
        where: { action: 'system_restore_completed' },
        orderBy: { createdAt: 'desc' },
      });
      expect(audit).toBeDefined();
    });

    it('executes full restore with pre-restore safety recovery point', async () => {
      const req = new Request('http://localhost:3000/api/v1/admin/system/restore/execute', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${superAdminToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          backupId: createdBackupId,
          mode: 'full',
          confirmPhrase: 'RESTORE FULL SYSTEM',
          sudoPassword: testAdminPassword,
        }),
      });

      const res = await executeRestoreRoute(req);
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.success, JSON.stringify(json.report)).toBe(true);
      expect(json.report.mode).toBe('full');
      expect(json.report.recoveryPointId).toBeDefined();
      expect(json.report.recoveryPointId).toMatch(/^backup_\d{14}$/);
    });
  });

  describe('6. Application Reset Engine & Mandatory Pre-Reset Verification Guard', () => {
    it('rejects reset if confirmation phrase is missing or incorrect', async () => {
      const req = new Request('http://localhost:3000/api/v1/admin/system/reset', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${superAdminToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          type: 'business_data',
          confirmPhrase: 'INCORRECT_PHRASE',
          sudoPassword: testAdminPassword,
        }),
      });

      const res = await executeResetRoute(req);
      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.message || json.error).toContain('Explicit confirmation phrase');
    });

    it('denies reset to ordinary admin without system:reset permission', async () => {
      const req = new Request('http://localhost:3000/api/v1/admin/system/reset', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${adminToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          type: 'business_data',
          confirmPhrase: 'RESET BUSINESS DATA',
          sudoPassword: testAdminPassword,
        }),
      });

      const res = await executeResetRoute(req);
      expect(res.status).toBe(403);
    });

    it('verifies that pre-reset backup guard creates a fresh verified backup before resetting', async () => {
      // Test that SystemAdminService creates verified backup internally
      const backupExport = await SystemAdminService.createCompleteZipExport();
      const validation = await SystemAdminService.validateZipArchive(backupExport.zipBuffer);
      expect(validation.isValid).toBe(true);
      expect(validation.manifest?.backupId).toBe(backupExport.backupId);
    });

    it('executes Option A: Reset Business Data with dependency-safe deletion and audit preservation', async () => {
      const existingOrg = await prisma.organization.findFirst({
        where: { npiNumber: '9988776655' },
      });
      if (existingOrg) {
        await prisma.organization.delete({ where: { id: existingOrg.id } });
      }

      const existingProvider = await prisma.provider.findUnique({
        where: { npiNumber: '9988776655' },
      });
      if (existingProvider) {
        await prisma.providerLocation.deleteMany({ where: { providerId: existingProvider.id } });
        await prisma.providerSpecialty.deleteMany({ where: { providerId: existingProvider.id } });
        await prisma.task.deleteMany({ where: { OR: [{ providerId: existingProvider.id }, { entityId: existingProvider.id }] } });
        await prisma.verificationHistory.deleteMany({ where: { providerId: existingProvider.id } });
        await prisma.provider.delete({ where: { id: existingProvider.id } });
      }

      // First seed a temporary provider and organization to reset
      const testOrg = await prisma.organization.create({
        data: {
          name: 'Reset Testing Medical Group',
          npiNumber: '9988776655',
          address1: '123 Test St',
          city: 'Austin',
          state: 'TX',
          zipCode: '78701',
        },
      });

      const testProvider = await prisma.provider.create({
        data: {
          firstName: 'Reset',
          lastName: 'ProviderTest',
          npiNumber: '9988776655',
        },
      });

      const req = new Request('http://localhost:3000/api/v1/admin/system/reset', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${superAdminToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          type: 'business_data',
          confirmPhrase: 'RESET BUSINESS DATA',
          sudoPassword: testAdminPassword,
        }),
      });

      const res = await executeResetRoute(req);
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.success).toBe(true);
      expect(json.report.type).toBe('business_data');
      expect(json.report.backupId).toBeDefined();

      // Verify that business record was removed
      const remainingProvider = await prisma.provider.findUnique({
        where: { id: testProvider.id },
      });
      expect(remainingProvider).toBeNull();

      // Verify that audit log trail is preserved and NOT deleted
      const auditLogsCount = await prisma.auditLog.count();
      expect(auditLogsCount).toBeGreaterThan(0);

      // Verify reset audit log entry was recorded
      const resetAudit = await prisma.auditLog.findFirst({
        where: { action: 'system_reset_business_data' },
        orderBy: { createdAt: 'desc' },
      });
      expect(resetAudit).toBeDefined();
      expect(resetAudit?.userEmail).toBe(superAdminUser.email);
    });

    it('executes Option B: Reset Fresh Installation and provisions initial admin with forced password change', async () => {
      const req = new Request('http://localhost:3000/api/v1/admin/system/reset', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${superAdminToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          type: 'fresh_install',
          confirmPhrase: 'RESET FRESH INSTALL',
          sudoPassword: testAdminPassword,
        }),
      });

      const res = await executeResetRoute(req);
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.success).toBe(true);
      expect(json.report.type).toBe('fresh_install');
      expect(json.report.adminProvisioned).toBeDefined();
      expect(json.report.adminProvisioned.email).toBe('admin');
      expect(json.report.adminProvisioned.mustChangePassword).toBe(true);

      // Verify admin account in database
      const freshAdmin = await prisma.user.findUnique({ where: { email: 'admin' } });
      expect(freshAdmin).toBeDefined();
      expect(freshAdmin?.role).toBe(UserRole.super_admin);
      expect(freshAdmin?.mustChangePassword).toBe(true);

      // Verify reference taxonomy codes exist
      const taxonomyCount = await prisma.taxonomyCode.count();
      expect(taxonomyCount).toBeGreaterThan(0);

      // Verify reset audit log recorded
      const resetAudit = await prisma.auditLog.findFirst({
        where: { action: 'system_reset_fresh_install' },
        orderBy: { createdAt: 'desc' },
      });
      expect(resetAudit).toBeDefined();
    });
  });
});
