# Provider Credentialing & Payer Enrollment System

Healthcare provider credentialing and payer enrollment platform built with **Next.js 16 (App Router)**, **React 18**, **TypeScript**, **PostgreSQL 16**, **Prisma 5**, **MinIO (S3)**, and **Redis 7 + BullMQ**.

## Features
- **Providers & Organizations**: Demographics, NPI validation, AES-256-GCM encrypted SSN/Tax ID (v2 + AAD + key rotation), specialties, locations, and affiliations.
- **Credentials & Enrollments**: State licenses, DEA, board certs, malpractice, 120-day CAQH cycles, payer enrollment lifecycle, follow-ups, missing-item checklists, and revalidation alerts.
- **Document Vault**: MinIO S3 storage with magic-byte validation, SHA-256 integrity checks, versioning, and authenticated streaming downloads.
- **Security & Mandatory MFA**: Two-stage TOTP with replay prevention, single-use HMAC recovery codes, Redis rate limiting, lockout, step-up TOTP on privileged actions, dual PostgreSQL roles (`credentialing_admin` / `credentialing_app`), and append-only audit logs with DB triggers.
- **Operations & Portability**: Tasks, notes, dashboards, CSV exports, BullMQ background worker (`workers/runner.js`), and ZIP backup/restore/reset tools.

## Quick Deploy (Works on Any IP or Domain)

1. Configure `.env` from `.env.example`:
   ```bash
   cp .env.example .env
   openssl rand -hex 32   # run separately for each password/key/token
   ```
   Defaults bind to **`0.0.0.0:3080`** (`HOST_APP_BIND_IP=0.0.0.0`, `HOST_APP_PORT=3080`) with `COOKIE_SECURE=auto`, so the same stack works on `http://<SERVER_IP>:3080`, `http://localhost:3080`, or behind any HTTPS reverse proxy (Nginx Proxy Manager, Caddy, Traefik, Cloudflare Tunnel). PostgreSQL, Redis, and MinIO stay internal-only on the `backend` network.

2. Start with published images (GHCR / Dockge / TrueNAS):
   ```bash
   docker compose pull
   docker compose up -d
   ```
   Or build locally from source:
   ```bash
   docker compose -f compose.yaml -f compose.local.yaml up --build -d
   ```

3. Check health and create the initial admin:
   ```bash
   curl http://<SERVER_IP>:3080/api/health
   ```
   Open `http://<SERVER_IP>:3080/setup` and use `INITIAL_SETUP_TOKEN` to bootstrap the `super_admin` and enroll MFA.

## Operations

- **Reverse proxy (HTTPS):** Forward `Host` / `X-Forwarded-Host`, `X-Forwarded-Proto: https`, and `X-Forwarded-For` to port `3080`. `COOKIE_SECURE=auto` enables `Secure` cookies and HSTS automatically over HTTPS.
- **Upgrade:** Back up first, set `APP_VERSION` in `.env`, then run `docker compose pull && docker compose up -d`. Never run `docker compose down -v`.
- **Rollback:** Set `APP_VERSION` back to the previous image tag and run `docker compose pull && docker compose up -d` (restore DB backup if a migration changed schema).
- **Backup & Restore:** Use the in-app **Admin → System** ZIP export/restore, or `scripts/backup.sh` / `scripts/restore.sh` (PowerShell: `scripts/backup.ps1` / `scripts/restore.ps1`). Always preserve `ENCRYPTION_KEY` separately.

## Local Development

```bash
npm ci
npm run db:generate
npm run db:deploy
npm run lint
npx tsc --noEmit
npm test
npm run build
```
