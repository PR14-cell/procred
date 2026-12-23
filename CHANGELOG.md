# Changelog
All notable changes to the **Provider Credentialing & Payer Enrollment Management System** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

---

## [1.0.2] - 2026-10-30

### Deployment
- Unified the application and Dockge deployment files at the project root.
- Added versioned GHCR publishing for app/worker and migration images.
- Added local Compose builds and one-shot Prisma migrations while retaining named data volumes.

## [1.0.1] - 2026-10-29

### Security
- Upgraded Next.js, Nodemailer, Zod, Vitest, and supporting development dependencies to audited secure releases.
- Updated container build images to Node.js 22 for the upgraded test toolchain.

### Added
- Manual entry for provider specialties and practice locations.

## [1.0.0] - 2026-10-27

### Deployment Readiness Corrections
- Dedicated migration image with build-time Prisma CLI verification; migrations run via `prisma migrate deploy`.
- Idempotent audit immutability trigger migration applied through Prisma migration history.
- App/worker share the same versioned image; worker-specific S3 buckets and encryption rotation settings are passed explicitly.
- HTTPS reverse-proxy requirements, secure cookies, and the missing initial admin reset password variable are documented.
- Dockge manifest and migration inventory synchronized with all six Prisma migrations.
- `notification_preferences` and audit trigger migrations included in the release inventory.

### Added
- **Core Architecture & Schema (Phase 1):**
  - PostgreSQL 16 schema with strict UUID primary keys and foreign key constraints.
  - Dual-role database security (`credentialing_admin` for migrations and `credentialing_app` for runtime).
  - Append-only `audit_logs` table protected by PostgreSQL BEFORE triggers denying `UPDATE` and `DELETE`.
  - AES-256-GCM authenticated encryption with 96-bit random IVs and 128-bit authentication tags.
  - 5-tier Role-Based Access Control (`super_admin`, `admin`, `credentialing_specialist`, `enrollment_specialist`, `viewer`).

- **Provider Management & Specialties (Phase 2):**
  - Searchable, filterable provider directory with NPI validation (Luhn algorithm check).
  - Encrypted SSN storage with masked `XXX-XX-1234` representations and `pii:reveal` permission checks.
  - CMS/NUCC healthcare taxonomy code association.
  - Practice location associations.

- **Credential & Expiration Tracking (Phase 3):**
  - State medical licenses, DEA registrations, board certifications, and malpractice policies.
  - Expiration tracking rules with automated multi-tier alert intervals (90, 60, 30, 14 days).
  - Primary Source Verification (PSV) logging with verification history records.

- **Payer Enrollment Management (Phase 4):**
  - Tracking initial enrollments, re-credentialing, and group enrollments.
  - Payer entity management with portal URLs and processing turnaround SLAs.
  - Follow-up date scheduling and enrollment status history audit trails.

- **Document Management & Storage (Phase 5):**
  - MinIO S3 object storage integration with bucket isolation (`credentials`, `enrollments`, `general`).
  - Strict magic byte validation for PDF, JPEG, and PNG uploads.
  - Cryptographic SHA-256 checksums per file version and 25 MB file limit.
  - Polymorphic document association across providers and organizations.

- **Tasks, Notes & Verification Workflow (Phase 6):**
  - Operational work queue with due dates, priority sorting, and task assignments.
  - Pinned and rich-text provider/enrollment notes.
  - Automated scanning routines generating actionable tasks for expiring credentials.

- **Analytics & Workload Reporting (Phase 7):**
  - Executive dashboard with credential expiration funnel and enrollment status breakdown.
  - Staff workload distribution and operational metrics.
  - Secure CSV reporting exports with role-based restrictions.

- **Background Automation & Schedulers (Phase 8):**
  - BullMQ job queue running on Redis 7 with exponential backoff and retry policies.
  - Daily operational digest generator dispatching HTML notification summaries via SMTP.
  - Automated daily scanner for credential expirations and overdue follow-up dates.

- **Bulk Operations & Polish (Phase 9):**
  - Bulk provider CSV import with deduplication and error isolation.
  - Bulk payer enrollment batch creation.
  - Synthetic fictional seed data generator complying with fictional data testing policies.

- **Many-to-Many Organization Management:**
  - Multi-facility provider affiliations with atomic primary affiliation switching.
  - Encrypted organization Tax ID with masked representation (`XX-XXX1234`).
  - Safe archival workflow preventing deletion when active payer enrollments exist.
  - Polymorphic organization document repository with PDF magic byte verification.

- **Administrative System Management & Data Portability:**
  - Coordinated PostgreSQL and MinIO backup creation with SHA-256 cryptographic manifests.
  - Protected interactive backup restoration with `RESTORE_CONFIRM` payload verification.
  - Self-service password changes with session invalidation across revocations.
  - Admin-initiated password resets with automatic temporary credential generation.

- **Mandatory Multi-Factor Authentication & Account Security:**
  - RFC 6238 TOTP two-factor authentication with QR code setup.
  - TOTP replay prevention using atomic PostgreSQL timestamp comparisons.
  - 10 single-use HMAC-SHA256 hashed emergency recovery codes.
  - Brute-force account lockout (5 failed attempts locks account for 30 minutes).

- **TrueNAS SCALE & Dockge Deployment Package:**
  - Modular, versioned `compose.yaml` with explicit image tags and isolated internal networks.
  - Zero exposed public ports for PostgreSQL, Redis, and MinIO.
  - Dedicated on-demand migration service profile.
  - Operational guides: `README.md`, `UPGRADE.md`, `ROLLBACK.md`, `BACKUP-RESTORE.md`.

### Fixed
- Resolved test user account state isolation in shared PostgreSQL test fixtures.
- Resolved race condition and deadlock in concurrent provider organization affiliation switches via parent row locking (`SELECT FOR UPDATE`) and atomic `upsert`.
- Synchronized administrator login identifier resolution to support `admin` and `admin@example.com` bidirectionally.
