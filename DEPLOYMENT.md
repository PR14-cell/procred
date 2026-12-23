# Production Deployment & Operational Guide

This document provides operational instructions for deploying and managing the **Provider Credentialing & Payer Enrollment Management System** in a containerized production environment.

---

## 1. Environment Configuration

Create a production `.env` file based on `.env.example`. Ensure strong, cryptographically generated secrets are configured:

```ini
# Database Passwords (Dual-Role Architecture)
DB_ADMIN_PASSWORD=strong_random_admin_password_here
DB_APP_PASSWORD=strong_random_app_password_here
POSTGRES_DB=credentialing

# Redis Cache & Queues (Correction C2)
REDIS_PASSWORD=strong_random_redis_password_here

# MinIO S3 Document Storage
MINIO_USER=minio_admin_user
MINIO_PASSWORD=strong_random_minio_password_here

# Encryption Key (32-byte / 64-hex-character AES-256-GCM key)
ENCRYPTION_KEY=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef

# JWT & Authentication
NEXTAUTH_SECRET=min_32_chars_random_secret_for_session_tokens
NEXTAUTH_URL=https://credentialing.yourdomain.com
INITIAL_ADMIN_PASSWORD=unique_password_for_fresh_install_reset_only

# SMTP Email Configuration
SMTP_HOST=smtp.mailgun.org
SMTP_PORT=587
SMTP_USER=postmaster@yourdomain.com
SMTP_PASS=your_smtp_password
SMTP_FROM=notifications@yourdomain.com
```

---

## 2. Docker Compose Production Deployment

The system is deployed using `docker-compose.yml` with 6 runtime services and an on-demand migration runner:

```
[ Internet ]
      │
      ▼
┌──────────────┐
│ Caddy Proxy  │ (Ports 80/443, Automatic HTTPS, TLS termination)
└──────┬───────┘
       │ internal network (frontend)
       ▼
┌──────────────┐      ┌─────────────────────────┐
│ Next.js App  ├─────►│ BullMQ Worker Container │
└──────┬───────┘      └────────────┬────────────┘
       │ internal network (backend)│
       ├───────────────────────────┼───────────────────────────┐
       ▼                           ▼                           ▼
┌──────────────┐            ┌──────────────┐            ┌──────────────┐
│ PostgreSQL 16│            │   Redis 7    │            │ MinIO Storage│
│ (Named Vol)  │            │ (Named Vol)  │            │ (Named Vol)  │
└──────────────┘            └──────────────┘            └──────────────┘
```

### Deployment Commands
```bash
# Docker Deployment

The root `compose.yaml` deploys versioned images from GitHub Container Registry. Set `APP_VERSION` once in `.env`; app, worker, and migrations use the corresponding versioned tags. The worker shares the app image and runs `node workers/runner.js`.

## Local Test

Copy `.env.example` to `.env`, replace every placeholder with a unique value, and keep `COOKIE_SECURE=false` for direct local HTTP. Then run:

```powershell
docker compose -f compose.yaml -f compose.local.yaml up --build -d
docker compose ps
docker compose logs --tail=50 migration app worker
Invoke-RestMethod http://localhost:3000/api/health
```

The local overlay builds the app, worker, and migration images from this checkout and publishes port 3000.

## Dockge / TrueNAS

1. Copy the project root to the persistent Dockge stack directory and configure `.env` from `.env.example`.
2. Set `APP_VERSION` to a published release and configure `NEXTAUTH_URL`, `COOKIE_SECURE=true`, and SMTP for the deployment.
3. Deploy with `docker compose pull` and `docker compose up -d`. The migration runs once and app/worker wait for its success.
4. Verify `docker compose ps`, the HTTPS `/api/health` endpoint, and the migration/app/worker logs.

GitHub Actions publishes app/worker and migration images to `ghcr.io/pr14-cell` on pushes to `main` and version tags such as `v1.0.3`. See `UPGRADE.md`, `ROLLBACK.md`, and `BACKUP-RESTORE.md` before production changes.

The named volumes `pgdata`, `redisdata`, `miniodata`, and `backups_data` retain database, queue, object-storage, and application backup data across image replacements. Never run `docker compose down -v` or remove these volumes during an upgrade.
  "status": "ok",
