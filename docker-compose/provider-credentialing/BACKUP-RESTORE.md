# Backup, Restore & Disaster Recovery Guide
**Provider Credentialing & Payer Enrollment Management System**

This guide details the backup, integrity verification, and disaster recovery procedures for systems deployed via Dockge on TrueNAS SCALE.

---

## 1. Backup Scope & Components

A complete application backup consists of 3 distinct components:

```
┌────────────────────────────────────────────────────────┐
│               Complete System Backup                   │
├─────────────────────────┬──────────────────────────────┤
│ 1. PostgreSQL Database  │ Tables, schema, sequences,   │
│    (Structured Data)    │ audit logs, triggers         │
├─────────────────────────┼──────────────────────────────┤
│ 2. MinIO Object Storage │ Encrypted license PDFs,      │
│    (Unstructured Data)  │ credentials, org agreements  │
├─────────────────────────┼──────────────────────────────┤
│ 3. Master Encryption    │ 256-bit AES-256-GCM hex key  │
│    Key (Security Secret)│ (Required to decrypt 1 & 2)  │
└─────────────────────────┴──────────────────────────────┘
```

> [!CAUTION]
> **Encryption Key Warning:**
> Backups store encrypted data. If `ENCRYPTION_KEY` is lost, all encrypted SSNs, Tax IDs, and credential documents are **permanently unrecoverable**, even with a valid database and MinIO backup. Never store the encryption key inside the backup archive itself.

---

## 2. Coordinated Application Backup Service

The application includes a built-in coordinated backup engine ([`src/lib/backup/backup-service.ts`](file:///c:/Users/Bhatt/Downloads/provider%20credentialing/src/lib/backup/backup-service.ts)) accessible via the Web UI (`/admin/backup`) or REST API.

### How It Works:
1. **Atomic PostgreSQL Dump:** Executes `pg_dump` to capture full schema, sequences, triggers, and table data.
2. **MinIO Object Snapshot:** Downloads all objects across `credentials`, `enrollments`, and `general` buckets.
3. **Cryptographic Manifest:** Generates `manifest.json` containing:
   - Database byte size and SHA-256 checksum.
   - Document count and per-file SHA-256 checksums.
   - Schema version and timestamp.
4. **Bundle Archive:** Packages all artifacts into a compressed `.zip` archive stored in `/app/backups/`.

### Creating a Coordinated Backup via Web UI:
1. Log in as a `super_admin` or `admin`.
2. Navigate to **Administration -> Backup & Restore**.
3. Click **Create Backup**.
4. Once completed, download the `.zip` archive to an offsite secure storage location.

### Creating a Backup via CLI (Automated Cron / TrueNAS Script):
```bash
# 1. Trigger coordinated backup via API using admin credentials or API token
docker compose exec app node -e "
const { BackupService } = require('./dist/lib/backup/backup-service.js');
BackupService.createBackup({ userId: 'system', userEmail: 'system@local' })
  .then(res => console.log('✓ Backup created:', res.id))
  .catch(err => { console.error(err); process.exit(1); });
"
```

---

## 3. Direct TrueNAS / Command-Line Backup Methods

For automated scheduling on TrueNAS SCALE, use standard Docker Compose commands:

### A. PostgreSQL Database Dump
```bash
docker compose exec -T postgres pg_dump -U credentialing_admin -d credentialing -Fc > /mnt/<your-pool>/backups/db_backup_$(date +%Y%m%d_%H%M%S).dump
```

### B. MinIO Document Storage Snapshot
```bash
# Using MinIO Client (mc) or archiving the data volume directly
docker compose exec -T minio tar -czf - /data > /mnt/<your-pool>/backups/minio_data_$(date +%Y%m%d_%H%M%S).tar.gz
```

---

## 4. Integrity Verification

Every backup created by the application includes cryptographic verification:

### Web UI Verification:
1. Navigate to **Administration -> Backup & Restore**.
2. Click **Verify** next to the backup entry.
3. The system checks:
   - File presence and non-zero byte length.
   - PostgreSQL dump SQL header markers.
   - Recalculates SHA-256 checksums and compares against `manifest.json`.

---

## 5. Restoration Procedures

### Method 1: Web UI Protected Restore
1. Navigate to **Administration -> Backup & Restore**.
2. Click **Restore** next to the desired backup.
3. An explicit safety confirmation dialog appears:
   - Type the confirmation phrase: `RESTORE FULL SYSTEM` or `RESTORE_CONFIRM`.
   - Provide your administrator password or fresh MFA TOTP code for sensitive action re-authentication.
4. The system automatically creates a pre-restore safety recovery point before applying the backup.

### Method 2: Manual CLI Restore
If the web application is inaccessible, restore directly through the PostgreSQL container:

```bash
# 1. Terminate client connections
docker compose exec postgres psql -U credentialing_admin -d postgres -c "
SELECT pg_terminate_backend(pid) 
FROM pg_stat_activity 
WHERE datname = 'credentialing' AND pid <> pg_backend_pid();
"

# 2. Drop and recreate target database
docker compose exec postgres psql -U credentialing_admin -d postgres -c "DROP DATABASE credentialing;"
docker compose exec postgres psql -U credentialing_admin -d postgres -c "CREATE DATABASE credentialing OWNER credentialing_admin;"

# 3. Restore database dump
cat db_backup.dump | docker compose exec -T postgres pg_restore -U credentialing_admin -d credentialing

# 4. Re-apply permissions
docker compose exec postgres /docker-entrypoint-initdb.d/01-init-roles.sh
```

---

## 6. Recommended TrueNAS SCALE Backup Strategy

For production resilience, combine the application backup service with TrueNAS platform features:

1. **ZFS Periodic Snapshot Tasks:**
   - Schedule daily snapshots of the dataset holding the Dockge stack and Docker storage with a 30-day retention policy.
2. **TrueNAS Cloud Sync Tasks:**
   - Configure a TrueNAS Cloud Sync task to replicate encrypted backup archives to Backblaze B2, Wasabi, or AWS S3 with immutability (Object Lock) enabled.
