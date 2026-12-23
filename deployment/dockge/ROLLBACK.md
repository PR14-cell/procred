# Rollback Procedures & Contingency Guide
**Provider Credentialing & Payer Enrollment Management System**

> [!CAUTION]
> The database drop/recreate commands in Scenario B are **emergency manual recovery only**. They are never part of normal deployment, migration, or upgrade. They permanently remove the current database contents before restoring the selected snapshot. Any data written after that snapshot timestamp will be lost.

This guide provides explicit, step-by-step instructions for rolling back the production stack on TrueNAS SCALE / Dockge in the event of an upgrade failure, runtime anomaly, or critical defect.

---

## 1. Critical Rule on Database Migrations

> [!CAUTION]
> **Rolling back an application image tag does NOT reverse database schema migrations.**
> If the failed upgrade included database migrations, you must determine whether the new schema is backward-compatible with the previous image before deciding on the rollback strategy.

---

## 2. Decision Matrix: Rollback Scenarios

| Scenario | Migration Status | Required Action |
|---|---|---|
| **Scenario A: Code-Only / Backward-Compatible** | No schema changes, or additive columns with default values | **Image Rollback Only** (Fast, zero downtime for database) |
| **Scenario B: Breaking Schema Changes** | Column removals, data type alterations, or failed partial migrations | **Full Rollback + Database Snapshot Restore** |

---

## 3. Scenario A: Fast Image Rollback (Additive / No Schema Changes)

Use this scenario if the new release introduced frontend/backend logic defects, but the database schema remains fully compatible with the previous application release.

### Step 1: Revert Image Tags in Configuration
In `.env` or the Dockge UI, update the tags back to the previous validated release (e.g. `1.0.0`):

```ini
APP_IMAGE=providercredentialing-app:1.0.0
MIGRATION_IMAGE=providercredentialing-migrations:1.0.0
```

### Step 2: In-Place Service Recreation
In Dockge, click **Deploy**, or run:

```bash
docker compose up -d
```

### Step 3: Verify Restoration
Confirm all services recover to a healthy state:
```bash
docker compose ps
curl -f http://127.0.0.1:3000/api/health
```

---

## 4. Scenario B: Full Rollback with Database Restoration

Use this scenario if a migration failed midway or introduced changes that prevent the previous version from functioning.
This procedure is an emergency manual recovery only. It is not a normal rollback/upgrade action and requires an approved maintenance window, a verified backup, and explicit operator approval because it drops the current database.

### Step 1: Stop Traffic & Background Workers
Stop the web application and worker containers to prevent further data mutations:

```bash
docker compose stop app worker
```
*(Leave `postgres`, `redis`, and `minio` running).*

### Step 2: Restore PostgreSQL Database from Pre-Upgrade Backup
Using the pre-upgrade dump created during the upgrade workflow:

```bash
# 1. Terminate any remaining client connections to the database
docker compose exec postgres psql -U credentialing_admin -d postgres -c "
SELECT pg_terminate_backend(pid) 
FROM pg_stat_activity 
WHERE datname = 'credentialing' AND pid <> pg_backend_pid();
"

# 2. Drop and recreate clean database
docker compose exec postgres psql -U credentialing_admin -d postgres -c "DROP DATABASE credentialing;"
docker compose exec postgres psql -U credentialing_admin -d postgres -c "CREATE DATABASE credentialing OWNER credentialing_admin;"

# 3. Restore the pre-upgrade PostgreSQL dump
docker compose exec -T postgres pg_restore -U credentialing_admin -d credentialing /var/lib/postgresql/data/<pre_upgrade_dump_name>.dump

# 4. Re-apply role permissions on restored database
docker compose exec postgres /docker-entrypoint-initdb.d/01-init-roles.sh
```

### Step 3: Revert Image Tags in Configuration
Update `.env` back to the previous validated release:

```ini
APP_IMAGE=providercredentialing-app:1.0.0
MIGRATION_IMAGE=providercredentialing-migrations:1.0.0
```

### Step 4: Restart the Stack
Restart all containers:

```bash
docker compose up -d
```

### Step 5: Verification & Audit Confirmation
1. Verify container status:
   ```bash
   docker compose ps
   ```
2. Verify unified health endpoint:
   ```bash
   curl -f http://127.0.0.1:3000/api/health
   ```
3. Inspect `audit_logs` table to confirm audit trail continuity:
   ```bash
   docker compose exec postgres psql -U credentialing_admin -d credentialing -c "SELECT count(*), max(created_at) FROM audit_logs;"
   ```
4. Verify user authentication and dashboard loading in browser.
