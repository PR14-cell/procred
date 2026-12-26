# Provider Credentialing & Payer Enrollment Management System

Web-based healthcare provider credentialing and payer enrollment platform built with **Next.js 16 (App Router)**, **React 18**, **TypeScript**, **PostgreSQL 16**, **Prisma 5**, **MinIO (S3-compatible object storage)**, and **Redis 7 + BullMQ**.

## Features
- **Provider Management**: Demographics, 10-digit NPI validation, AES-256-GCM encrypted SSN/Tax ID (v2 + AAD context binding + key rotation), specialties, locations, and organizations.
- **Credential & Expiration Tracking**: State licenses, DEA registrations, board certifications, malpractice insurance, and 120-day CAQH attestation cycles.
- **Payer Enrollments**: Individual and group enrollment tracking, status history, follow-up logs, missing-item checklists, and revalidation alerts.
- **Document Vault**: MinIO-backed storage with magic-byte validation, SHA-256 integrity checks, versioning, and authenticated streaming downloads.
- **Security & Mandatory MFA**: Two-stage TOTP authentication with replay prevention, single-use HMAC recovery codes, Redis rate limiting, account lockout, step-up TOTP on privileged actions, dual PostgreSQL roles (`credentialing_admin` / `credentialing_app`), and append-only audit logs with database triggers.
- **Operations & Portability**: Assignable tasks, notes, executive dashboards, CSV exports, BullMQ background worker (`workers/runner.js`), and ZIP backup/restore/reset tools.

## Quick Deploy (Works on Any IP or Domain)

1. Copy `.env.example` to `.env` and fill in generated secrets:
   ```bash
   cp .env.example .env
   openssl rand -hex 32   # run separately for DB_ADMIN_PASSWORD, DB_APP_PASSWORD, REDIS_PASSWORD, MINIO_PASSWORD, ENCRYPTION_KEY, NEXTAUTH_SECRET, INITIAL_SETUP_TOKEN
   ```
   Defaults bind the app to **`0.0.0.0:3080`** (`HOST_APP_BIND_IP=0.0.0.0`, `HOST_APP_PORT=3080`) with `COOKIE_SECURE=auto`, so it is immediately reachable at `http://<SERVER_IP>:3080` or behind any HTTPS reverse proxy (Nginx Proxy Manager, Caddy, Traefik, Cloudflare Tunnel).

2. Start using published GHCR images (recommended):
   ```bash
   docker compose pull
   docker compose up -d
   ```
   Or build directly from this repository:
   ```bash
   docker compose -f compose.yaml -f compose.local.yaml up --build -d
   ```

3. Verify health and complete first-time admin setup:
   ```bash
   curl http://localhost:3080/api/health
   # or from another machine:
   curl http://<SERVER_IP>:3080/api/health
   ```
   Open `http://<SERVER_IP>:3080/setup` and use your `INITIAL_SETUP_TOKEN` to create the initial `super_admin` and enroll MFA.

See [DEPLOYMENT.md](DEPLOYMENT.md) for reverse-proxy, TrueNAS/Dockge, upgrade, and backup/restore details.

## Local Development & Verification

```bash
npm ci
npm run db:generate
npm run db:deploy
npm run lint
npx tsc --noEmit
npm test
npm run build
```

Operational scripts live under `scripts/` (`backup.sh`/`backup.ps1`, `restore.sh`/`restore.ps1`, `re-encrypt-data.ts`, `seed-fictional-providers.ts`).
