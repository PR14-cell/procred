# TrueNAS SCALE & Dockge Upgrade Ledger & Version History
**Provider Credentialing & Payer Enrollment Management System**

This ledger records all production release versions, schema migrations, image tags, breaking change notices, and upgrade instructions for deployments managed via **Dockge** on **TrueNAS SCALE**.

---

## 1. Version Registry & Upgrade Trajectory

| Version | Release Date | Application Image | Worker Image | Database Schema Migrations | Breaking Changes | Deployment Status |
|:---:|:---:|---|---|:---:|:---:|:---:|
| **[1.0.0](#version-100---2026-10-27-initial-production-release)** | 2026-10-27 | `providercredentialing-app:1.0.0` | `providercredentialing-worker:1.0.0` | 4 migrations (Baseline) | None | **ACTIVE PRODUCTION** |
| *[1.1.0 (Planned)](#future-upgrade-template)* | *TBD* | `providercredentialing-app:1.1.0` | `providercredentialing-worker:1.1.0` | *TBD* | *None planned* | *Planned* |

---

## 2. Universal Upgrade Invariants & Safety Protocol

Before performing any upgrade in TrueNAS SCALE / Dockge, the following 5 rules must be respected:

1. **Volume Preservation Guarantee:**
   - Never execute `docker compose down -v`.
   - Data volumes (`provider_credentialing_pgdata`, `provider_credentialing_redisdata`, `provider_credentialing_miniodata`, `provider_credentialing_backups`) must persist intact.

2. **Encryption Key Immutability:**
   - The `ENCRYPTION_KEY` in `.env` must never be altered or cleared during an upgrade.
   - All SSNs, Tax IDs, and MFA secrets in PostgreSQL and encrypted PDFs in MinIO depend strictly on this 256-bit key.

3. **TrueNAS ZFS Snapshot Pre-Upgrade:**
   - Create a ZFS snapshot of your stack dataset before running migrations:
     ```bash
     zfs snapshot tank/stacks/provider-credentialing@pre-upgrade-<target-version>
     ```

4. **Standalone Database Migration Execution:**
   - Schema migrations must be applied using the dedicated tool container before updating web application containers:
     ```bash
     docker compose --profile tools run --rm migration
     ```

5. **Explicit Semantic Image Tags:**
   - Never deploy with `:latest`. Always specify explicit semantic version tags (e.g. `1.0.0`, `1.1.0`).

---

## 3. Version Release Logs

### Version 1.0.0 - 2026-10-27 (Initial Production Release)

- **Release Date:** October 27, 2026
- **Release Status:** Active Production Baseline
- **Manifest File:** [`manifest.json`](manifest.json)
- **Snapshot Directory:** [`v1.0.0/`](v1.0.0/)
- **Dockge Stack Name:** `provider-credentialing`

#### A. Container Images Specification
| Service | Image Repository | Tag | Base / Architecture |
|---|---|:---:|---|
| `app` | `providercredentialing-app` | `1.0.0` | Node.js 20 Alpine (Linux/AMD64) |
| `worker` | `providercredentialing-worker` | `1.0.0` | Node.js 20 Alpine (Linux/AMD64) |
| `postgres` | `postgres` | `16-alpine` | PostgreSQL 16 (Linux/AMD64) |
| `redis` | `redis` | `7-alpine` | Redis 7 (Linux/AMD64) |
| `minio` | `cgr.dev/chainguard/minio` | `latest` | Chainguard MinIO distroless |

#### B. Database Schema & Dual-Role Security
- **Database Engine:** PostgreSQL 16
- **Database Name:** `credentialing`
- **Migrations Included:**
  1. `20261021000203_init` - Providers, credentials, payers, enrollments, users, audit logs.
  2. `20261023073000_add_organization_management` - Organizations, practice locations, tax IDs, affiliations.
  3. `20261025040000_mandatory_mfa_and_account_security` - TOTP secret, recovery codes, failed attempts, lockouts.
  4. `20261025100000_add_must_change_password` - Force password change on first login / administrative reset.
- **Dual-Role Model:**
  - `credentialing_admin`: Superuser used strictly by migration container and backup dumps.
  - `credentialing_app`: Least-privilege runtime user; mutation (`UPDATE`, `DELETE`, `TRUNCATE`) is denied on `audit_logs` via PostgreSQL BEFORE triggers.

#### C. Network & Port Allocation
- **Isolated Networks:**
  - `frontend`: Bridges host to `app` container.
  - `backend`: Internal-only bridge connecting `app`, `worker`, `postgres`, `redis`, and `minio`.
- **Exposed Host Ports:**
  - Port `3000` (configurable via `${HOST_APP_PORT}`): Next.js web application and health API.
  - Host ports for PostgreSQL (`5432`), Redis (`6379`), and MinIO (`9000/9001`): **NONE** (100% isolated on backend network).

#### D. Persistent Data Volumes
- `provider_credentialing_pgdata`: `/var/lib/postgresql/data` (PostgreSQL databases, tables, audit logs).
- `provider_credentialing_redisdata`: `/data` (Redis queue states and rate limiters).
- `provider_credentialing_miniodata`: `/data` (MinIO S3 document buckets: `credentials`, `enrollments`, `general`).
- `provider_credentialing_backups`: `/app/backups` (Coordinated system backup archive dumps).

#### E. Quality Assurance & Validation Summary
- 24/24 Test Suites passing (414 unit and integration tests).
- 0 TypeScript compiler errors (`npx tsc --noEmit`).
- 0 ESLint errors (`npm run lint`).
- Next.js standalone production build verified.

---

## 4. Step-by-Step Upgrade Runbook for Future Versions

When a new version (e.g. `1.1.0`) is released, follow this exact workflow:

```mermaid
graph TD
    A["1. TrueNAS ZFS Snapshot"] --> B["2. Coordinated System Backup"]
    B --> C["3. Build & Tag New Images (v1.1.0)"]
    C --> D["4. Update Image Tags in .env"]
    D --> E["5. Run Prisma Migration Runner"]
    E --> F["6. Deploy in Dockge (docker compose up -d)"]
    F --> G["7. Run Post-Upgrade Healthchecks"]
    G --> H["8. Record in UPGRADE-LOG.md & VERSIONS.json"]
```

### Step 1: TrueNAS ZFS Pre-Upgrade Snapshot
In TrueNAS SCALE Shell or SSH:
```bash
zfs snapshot tank/stacks/provider-credentialing@pre-upgrade-v1.1.0
```

### Step 2: Trigger Coordinated Backup
In the Web UI (`Admin -> Backup & Restore`) click **Create Backup**, or via CLI:
```bash
docker compose exec postgres pg_dump -U credentialing_admin -d credentialing -Fc -f /var/lib/postgresql/data/pre_upgrade_backup_v1.1.0.dump
```

### Step 3: Stage Release Images
Build on build host or directly on TrueNAS:
```bash
docker build -t providercredentialing-app:1.1.0 -f Dockerfile .
docker tag providercredentialing-app:1.1.0 providercredentialing-worker:1.1.0
```

### Step 4: Apply Schema Migrations
```bash
docker compose --profile tools run --rm migration
```
*Verify output states: `All migrations have been successfully applied.`*

### Step 5: Update Stack Image Tags in Dockge
In the Dockge web UI for stack `provider-credentialing`, update the `.env` tab:
```ini
APP_IMAGE=providercredentialing-app:1.1.0
WORKER_IMAGE=providercredentialing-worker:1.1.0
```

### Step 6: Deploy in Dockge
Click **Deploy** in the Dockge UI, or run:
```bash
docker compose up -d
```

### Step 7: Post-Upgrade Verification
```bash
# 1. Verify container status
docker compose ps

# 2. Check unified healthcheck
curl -f http://127.0.0.1:3000/api/health

# 3. Inspect application logs
docker compose logs --tail=50 app
docker compose logs --tail=50 worker
```

### Step 8: Log the Upgrade
Update [`UPGRADE-LOG.md`](UPGRADE-LOG.md) and [`VERSIONS.json`](VERSIONS.json) using the template below.

---

## 5. Future Upgrade Template

Copy this template to append a new release entry to Section 3 of this document:

```markdown
### Version X.Y.Z - YYYY-MM-DD (<Release Title>)

- **Release Date:** <Date>
- **Release Status:** Active Production
- **Manifest File:** [`manifest.json`](manifest.json)
- **Snapshot Directory:** [`vX.Y.Z/`](vX.Y.Z/)
- **Dockge Stack Name:** `provider-credentialing`

#### A. Container Images Specification
| Service | Image Repository | Tag | Base / Notes |
|---|---|:---:|---|
| `app` | `providercredentialing-app` | `X.Y.Z` | Node.js 20 Alpine |
| `worker` | `providercredentialing-worker` | `X.Y.Z` | Node.js 20 Alpine |
| `postgres` | `postgres` | `16-alpine` | Relational database |
| `redis` | `redis` | `7-alpine` | Queue broker |
| `minio` | `cgr.dev/chainguard/minio` | `latest` | S3 object store |

#### B. Database Schema & Migrations
- **New Migrations in this Release:**
  - `<timestamp>_<migration_name>`: <Description of changes>
- **Data Migration Scripts Required:** None / <Script details>
- **Breaking Changes:** None / <Breaking change details>

#### C. Volume & Network Compatibility
- **Volume Schema Changes:** None (All volumes preserved)
- **Environment Variable Changes:**
  - `NEW_CONFIG_VAR`: <Description and default value>

#### D. Rollback Anchor
- **Safe Image-Only Rollback:** Yes (Schema changes are backward-compatible) / No (Requires ZFS snapshot restore)
- **Previous Validated Tag:** `providercredentialing-app:<previous-version>`
```

