# Provider Credentialing & Payer Enrollment Management System
## TrueNAS SCALE & Dockge Production Compose Package

Welcome to the dedicated Docker Compose workspace for deploying, versioning, and managing the **Provider Credentialing & Payer Enrollment Management System** on **TrueNAS SCALE** via **Dockge**.

---

## 1. Directory Structure & Version Architecture

This repository organizes Docker Compose deployments into versioned snapshots alongside an active, production-ready Dockge stack folder:

```text
docker-compose/
├── README.md                          # Master TrueNAS SCALE & Dockge operations guide
├── UPGRADE-LOG.md                     # Permanent version history ledger & upgrade logs
├── VERSIONS.json                      # Machine-readable version & migration registry
├── scripts/
│   ├── create-upgrade-version.sh      # Bash script to scaffold, stamp & log future versions
│   └── create-upgrade-version.ps1     # PowerShell script for version bump & logging
│
├── provider-credentialing/            # 🚀 ACTIVE DOCKGE STACK (Copy directly to TrueNAS)
│   ├── compose.yaml                   # Dockge stack definition
│   ├── .env.example                   # Environment configuration template
│   ├── VERSION                        # Contains current version string (1.0.0)
│   ├── manifest.json                  # Detailed release manifest
│   ├── init-db/
│   │   └── 01-init-roles.sh           # Initial PostgreSQL least-privilege role generator
│   ├── README.md                      # Stack-specific deployment guide
│   ├── UPGRADE.md                     # In-place upgrade procedures
│   ├── ROLLBACK.md                    # Rollback decision matrix and procedures
│   ├── BACKUP-RESTORE.md              # Disaster recovery and backup guide
│   ├── RELEASE-CHECKLIST.md           # Deployment sign-off checklist
│   └── CHANGELOG.md                   # Feature and fix history
│
└── v1.0.0/                            # 📦 FROZEN RELEASE SNAPSHOT: Version 1.0.0
    ├── compose.yaml
    ├── .env.example
    ├── VERSION
    ├── manifest.json
    ├── init-db/
    │   └── 01-init-roles.sh
    └── ... (Immutable snapshot files for v1.0.0)
```

---

## 2. TrueNAS SCALE & Dockge Deployment Quickstart

### Step 1: Copy Stack to TrueNAS SCALE
Dockge organizes stacks as folders inside its designated stacks directory (e.g., `/mnt/tank/stacks/` or `/mnt/data/stacks/`).

Copy the `provider-credentialing` directory directly to your TrueNAS stacks directory:
```bash
# Example via SSH or TrueNAS Shell:
cp -r docker-compose/provider-credentialing /mnt/<your-pool>/stacks/provider-credentialing
```

Alternatively, you can copy the folder via an SMB share or create the stack directly in the Dockge Web UI:
1. Click **+ Compose** in Dockge.
2. Stack Name: `provider-credentialing`.
3. Paste the contents of [`docker-compose/provider-credentialing/compose.yaml`](provider-credentialing/compose.yaml).

### Step 2: Ensure Executable Permissions on Database Init Script
```bash
chmod +x /mnt/<your-pool>/stacks/provider-credentialing/init-db/01-init-roles.sh
```

### Step 3: Configure `.env` in Dockge
In the stack folder or in Dockge's `.env` editor tab:
```bash
cp /mnt/<your-pool>/stacks/provider-credentialing/.env.example /mnt/<your-pool>/stacks/provider-credentialing/.env
```
Generate strong random keys and passwords:
```bash
# 32-byte (64-hex-char) Master AES-256-GCM Encryption Key (CRITICAL: Back this up!)
openssl rand -hex 32

# NextAuth JWT Secret
openssl rand -base64 32

# DB and Service Passwords
openssl rand -base64 24
```
Paste these values into `.env`.

### Step 4: Run Initial Schema Migrations
Before starting web traffic, execute the dedicated migration runner:
```bash
docker compose --profile tools run --rm migration
```

### Step 5: Deploy the Stack in Dockge
In the Dockge Web UI, click **Deploy**, or run:
```bash
docker compose up -d
```

### Step 6: Verify Unified Healthcheck
```bash
curl -f http://127.0.0.1:3000/api/health
```

Expected output:
```json
{"status":"ok","services":{"postgres":"ok","redis":"ok","minio":"ok"}}
```

---

## 3. How Upgrades Work & How to Log Future Versions

When a new application version is developed (e.g. `1.1.0`), follow this automated or manual process to stamp, preserve, and log the upgrade:

### Option A: Using the Automated Version Scaffolding Script
Run the helper script from this directory:

**On Linux / macOS / TrueNAS Bash:**
```bash
./scripts/create-upgrade-version.sh 1.1.0
```

**On Windows PowerShell:**
```powershell
.\scripts\create-upgrade-version.ps1 1.1.0
```

This automated script will:
1. Create a new frozen release snapshot folder `docker-compose/v1.1.0/`.
2. Update the active `docker-compose/provider-credentialing/VERSION` to `1.1.0`.
3. Update image tags in both compose files (`providercredentialing-app:1.1.0`).
4. Update `manifest.json` with the new version and current timestamp.
5. Append an upgrade entry to [`UPGRADE-LOG.md`](UPGRADE-LOG.md) and update [`VERSIONS.json`](VERSIONS.json).

### Option B: Manual Logging Workflow
1. **ZFS Snapshot:** In TrueNAS SCALE, create a snapshot of your stack dataset:
   ```bash
   zfs snapshot tank/stacks/provider-credentialing@pre-upgrade-v1.1.0
   ```
2. **Build New Images:** Build and tag `providercredentialing-app:1.1.0` and `providercredentialing-worker:1.1.0`.
3. **Execute Migrations:** Run `docker compose --profile tools run --rm migration`.
4. **Deploy:** In Dockge, update `APP_IMAGE` and `WORKER_IMAGE` in the `.env` tab, then click **Update** or **Deploy**.
5. **Log the Version:** Document the upgrade in [`UPGRADE-LOG.md`](UPGRADE-LOG.md) using the pre-formatted template.

---

## 4. Operational Documents Reference

| Document | Purpose |
|---|---|
| [`UPGRADE-LOG.md`](UPGRADE-LOG.md) | **Master Version Ledger** recording every release, migration, breaking change, and upgrade log. |
| [`VERSIONS.json`](VERSIONS.json) | **Machine-Readable Version Catalog** for automation and compatibility checks. |
| [`provider-credentialing/UPGRADE.md`](provider-credentialing/UPGRADE.md) | Step-by-step procedures for zero-downtime container recreation and migration verification. |
| [`provider-credentialing/ROLLBACK.md`](provider-credentialing/ROLLBACK.md) | Contingency instructions for rolling back application code or restoring database snapshots. |
| [`provider-credentialing/BACKUP-RESTORE.md`](provider-credentialing/BACKUP-RESTORE.md) | Coordinated backup protocols, encryption key safekeeping, and TrueNAS Cloud Sync. |
| [`provider-credentialing/RELEASE-CHECKLIST.md`](provider-credentialing/RELEASE-CHECKLIST.md) | 20-point operational pre-flight and post-deployment checklist. |
