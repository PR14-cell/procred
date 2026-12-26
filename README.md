# Provider Credentialing & Payer Enrollment System

Healthcare provider credentialing and payer enrollment platform built with **Next.js 16 (App Router)**, **React 18**, **TypeScript**, **PostgreSQL 16**, **Prisma 5**, **MinIO (S3)**, and **Redis 7 + BullMQ**.

## Features
- **Providers & Organizations**: Demographics, NPI validation, AES-256-GCM encrypted SSN/Tax ID (v2 + AAD + key rotation), specialties, locations, and affiliations.
- **Credentials & Enrollments**: State licenses, DEA, board certs, malpractice, 120-day CAQH cycles, payer enrollment lifecycle, follow-ups, missing-item checklists, and revalidation alerts.
- **Document Vault**: MinIO S3 storage with magic-byte validation, SHA-256 integrity checks, versioning, and authenticated streaming downloads.
- **Security & Mandatory MFA**: Two-stage TOTP with replay prevention, single-use HMAC recovery codes (rotation-aware via `ENCRYPTION_KEY_PREVIOUS`), Redis rate limiting, lockout, step-up TOTP on privileged actions, dual PostgreSQL roles (`credentialing_admin` / `credentialing_app`), and append-only audit logs with DB triggers.
- **Operations & Portability**: Tasks, notes, dashboards, CSV exports, BullMQ background worker (`workers/runner.js`), and ZIP backup/restore/reset tools.

## Quick Deploy (Docker Compose / Dockge / Portainer / TrueNAS)

`compose.yaml` is self-contained (no hardcoded stack name, no hardcoded volume names, and no required host bind-mounts besides your `.env`). Docker Compose derives the project and volume names from the directory or stack name.

### 1. Create `.env` and generate secrets
```bash
cp .env.example .env
# Generate a separate 64-hex-char value for EACH required secret:
# DB_ADMIN_PASSWORD, DB_APP_PASSWORD, REDIS_PASSWORD, MINIO_PASSWORD,
# ENCRYPTION_KEY, NEXTAUTH_SECRET, INITIAL_SETUP_TOKEN
openssl rand -hex 32
```
On Windows PowerShell (without OpenSSL):
```powershell
-join ((1..32) | ForEach-Object { '{0:x2}' -f (Get-Random -Max 256) })
```
- `DB_APP_PASSWORD` **must** be 64 hex characters (keeps both PostgreSQL URI and role-bootstrap SQL safe).
- `ENCRYPTION_KEY` **must** be 64 hex characters (not sequential/repeated placeholders).
- Defaults bind to **`0.0.0.0:3080`** (`HOST_APP_BIND_IP=0.0.0.0`, `HOST_APP_PORT=3080`) with `COOKIE_SECURE=auto`, working on `http://<SERVER_IP>:3080`, `http://localhost:3080`, or behind any HTTPS reverse proxy. PostgreSQL, Redis, and MinIO stay internal-only on the `backend` network.

> **Upgrading from an older deployment that used `provider_credentialing_*` volumes?**
> Older `compose.yaml` files hardcoded `name: provider-credentialing` and volume names like `provider_credentialing_pgdata`. To keep using those exact volumes instead of creating empty ones, add `COMPOSE_PROJECT_NAME=provider_credentialing` to `.env` or map them as `external: true` in a local override file. Never run `docker compose down -v`.

### 2. Start the stack
Using published GHCR images (recommended for Dockge / Portainer / TrueNAS):
```bash
docker compose config --quiet
docker compose pull
docker compose up -d
```
Or build locally from source:
```bash
docker compose -f compose.yaml -f compose.local.yaml up --build -d
```

The `migration` container automatically creates/updates the `credentialing_app` role (on both **fresh** and **existing** PostgreSQL databases), runs `prisma migrate deploy`, and applies least-privilege grants plus `audit_logs` immutability permissions before `app` and `worker` start.

> **Recovering an existing database stuck on a previously failed `20261023073000_add_organization_management` migration:**
> If an earlier run failed with `ERROR: role "credentialing_app" does not exist` (`42704`), Prisma records that migration as failed (`P3009`). Mark it rolled back once, then restart:
> ```bash
> docker compose run --rm --entrypoint npx migration --no-install prisma migrate resolve --rolled-back 20261023073000_add_organization_management --schema ./prisma/schema.prisma
> docker compose up -d
> ```

### 3. Verify deployment
```bash
docker compose ps -a
docker compose logs --tail=100 migration
docker compose logs --tail=50 app worker
curl -fsS http://<SERVER_IP>:3080/api/health
```
Open `http://<SERVER_IP>:3080/setup` and use `INITIAL_SETUP_TOKEN` to create the initial `super_admin` and enroll MFA.

## Encryption Key Rotation (`ENCRYPTION_KEY` & `ENCRYPTION_KEY_PREVIOUS`)

Encrypted database fields use AES-256-GCM version `0x02` with bound AAD contexts:
- `Provider.ssnEncrypted` (`provider.ssn`)
- `Organization.taxIdEncrypted` (`organization.taxId`)
- `User.totpSecretEncrypted` / `User.mfaPendingSecretEncrypted` (`user.totp_secret`)
- `CaqhProfile.passwordEncrypted` (`credential.password`)

Unused MFA recovery code HMACs are also verified against both `ENCRYPTION_KEY` and `ENCRYPTION_KEY_PREVIOUS` during rotation.

To rotate `ENCRYPTION_KEY` without losing access to existing data:
1. Back up PostgreSQL, MinIO, and your current `.env` (`ENCRYPTION_KEY`) to a safe offline location.
2. Generate a new 64-hex-char key: `openssl rand -hex 32`.
3. Update `.env`:
   ```env
   ENCRYPTION_KEY_PREVIOUS=<OLD_64_HEX_KEY>
   ENCRYPTION_KEY=<NEW_64_HEX_KEY>
   ```
4. Restart `app` and `worker` so they read both keys:
   ```bash
   docker compose up -d app worker
   ```
5. From a repo checkout with Node dependencies installed (pointing `DATABASE_URL` at your database and setting both `ENCRYPTION_KEY` and `ENCRYPTION_KEY_PREVIOUS`), run a dry-run check and then re-encrypt all rows:
   ```bash
   npx tsx scripts/re-encrypt-data.ts --dry-run
   npx tsx scripts/re-encrypt-data.ts
   ```
   Confirm the script exits with code `0` and prints `Failures: 0`.
   *(Note: `scripts/re-encrypt-data.ts` is not bundled in the minimal standalone runtime image.)*
6. Note on MFA recovery codes: existing unused recovery codes continue working while `ENCRYPTION_KEY_PREVIOUS` is set. Before clearing `ENCRYPTION_KEY_PREVIOUS`, ask users to regenerate recovery codes from their profile settings if you want old codes invalidated.
7. Remove `ENCRYPTION_KEY_PREVIOUS=` from `.env` and restart:
   ```bash
   docker compose up -d app worker
   ```

## Operations

- **Reverse proxy (HTTPS):** Forward `Host` / `X-Forwarded-Host`, `X-Forwarded-Proto: https`, and `X-Forwarded-For` to port `3080`. `COOKIE_SECURE=auto` enables `Secure` cookies and HSTS automatically over HTTPS.
- **Upgrade:** Back up first, optionally update `APP_VERSION` in `.env`, then run `docker compose pull && docker compose up -d`. Never run `docker compose down -v`.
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
