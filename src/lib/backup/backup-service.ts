import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { execFileSync } from 'child_process';
import { prisma } from '@/lib/db/prisma';
import { s3Client, S3_BUCKETS } from '@/lib/storage/s3';
import {
  ListObjectsV2Command,
  GetObjectCommand,
  PutObjectCommand,
} from '@aws-sdk/client-s3';
import { Readable } from 'stream';
import AdmZip from 'adm-zip';

const SAFE_BACKUP_ID_REGEX = /^[a-zA-Z0-9._-]+$/;

function resolveSafeBackupPath(backupId: string, suffix = ''): string {
  if (!backupId || !SAFE_BACKUP_ID_REGEX.test(backupId) || backupId.includes('..')) {
    throw new Error('Invalid backup identifier.');
  }
  const root = path.resolve(getBackupsRoot());
  const target = path.resolve(root, `${backupId}${suffix}`);
  if (!target.startsWith(root + path.sep)) {
    throw new Error('Invalid backup path.');
  }
  return target;
}

export interface BackupManifest {
  id: string;
  createdAt: string;
  version: string;
  status: 'completed' | 'failed' | 'in_progress';
  scope: string;
  database: {
    fileName: string;
    sizeBytes: number;
    sha256: string;
    tableCount?: number;
  };
  documents: {
    count: number;
    sizeBytes: number;
    buckets: string[];
    files: Array<{
      bucket: string;
      key: string;
      sizeBytes: number;
      sha256: string;
    }>;
  };
  system: {
    schemaVersion: string;
    secretsExcluded: boolean;
    encryptionKeysPreservedSeparately: boolean;
  };
  error?: string;
}

export interface BackupSummary {
  id: string;
  createdAt: string;
  status: string;
  totalSizeBytes: number;
  databaseSizeBytes: number;
  documentsCount: number;
  documentsSizeBytes: number;
  isVerified?: boolean;
}

let _cachedBackupsRoot: string | null = null;
function getBackupsRoot(): string {
  if (_cachedBackupsRoot) return _cachedBackupsRoot;
  if (process.env.BACKUP_DIR) {
    _cachedBackupsRoot = path.resolve(process.env.BACKUP_DIR);
    return _cachedBackupsRoot;
  }
  const defaultDir = path.resolve(process.cwd(), 'backups');
  try {
    if (!fs.existsSync(defaultDir)) {
      fs.mkdirSync(defaultDir, { recursive: true });
    }
    fs.accessSync(defaultDir, fs.constants.W_OK);
    _cachedBackupsRoot = defaultDir;
    return defaultDir;
  } catch {
    const tmpDir = path.resolve('/tmp', 'backups');
    if (!fs.existsSync(tmpDir)) {
      try {
        fs.mkdirSync(tmpDir, { recursive: true });
      } catch {
        // ignore
      }
    }
    _cachedBackupsRoot = tmpDir;
    return tmpDir;
  }
}

function ensureBackupsDir(): string {
  const root = getBackupsRoot();
  if (!fs.existsSync(root)) {
    fs.mkdirSync(root, { recursive: true });
  }
  return root;
}

function computeFileSha256(filePath: string): string {
  const fileBuffer = fs.readFileSync(filePath);
  return crypto.createHash('sha256').update(fileBuffer).digest('hex');
}

async function streamToBuffer(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks);
}

export class BackupService {
  /**
   * Generates a coordinated backup of PostgreSQL and MinIO documents.
   */
  static async createCoordinatedBackup(): Promise<BackupManifest> {
    ensureBackupsDir();
    const timestamp = new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 17);
    const suffix = crypto.randomBytes(3).toString('hex');
    const backupId = `backup_${timestamp}_${suffix}`;
    const backupDir = resolveSafeBackupPath(backupId);
    fs.mkdirSync(backupDir, { recursive: true });

    const manifest: BackupManifest = {
      id: backupId,
      createdAt: new Date().toISOString(),
      version: '1.0',
      status: 'in_progress',
      scope: 'PostgreSQL Database & MinIO Document Storage',
      database: {
        fileName: 'database.sql',
        sizeBytes: 0,
        sha256: '',
      },
      documents: {
        count: 0,
        sizeBytes: 0,
        buckets: [S3_BUCKETS.CREDENTIALS, S3_BUCKETS.ENROLLMENTS, S3_BUCKETS.GENERAL],
        files: [],
      },
      system: {
        schemaVersion: '20261029100000',
        secretsExcluded: true,
        encryptionKeysPreservedSeparately: true,
      },
    };

    try {
      // 1. PostgreSQL Database Dump
      const dbDumpPath = path.join(backupDir, 'database.sql');
      let dumpSucceeded = false;

      // Try docker compose pg_dump command without shell interpolation
      try {
        const dumpOutput = execFileSync(
          'docker',
          ['compose', 'exec', '-T', 'postgres', 'pg_dump', '-U', 'credentialing_admin', '-d', 'credentialing'],
          { maxBuffer: 100 * 1024 * 1024, timeout: 30000, encoding: 'utf8' }
        );
        if (dumpOutput && dumpOutput.length > 100) {
          fs.writeFileSync(dbDumpPath, dumpOutput, 'utf8');
          dumpSucceeded = true;
        }
      } catch {
        // Fallback or test environment
      }

      // Fallback: If CLI dump not feasible or in mock/test environment, generate SQL backup via Prisma
      if (!dumpSucceeded) {
        let fallbackSql = '-- Automated Database Export\nBEGIN;\n';
        const tables = [
          'taxonomy_codes',
          'credential_expiration_rules',
          'system_settings',
          'users',
          'user_recovery_codes',
          'organizations',
          'providers',
          'locations',
          'payers',
          'provider_organizations',
          'provider_locations',
          'provider_specialties',
          'state_licenses',
          'dea_registrations',
          'board_certifications',
          'malpractice_insurance',
          'caqh_profiles',
          'documents',
          'document_versions',
          'payer_enrollments',
          'enrollment_status_history',
          'enrollment_follow_ups',
          'tasks',
          'notes',
          'verification_history',
          'notifications',
          'notification_preferences',
          'audit_logs',
        ];

        for (const table of tables) {
          const rows: any[] = await prisma.$queryRawUnsafe(`SELECT * FROM "${table}"`);
          fallbackSql += `-- Table: ${table} (${rows.length} rows)\n`;
          if (rows.length > 0) {
            for (const row of rows) {
              const keys = Object.keys(row);
              const cols = keys.map((k) => `"${k}"`).join(', ');
              const vals = keys
                .map((k) => {
                  const v = row[k];
                  if (v === null || v === undefined) return 'NULL';
                  if (typeof v === 'bigint') return v.toString();
                  if (v instanceof Date) return `'${v.toISOString()}'`;
                  if (Buffer.isBuffer(v)) return `'\\x${v.toString('hex')}'`;
                  if (v instanceof Uint8Array) return `'\\x${Buffer.from(v).toString('hex')}'`;
                  if (Array.isArray(v)) {
                    const inner = v
                      .map((item) =>
                        typeof item === 'string'
                          ? `"${item.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
                          : item
                      )
                      .join(',');
                    return `'{${inner.replace(/'/g, "''")}}'`;
                  }
                  if (
                    typeof v === 'object' &&
                    typeof (v as { toFixed?: unknown }).toFixed === 'function'
                  ) {
                    return String(v);
                  }
                  if (typeof v === 'object') return `'${JSON.stringify(v).replace(/'/g, "''")}'`;
                  if (typeof v === 'boolean' || typeof v === 'number') return v;
                  return `'${String(v).replace(/'/g, "''")}'`;
                })
                .join(', ');
              fallbackSql += `INSERT INTO "${table}" (${cols}) VALUES (${vals}) ON CONFLICT DO NOTHING;\n`;
            }
          }
        }
        fallbackSql += 'COMMIT;\n';
        fs.writeFileSync(dbDumpPath, fallbackSql, 'utf8');
      }

      const dbStats = fs.statSync(dbDumpPath);
      manifest.database.sizeBytes = dbStats.size;
      manifest.database.sha256 = computeFileSha256(dbDumpPath);

      // 2. MinIO Document Storage Snapshot
      const docsDir = path.join(backupDir, 'documents');
      fs.mkdirSync(docsDir, { recursive: true });

      const bucketsToBackup = [S3_BUCKETS.CREDENTIALS, S3_BUCKETS.ENROLLMENTS, S3_BUCKETS.GENERAL];
      let totalDocCount = 0;
      let totalDocBytes = 0;

      for (const bucket of bucketsToBackup) {
        try {
          let continuationToken: string | undefined;
          do {
            const listRes = await s3Client.send(
              new ListObjectsV2Command({
                Bucket: bucket,
                ContinuationToken: continuationToken,
              })
            );
            const objects = listRes.Contents || [];

            for (const obj of objects) {
              if (!obj.Key || obj.Key.endsWith('/')) continue;

              try {
                const getRes = await s3Client.send(
                  new GetObjectCommand({ Bucket: bucket, Key: obj.Key })
                );
                if (getRes.Body) {
                  const buffer = await streamToBuffer(getRes.Body as Readable);
                  const localDocPath = path.resolve(docsDir, bucket, obj.Key);
                  if (!localDocPath.startsWith(path.resolve(docsDir) + path.sep)) {
                    console.warn(`Skipping unsafe S3 key ${bucket}/${obj.Key}`);
                    continue;
                  }
                  fs.mkdirSync(path.dirname(localDocPath), { recursive: true });
                  fs.writeFileSync(localDocPath, buffer);

                  const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
                  manifest.documents.files.push({
                    bucket,
                    key: obj.Key,
                    sizeBytes: buffer.length,
                    sha256,
                  });

                  totalDocCount++;
                  totalDocBytes += buffer.length;
                }
              } catch (objErr) {
                console.warn(`Could not snapshot document ${bucket}/${obj.Key}:`, objErr);
              }
            }

            continuationToken = listRes.IsTruncated ? listRes.NextContinuationToken : undefined;
          } while (continuationToken);
        } catch {
          // Bucket might be empty or uninitialized
        }
      }

      manifest.documents.count = totalDocCount;
      manifest.documents.sizeBytes = totalDocBytes;
      manifest.status = 'completed';

      // 3. Write Manifest
      const manifestPath = path.join(backupDir, 'manifest.json');
      fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');

      return manifest;
    } catch (err: unknown) {
      manifest.status = 'failed';
      manifest.error = err instanceof Error ? err.message : 'Unknown backup error';
      fs.writeFileSync(
        path.join(backupDir, 'manifest.json'),
        JSON.stringify(manifest, null, 2),
        'utf8'
      );
      throw err;
    }
  }

  /**
   * Lists all existing backups with metadata and verification status.
   */
  static async listBackups(): Promise<BackupSummary[]> {
    ensureBackupsDir();
    const root = getBackupsRoot();
    const entries = fs.readdirSync(root, { withFileTypes: true });
    const summaries: BackupSummary[] = [];

    for (const entry of entries) {
      if (entry.isDirectory()) {
        const manifestPath = path.join(root, entry.name, 'manifest.json');
        if (fs.existsSync(manifestPath)) {
          try {
            const manifest: BackupManifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
            summaries.push({
              id: manifest.id,
              createdAt: manifest.createdAt,
              status: manifest.status,
              totalSizeBytes: manifest.database.sizeBytes + manifest.documents.sizeBytes,
              databaseSizeBytes: manifest.database.sizeBytes,
              documentsCount: manifest.documents.count,
              documentsSizeBytes: manifest.documents.sizeBytes,
            });
          } catch {
            // Corrupt manifest
          }
        }
      } else if (entry.isFile() && entry.name.endsWith('.zip')) {
        const filePath = path.join(root, entry.name);
        const stats = fs.statSync(filePath);
        const backupId = entry.name.replace(/\.zip$/, '');
        try {
          const zip = new AdmZip(filePath);
          const manifestEntry = zip.getEntry('manifest.json');
          if (manifestEntry) {
            const manifest: any = JSON.parse(manifestEntry.getData().toString('utf8'));
            summaries.push({
              id: manifest.backupId || backupId,
              createdAt: manifest.createdAt || stats.mtime.toISOString(),
              status: manifest.status || 'completed',
              totalSizeBytes: stats.size,
              databaseSizeBytes: manifest.database?.sizeBytes || 0,
              documentsCount: manifest.documents?.count || 0,
              documentsSizeBytes: manifest.documents?.sizeBytes || 0,
              isVerified: false,
            });
            continue;
          }
        } catch {
          // fallback
        }
        summaries.push({
          id: backupId,
          createdAt: stats.mtime.toISOString(),
          status: 'completed',
          totalSizeBytes: stats.size,
          databaseSizeBytes: stats.size,
          documentsCount: 0,
          documentsSizeBytes: 0,
        });
      } else if (entry.isFile() && entry.name.endsWith('.sql.gz')) {
        // Legacy backup file compatibility
        const stats = fs.statSync(path.join(root, entry.name));
        summaries.push({
          id: entry.name,
          createdAt: stats.mtime.toISOString(),
          status: 'completed',
          totalSizeBytes: stats.size,
          databaseSizeBytes: stats.size,
          documentsCount: 0,
          documentsSizeBytes: 0,
        });
      }
    }

    // Sort newest first
    summaries.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    return summaries;
  }

  /**
   * Retrieves single backup manifest.
   */
  static async getBackup(backupId: string): Promise<BackupManifest | null> {
    const zipPath = resolveSafeBackupPath(backupId, '.zip');
    if (fs.existsSync(zipPath)) {
      try {
        const zip = new AdmZip(zipPath);
        const manifestEntry = zip.getEntry('manifest.json');
        if (manifestEntry) {
          return JSON.parse(manifestEntry.getData().toString('utf8')) as BackupManifest;
        }
      } catch {
        // ignore
      }
    }

    const manifestPath = path.join(resolveSafeBackupPath(backupId), 'manifest.json');
    if (!fs.existsSync(manifestPath)) {
      return null;
    }
    try {
      return JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as BackupManifest;
    } catch {
      return null;
    }
  }

  /**
   * Validates backup integrity: checks existence, SHA-256 checksums, and structural validity.
   */
  static async verifyBackupIntegrity(backupId: string): Promise<{
    isValid: boolean;
    errors: string[];
    details: {
      databaseValid: boolean;
      documentsChecked: number;
      documentsValid: number;
    };
  }> {
    const zipPath = resolveSafeBackupPath(backupId, '.zip');
    if (fs.existsSync(zipPath)) {
      const { SystemAdminService } = await import('@/lib/system/system-admin-service');
      const result = await SystemAdminService.validateZipArchive(fs.readFileSync(zipPath));
      return {
        isValid: result.isValid,
        errors: result.errors,
        details: {
          databaseValid: result.isValid,
          documentsChecked: result.manifest?.documents?.files?.length || 0,
          documentsValid: result.stats?.documentsFound || 0,
        },
      };
    }

    const backupDir = resolveSafeBackupPath(backupId);
    const errors: string[] = [];
    const details = {
      databaseValid: false,
      documentsChecked: 0,
      documentsValid: 0,
    };

    if (!fs.existsSync(backupDir)) {
      return { isValid: false, errors: ['Backup directory does not exist.'], details };
    }

    const manifest = await this.getBackup(backupId);
    if (!manifest) {
      return { isValid: false, errors: ['Missing or corrupt manifest.json.'], details };
    }

    // 1. Verify Database SQL
    const dbPath = path.join(backupDir, manifest.database.fileName);
    if (!fs.existsSync(dbPath)) {
      errors.push(`Database dump file '${manifest.database.fileName}' is missing.`);
    } else {
      const dbStats = fs.statSync(dbPath);
      if (dbStats.size === 0) {
        errors.push('Database dump file is empty.');
      } else {
        const computedSha = computeFileSha256(dbPath);
        if (computedSha !== manifest.database.sha256) {
          errors.push('Database dump SHA-256 checksum mismatch.');
        } else {
          // Check for valid SQL markers
          const headContent = fs.readFileSync(dbPath, { encoding: 'utf8', flag: 'r' }).slice(0, 1000);
          if (
            headContent.includes('PostgreSQL database dump') ||
            headContent.includes('CREATE') ||
            headContent.includes('BEGIN') ||
            headContent.includes('INSERT')
          ) {
            details.databaseValid = true;
          } else {
            errors.push('Database dump file does not contain valid SQL statements.');
          }
        }
      }
    }

    // 2. Verify Documents
    const docsDir = path.join(backupDir, 'documents');
    details.documentsChecked = manifest.documents.files.length;

    for (const file of manifest.documents.files) {
      const localFilePath = path.join(docsDir, file.bucket, file.key);
      if (!fs.existsSync(localFilePath)) {
        errors.push(`Document file '${file.bucket}/${file.key}' is missing.`);
      } else {
        const fileSha = computeFileSha256(localFilePath);
        if (fileSha !== file.sha256) {
          errors.push(`Document '${file.bucket}/${file.key}' SHA-256 checksum mismatch.`);
        } else {
          details.documentsValid++;
        }
      }
    }

    const isValid = errors.length === 0 && details.databaseValid;
    return { isValid, errors, details };
  }

  /**
   * Bundles backup directory into a .tar.gz archive for secure download.
   */
  static async getBackupArchiveBuffer(backupId: string): Promise<{ buffer: Buffer; fileName: string }> {
    const zipPath = resolveSafeBackupPath(backupId, '.zip');
    if (fs.existsSync(zipPath)) {
      return {
        buffer: fs.readFileSync(zipPath),
        fileName: `${backupId}.zip`,
      };
    }

    const backupDir = resolveSafeBackupPath(backupId);
    if (!fs.existsSync(backupDir)) {
      throw new Error(`Backup '${backupId}' not found.`);
    }

    const archiveName = `${backupId}.tar.gz`;
    const archivePath = resolveSafeBackupPath(backupId, '.tar.gz');

    // Create tar.gz safely via execFileSync (no shell interpolation)
    try {
      execFileSync('tar', ['-czf', archivePath, '-C', getBackupsRoot(), backupId], {
        timeout: 30000,
      });
      const buffer = fs.readFileSync(archivePath);
      try {
        fs.unlinkSync(archivePath);
      } catch {
        // ignore
      }
      return { buffer, fileName: archiveName };
    } catch {
      // Fallback to pure-JS ZIP (never mislabel JSON as gzip)
      const zip = new AdmZip();
      zip.addLocalFolder(backupDir);
      return { buffer: zip.toBuffer(), fileName: `${backupId}.zip` };
    }
  }

  /**
   * Executes protected restoration with preflight validation and safety recovery point.
   */
  static async restoreBackup(
    backupId: string,
    options: { confirmRestore: string; createRecoveryPoint?: boolean }
  ): Promise<{
    success: boolean;
    restoredAt: string;
    backupId: string;
    recoveryPointId?: string;
  }> {
    if (options.confirmRestore !== 'RESTORE_CONFIRM') {
      throw new Error('Explicit confirmation "RESTORE_CONFIRM" is required to restore.');
    }

    // 1. Preflight Integrity Check
    const integrity = await this.verifyBackupIntegrity(backupId);
    if (!integrity.isValid) {
      throw new Error(`Cannot restore invalid backup. Preflight errors: ${integrity.errors.join('; ')}`);
    }

    // 2. Database Connectivity Check
    await prisma.$queryRaw`SELECT 1`;

    // 3. Create Safety Recovery Point before making any changes
    let recoveryPointId: string | undefined;
    if (options.createRecoveryPoint !== false) {
      const recoveryManifest = await this.createCoordinatedBackup();
      recoveryPointId = recoveryManifest.id;
    }

    const backupDir = resolveSafeBackupPath(backupId);
    const manifest = (await this.getBackup(backupId))!;

    // 4. Restore PostgreSQL Database
    const dbPath = path.resolve(backupDir, manifest.database.fileName);
    if (!dbPath.startsWith(backupDir + path.sep)) {
      throw new Error('Invalid database dump path in backup manifest.');
    }
    let dbRestored = false;

    try {
      // Try docker compose psql using stdin fd (no shell interpolation)
      const sqlFd = fs.openSync(dbPath, 'r');
      try {
        execFileSync(
          'docker',
          ['compose', 'exec', '-T', 'postgres', 'psql', '-U', 'credentialing_admin', '-d', 'credentialing'],
          { stdio: [sqlFd, 'pipe', 'pipe'], timeout: 60000, maxBuffer: 100 * 1024 * 1024 }
        );
        dbRestored = true;
      } finally {
        fs.closeSync(sqlFd);
      }
    } catch {
      // Fallback: Execute through Prisma if docker compose is unavailable
    }

    if (!dbRestored) {
      const sqlContent = fs.readFileSync(dbPath, 'utf8');
      // Split into statements and execute
      const statements = sqlContent
        .split(';\n')
        .map((s) => s.trim())
        .filter((s) => s.length > 0 && !s.startsWith('--'));

      for (const statement of statements) {
        try {
          await prisma.$executeRawUnsafe(statement);
        } catch {
          // Continue non-fatal statements
        }
      }
    }

    // 5. Restore MinIO Documents
    const docsDir = path.join(backupDir, 'documents');
    for (const file of manifest.documents.files) {
      const localFilePath = path.join(docsDir, file.bucket, file.key);
      if (fs.existsSync(localFilePath)) {
        const bodyBuffer = fs.readFileSync(localFilePath);
        await s3Client.send(
          new PutObjectCommand({
            Bucket: file.bucket,
            Key: file.key,
            Body: bodyBuffer,
          })
        );
      }
    }

    return {
      success: true,
      restoredAt: new Date().toISOString(),
      backupId,
      recoveryPointId,
    };
  }
}
