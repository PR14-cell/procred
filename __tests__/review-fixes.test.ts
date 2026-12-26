import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import crypto from 'crypto';
import AdmZip from 'adm-zip';
import {
  encodeDatabaseJsonValue,
  decodeDatabaseJsonValue,
} from '../src/lib/system/database-serialization';
import {
  buildCredentialExpirationEmail,
  buildRevalidationDueEmail,
  buildTaskAlertEmail,
  buildDailyDigestEmail,
} from '../src/lib/email/email-service';
import { validateJwtSecret } from '../src/lib/auth/secrets';
import { encrypt, decrypt } from '../src/lib/encryption/aes';
import { SystemAdminService } from '../src/lib/system/system-admin-service';
import { BackupService } from '../src/lib/backup/backup-service';
import { triggerJob } from '../src/lib/queue/job-manager';
import { isSecureContext } from '../src/lib/auth/cookies';
import { middleware } from '../src/middleware';
import { NextRequest } from 'next/server';

describe('Code Review Security & Correctness Regression Tests', () => {
  const originalEncKey = process.env.ENCRYPTION_KEY;
  const originalPrevKey = process.env.ENCRYPTION_KEY_PREVIOUS;

  beforeAll(() => {
    process.env.ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
    delete process.env.ENCRYPTION_KEY_PREVIOUS;
  });

  afterAll(() => {
    if (originalEncKey !== undefined) process.env.ENCRYPTION_KEY = originalEncKey;
    else delete process.env.ENCRYPTION_KEY;
    if (originalPrevKey !== undefined) process.env.ENCRYPTION_KEY_PREVIOUS = originalPrevKey;
    else delete process.env.ENCRYPTION_KEY_PREVIOUS;
  });

  describe('database-serialization BigInt & Binary round-trip', () => {
    it('encodes and decodes BigInt, Buffer, Uint8Array, Date, and Decimal-like values', () => {
      const sample = {
        fileSize: BigInt('9007199254740993'),
        bytes: Buffer.from('secret-bytes'),
        u8: new Uint8Array([1, 2, 3, 4]),
        createdAt: new Date('2026-10-25T00:00:00.000Z'),
        amount: {
          toFixed: () => '1000000.00',
          toString: () => '1000000',
        },
      };

      const encoded = encodeDatabaseJsonValue(sample);
      const serialized = JSON.stringify(encoded);
      const decoded = decodeDatabaseJsonValue(JSON.parse(serialized)) as Record<string, unknown>;

      expect(decoded.fileSize).toBe(BigInt('9007199254740993'));
      expect(Buffer.isBuffer(decoded.bytes)).toBe(true);
      expect((decoded.bytes as Buffer).toString()).toBe('secret-bytes');
      expect(Buffer.isBuffer(decoded.u8)).toBe(true);
      expect(Array.from(decoded.u8 as Buffer)).toEqual([1, 2, 3, 4]);
      expect(decoded.createdAt).toBe('2026-10-25T00:00:00.000Z');
      expect(decoded.amount).toBe('1000000');
    });
  });

  describe('email-service HTML escaping', () => {
    const xss = '<script>alert("xss")</script>';

    it('escapes HTML tags across all email builders', () => {
      const exp = buildCredentialExpirationEmail({
        providerName: xss,
        credentialTitle: xss,
        identifier: xss,
        expirationDate: xss,
        daysRemaining: 5,
        isExpired: false,
      });
      expect(exp.html).not.toContain('<script>');
      expect(exp.html).toContain('&lt;script&gt;');

      const rev = buildRevalidationDueEmail({
        providerName: xss,
        payerName: xss,
        revalidationDate: xss,
        daysRemaining: 10,
      });
      expect(rev.html).not.toContain('<script>');
      expect(rev.html).toContain('&lt;script&gt;');

      const task = buildTaskAlertEmail({
        title: xss,
        description: xss,
        priority: xss,
        dueDate: xss,
        isOverdue: true,
      });
      expect(task.html).not.toContain('<script>');
      expect(task.html).toContain('&lt;script&gt;');

      const digest = buildDailyDigestEmail({
        recipientName: xss,
        dateString: xss,
        items: [{ type: 'Task', title: xss, detail: xss, urgency: 'critical' }],
      });
      expect(digest.html).not.toContain('<script>');
      expect(digest.html).toContain('&lt;script&gt;');
    });
  });

  describe('validateJwtSecret error hygiene', () => {
    it('does not leak the rejected secret value in error messages', () => {
      const candidate = 'super_unique_secret_change_me_1234567890_abcdef';
      expect(() => validateJwtSecret(candidate)).toThrow();
      try {
        validateJwtSecret(candidate);
      } catch (err) {
        expect((err as Error).message).not.toContain(candidate);
      }
    });
  });

  describe('AES-256-GCM strict context binding', () => {
    it('rejects uncontexted v2 ciphertext when explicit context is required', () => {
      const noContextCipher = encrypt('123-45-6789');
      expect(() => decrypt(noContextCipher, 'provider.ssn')).toThrow();
    });

    it('rejects mismatched explicit context', () => {
      const ssnCipher = encrypt('123-45-6789', 'provider.ssn');
      expect(() => decrypt(ssnCipher, 'organization.taxId')).toThrow();
      expect(decrypt(ssnCipher, 'provider.ssn')).toBe('123-45-6789');
    });
  });

  describe('backup path traversal & command injection rejection', () => {
    it('rejects unsafe backupId values in SystemAdminService and BackupService', async () => {
      const badIds = ['../../etc/passwd', 'a/b', 'a\\b', 'backup"; id #', 'backup$(whoami)'];
      for (const id of badIds) {
        await expect(SystemAdminService.getBackupZipBuffer(id)).rejects.toThrow(/Invalid backup identifier/i);
        await expect(BackupService.getBackup(id)).rejects.toThrow(/Invalid backup identifier/i);
        await expect(BackupService.getBackupArchiveBuffer(id)).rejects.toThrow(/Invalid backup identifier/i);
        await expect(BackupService.verifyBackupIntegrity(id)).rejects.toThrow(/Invalid backup identifier/i);
      }
    });

    it('detects tampered database.json checksum in validateZipArchive', async () => {
      const sqlBuf = Buffer.from('BEGIN; COMMIT;', 'utf8');
      const originalJsonBuf = Buffer.from('{"providers":[]}', 'utf8');
      const tamperedJsonBuf = Buffer.from('{"providers":[{"id":"evil"}]}', 'utf8');
      const sqlSha = crypto.createHash('sha256').update(sqlBuf).digest('hex');
      const jsonSha = crypto.createHash('sha256').update(originalJsonBuf).digest('hex');

      const zip = new AdmZip();
      zip.addFile('database.sql', sqlBuf);
      zip.addFile('database.json', tamperedJsonBuf);
      zip.addFile(
        'manifest.json',
        Buffer.from(
          JSON.stringify({
            formatVersion: '2.0',
            backupId: 'backup_test',
            createdAt: new Date().toISOString(),
            appVersion: '1.0.2',
            schemaVersion: '20261029100000',
            scope: 'test',
            database: {
              fileName: 'database.sql',
              jsonFileName: 'database.json',
              sizeBytes: sqlBuf.length + originalJsonBuf.length,
              sha256: sqlSha,
              jsonSha256: jsonSha,
              tableCount: 1,
              tables: {},
            },
            documents: { count: 0, sizeBytes: 0, buckets: [], files: [] },
            system: {
              secretsExcluded: true,
              encryptionKeysPreservedSeparately: true,
              auditRecordsPreserved: true,
              exclusions: [],
            },
          }),
          'utf8'
        )
      );

      const res = await SystemAdminService.validateZipArchive(zip.toBuffer());
      expect(res.isValid).toBe(false);
      expect(res.errors.some((e) => e.includes('database.json'))).toBe(true);
    });
  });

  describe('job-manager jobName allowlist', () => {
    it('rejects unsupported job names', async () => {
      await expect(triggerJob('email-dispatch', 'arbitrary-untrusted-job')).rejects.toThrow(
        /Unsupported job/i
      );
    });
  });

  describe('any-IP hosting, cookie security, and reverse-proxy redirects', () => {
    it('honors COOKIE_SECURE=false even in production and auto-detects HTTP vs HTTPS per request', () => {
      const prevNodeEnv = process.env.NODE_ENV;
      const prevCookieSecure = process.env.COOKIE_SECURE;
      try {
        (process.env as Record<string, string | undefined>).NODE_ENV = 'production';
        process.env.COOKIE_SECURE = 'false';
        expect(isSecureContext(new Request('http://203.0.113.10:3080/api/v1/auth/login'))).toBe(false);

        process.env.COOKIE_SECURE = 'auto';
        expect(isSecureContext(new Request('http://192.168.1.50:3080/api/v1/auth/login'))).toBe(false);
        expect(isSecureContext(new Request('http://203.0.113.10:3080/api/v1/auth/login'))).toBe(false);
        expect(
          isSecureContext(
            new Request('http://127.0.0.1:3000/api/v1/auth/login', {
              headers: { 'x-forwarded-proto': 'https' },
            })
          )
        ).toBe(true);
      } finally {
        (process.env as Record<string, string | undefined>).NODE_ENV = prevNodeEnv;
        if (prevCookieSecure !== undefined) process.env.COOKIE_SECURE = prevCookieSecure;
        else delete process.env.COOKIE_SECURE;
      }
    });

    it('redirects unauthenticated requests using the public Host/X-Forwarded-Host instead of 0.0.0.0:3000', async () => {
      const prevSecret = process.env.NEXTAUTH_SECRET;
      process.env.NEXTAUTH_SECRET = 'test_secret_for_middleware_redirect_check_min_32';
      try {
        const req = new NextRequest('http://0.0.0.0:3000/dashboard', {
          headers: {
            host: '192.168.100.25:3080',
            'x-forwarded-host': '192.168.100.25:3080',
            'x-forwarded-proto': 'http',
          },
        });
        const res = await middleware(req);
        expect(res.status).toBe(307);
        expect(res.headers.get('location')).toBe('http://192.168.100.25:3080/login');

        const csrfReq = new NextRequest('http://0.0.0.0:3000/api/v1/auth/login', {
          method: 'POST',
          headers: {
            host: '127.0.0.1:3000',
            'x-forwarded-host': 'app.example.org',
            'x-forwarded-proto': 'https',
            origin: 'https://app.example.org',
          },
        });
        const csrfRes = await middleware(csrfReq);
        expect(csrfRes.status).not.toBe(403);
      } finally {
        if (prevSecret !== undefined) process.env.NEXTAUTH_SECRET = prevSecret;
        else delete process.env.NEXTAUTH_SECRET;
      }
    });
  });
});
