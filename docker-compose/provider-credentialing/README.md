# Provider Credentialing & Payer Enrollment Management System
## TrueNAS SCALE & Dockge Deployment Guide

This package provides a production-grade, reproducible deployment specification for hosting the **Provider Credentialing & Payer Enrollment Management System** on **TrueNAS SCALE** using **Dockge**.

---

## 1. Architecture & Port Topology

The stack runs 5 core container services across two isolated Docker networks:

```
[ TrueNAS Reverse Proxy / LAN Client ]
               │
               ▼  Port 3000 (or via Caddy/Traefik HTTPS 443)
       ┌──────────────┐
       │     app      │  (Next.js 14 Web Application)
       └───┬──────┬───┘
           │      │
  frontend │      │ backend network
  network  │      ├──────────────────────────┐
           │      ▼                          ▼
           │  ┌──────────────┐        ┌──────────────┐
           │  │    worker    │        │   postgres   │ (PostgreSQL 16)
           │  └──────┬───────┘        │ [NO HOST PORT] (Named Vol: pgdata)
           │         │                └──────────────┘
           │         │ backend network
           │         ├──────────────────────────┐
           │         ▼                          ▼
           │  ┌──────────────┐        ┌──────────────┐
           │  │    redis     │        │    minio     │ (S3 Object Storage)
           │  │ [NO HOST PORT]        │ [NO HOST PORT] (Named Vol: miniodata)
           │  └──────────────┘        └──────────────┘
           ▼
[ Isolated Backing Services ]
```

### Port Allocation
| Service | Internal Port | Host Port | Visibility / Access |
|---|:---:|:---:|---|
| `app` | 3000 | `3000` | Exposed to host/LAN or TrueNAS Reverse Proxy (configurable via `HOST_APP_PORT`) |
| `worker` | — | *None* | Internal only (no listening ports) |
| `postgres` | 5432 | *None* | **Isolated on backend network** (zero host exposure) |
| `redis` | 6379 | *None* | **Isolated on backend network** (zero host exposure) |
| `minio` | 9000/9001 | *None* | **Isolated on backend network** (S3 document API) |

---

## 2. Expected TrueNAS Host Directory Structure

Dockge manages stacks as subdirectories inside its designated stacks directory. On TrueNAS SCALE, this typically resides on your storage pool:

```text
/mnt/<your-pool-name>/stacks/provider-credentialing/
├── compose.yaml              # Stack definition
├── .env                      # Production secrets and configuration
├── manifest.json             # Version and package specification
└── init-db/
    └── 01-init-roles.sh      # Initial PostgreSQL role creation script
```

> [!NOTE]
> Replace `<your-pool-name>` with your actual ZFS pool name (e.g. `/mnt/tank/stacks/provider-credentialing/`). Ensure the dataset permissions grant Docker read/write access.

---

## 3. First-Time Installation Walkthrough

### Step 1: Transfer or Build Application Images
Build the candidate release image on your build machine or directly on TrueNAS (via Docker CLI):

```bash
# 1. Build the release image
docker build -t providercredentialing-app:1.0.0 -f Dockerfile .

# 2. Tag the worker image from the same validated release build
docker tag providercredentialing-app:1.0.0 providercredentialing-worker:1.0.0
```

### Step 2: Create Stack Directory in Dockge
In the Dockge web UI:
1. Click **+ Compose** to create a new stack.
2. Set Stack Name: `provider-credentialing`.
3. Copy the contents of [`deployment/dockge/compose.yaml`](file:///c:/Users/Bhatt/Downloads/provider%20credentialing/deployment/dockge/compose.yaml) into the Compose editor.
4. Create the `init-db/01-init-roles.sh` file inside the stack directory with executable permissions:
   ```bash
   mkdir -p /mnt/<your-pool>/stacks/provider-credentialing/init-db
   cp init-db/01-init-roles.sh /mnt/<your-pool>/stacks/provider-credentialing/init-db/
   chmod +x /mnt/<your-pool>/stacks/provider-credentialing/init-db/01-init-roles.sh
   ```

### Step 3: Generate Strong Secrets and Configure `.env`
Copy [`.env.example`](file:///c:/Users/Bhatt/Downloads/provider%20credentialing/deployment/dockge/.env.example) to `.env` in the stack directory. Generate cryptographically strong secrets using OpenSSL:

```bash
# Generate 32-byte (64-hex-char) AES-256-GCM Master Encryption Key (CRITICAL)
openssl rand -hex 32

# Generate Session JWT Secret
openssl rand -base64 32

# Generate Database Admin and App Passwords
openssl rand -base64 24

# Generate Redis Password
openssl rand -base64 24

# Generate MinIO Secret Password
openssl rand -base64 24

# Generate Initial Setup Token
openssl rand -hex 16
```

Populate the generated values into `.env`.

> [!CAUTION]
> Back up your `ENCRYPTION_KEY` securely in an encrypted password vault (Bitwarden, 1Password, etc.). If this key is lost, all encrypted SSNs, Tax IDs, and MFA secrets become permanently unrecoverable.

### Step 4: Run Initial Database Migrations
Before starting the web application replicas, execute the dedicated migration runner:

```bash
docker compose --profile tools run --rm migration
```

Expected output:
```text
Prisma schema loaded from prisma/schema.prisma
Datasource "db": PostgreSQL database "credentialing", schema "public"
4 migrations found in prisma/migrations
All migrations have been successfully applied.
```

### Step 5: Start the Stack
In the Dockge web UI, click **Deploy**, or run:

```bash
docker compose up -d
```

### Step 6: Verify Health Status
Check that all containers reach healthy status:

```bash
docker compose ps
```

Verify the application health endpoint:
```bash
curl -f http://127.0.0.1:3000/api/health
```

Expected response:
```json
{
  "status": "ok",
  "services": {
    "postgres": "ok",
    "redis": "ok",
    "minio": "ok"
  }
}
```

### Step 7: Initial Super Administrator Onboarding
1. Navigate in your browser to: `http://<truenas-ip>:3000/setup`
2. Enter the `INITIAL_SETUP_TOKEN` configured in your `.env` file.
3. Set your first administrator email, password, and enroll your authenticator app (MFA).
4. Save your 10 emergency recovery codes.

---

## 4. Operational Safety Guarantees

1. **No Volume Deletions:** Never run `docker compose down -v` or delete Docker volumes as part of maintenance.
2. **Backing Service Network Isolation:** Backing databases (PostgreSQL, Redis) and object storage (MinIO) expose **zero host ports**, preventing unauthorized network lateral movement.
3. **Controlled Migrations:** Application startup never runs automatic schema migrations. Migrations are executed via the explicit `migration` runner during planned maintenance windows.
