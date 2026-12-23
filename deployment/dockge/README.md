# Provider Credentialing & Payer Enrollment Management System
## TrueNAS SCALE & Dockge Deployment Guide

This package provides a production-grade, reproducible deployment specification for hosting the **Provider Credentialing & Payer Enrollment Management System** on **TrueNAS SCALE** using **Dockge**.

---

## 1. Architecture & Port Topology

The stack runs 5 core container services across two isolated Docker networks:

```
[ Internet / LAN Client ]
               │
         ▼ HTTPS (TLS terminates at the separately configured TrueNAS reverse proxy)
       ┌─────────────────┐
       │ Reverse Proxy   │
       └────────┬────────┘
    ▼ HTTP upstream :3000
       ┌──────────────┐
       │     app      │  (Next.js 16 Web Application)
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
| `app` | 3000 | `127.0.0.1:3000` by default | Reverse-proxy upstream (configurable via `HOST_APP_BIND_IP` and `HOST_APP_PORT`) |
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

## 3. HTTPS Reverse Proxy Requirements

This package does **not** configure TLS or install a reverse proxy. Configure the TrueNAS reverse proxy separately with a valid certificate and route the public HTTPS hostname to the app's internal HTTP port `3000`.

- Set `NEXTAUTH_URL` to the canonical public `https://` URL.
- Keep `COOKIE_SECURE=true` in production.
- Set `TRUST_PROXY=true` only when the proxy overwrites `X-Forwarded-For` and provides trustworthy forwarding headers.
- The default `HOST_APP_BIND_IP=127.0.0.1` is reachable by a proxy running on the TrueNAS host. If the proxy is another container, bind to the NAS's specific LAN address and firewall the app port so only that proxy can reach it. Do not expose the app port to the Internet.

The upstream connection from the reverse proxy to the app is HTTP; TLS terminates at the proxy. Use HTTPS for all client access.

## 4. First-Time Installation Walkthrough

### Step 1: Build and Transfer Versioned Images
The worker intentionally uses the same application image; its Compose command starts `workers/runner.js`. Build both the app and dedicated Prisma migration image from the same source revision:

```bash
# Run from the project root on a build machine with Docker
docker build -t trunasdock/providercredentialing-app:1.0.2 -f Dockerfile .
docker build -t trunasdock/providercredentialing-migrations:1.0.2 -f Dockerfile.migrate .
docker save trunasdock/providercredentialing-app:1.0.2 trunasdock/providercredentialing-migrations:1.0.2 -o provider-credentialing-1.0.2-images.tar
```

Transfer the image archive to TrueNAS and load it with `docker load -i provider-credentialing-1.0.2-images.tar`, or pull both tags from Docker Hub after configuring `APP_IMAGE` and `MIGRATION_IMAGE`.

### Step 2: Create Stack Directory in Dockge
In the Dockge web UI:
1. Click **+ Compose** to create a new stack.
2. Set Stack Name: `provider-credentialing`.
3. Copy the contents of `deployment/dockge/compose.yaml` into the Compose editor.
4. Create the `init-db/01-init-roles.sh` file inside the stack directory with executable permissions:
   ```bash
   mkdir -p /mnt/<your-pool>/stacks/provider-credentialing/init-db
   cp init-db/01-init-roles.sh /mnt/<your-pool>/stacks/provider-credentialing/init-db/
   chmod +x /mnt/<your-pool>/stacks/provider-credentialing/init-db/01-init-roles.sh
   ```

### Step 3: Generate Strong Secrets and Configure `.env`
Copy `.env.example` to `.env` in the stack directory. Generate cryptographically strong secrets using OpenSSL:

```bash
# Generate 32-byte (64-hex-char) AES-256-GCM Master Encryption Key (CRITICAL)
openssl rand -hex 32

# Generate Session JWT Secret
openssl rand -base64 32

# Generate URL-safe Database Admin and App Passwords
openssl rand -hex 32

# Generate Redis Password
openssl rand -hex 32

# Generate MinIO Secret Password
openssl rand -hex 32

# Generate Initial Setup Token
openssl rand -hex 16
```

Populate the generated values into `.env`.

> [!CAUTION]
> Back up your `ENCRYPTION_KEY` securely in an encrypted password vault (Bitwarden, 1Password, etc.). If this key is lost, all encrypted SSNs, Tax IDs, and MFA secrets become permanently unrecoverable.

### Step 4: Run Initial Database Migrations
Before starting the web application, execute the dedicated migration image. It contains Prisma CLI, schema, and migrations, and runs only `prisma migrate deploy`:

```bash
docker compose --profile tools run --rm migration
```

Expected output:
```text
Prisma schema loaded from prisma/schema.prisma
Datasource "db": PostgreSQL database "credentialing", schema "public"
6 migrations found in prisma/migrations
All migrations have been successfully applied.
```

The audit immutability triggers are installed by a timestamped Prisma migration. Re-running the migration runner is safe: Prisma records applied migrations and the trigger DDL is idempotent.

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
1. Navigate in your browser to the HTTPS reverse-proxy URL: `https://<your-domain>/setup`
2. Enter the `INITIAL_SETUP_TOKEN` configured in your `.env` file.
3. Set your first administrator email, password, and enroll your authenticator app (MFA).
4. Save your 10 emergency recovery codes.

---

## 4. Operational Safety Guarantees

1. **No Volume Deletions:** Never run `docker compose down -v` or delete Docker volumes as part of maintenance.
2. **Backing Service Network Isolation:** Backing databases (PostgreSQL, Redis) and object storage (MinIO) expose **zero host ports**, preventing unauthorized network lateral movement.
3. **Controlled Migrations:** Application startup never runs automatic schema migrations. Migrations are executed via the explicit `migration` runner during planned maintenance windows.
