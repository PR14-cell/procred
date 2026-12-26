# Deployment Guide

Deploy with the single canonical `compose.yaml` (plus optional `compose.local.yaml` when building from source). PostgreSQL, Redis, and MinIO stay strictly internal on the `backend` network with zero host port conflicts.

## 1. Configure `.env`

Copy `.env.example` to `.env` and replace every placeholder with a unique generated value:

```bash
cp .env.example .env
# Generate 64-hex secrets (run once per variable):
openssl rand -hex 32
```

Required variables:
- `DB_ADMIN_PASSWORD` and `DB_APP_PASSWORD` (**64 hex characters** — validated by `init-db/01-init-roles.sh`)
- `REDIS_PASSWORD`
- `MINIO_USER` and `MINIO_PASSWORD`
- `ENCRYPTION_KEY` (**64 hex characters** — preserve safely across upgrades/restores)
- `NEXTAUTH_SECRET` (at least 32 characters)
- `INITIAL_SETUP_TOKEN` (one-time token for `/setup`)

Optional host/network settings:
- `HOST_APP_BIND_IP=0.0.0.0` (default: listen on **all** host IPs; set `127.0.0.1` only if a reverse proxy runs on the same host)
- `HOST_APP_PORT=3080` (default port; change to any free port)
- `NEXTAUTH_URL=http://<SERVER_IP>:3080` (or `https://your-domain.com`)
- `COOKIE_SECURE=auto` (automatically sets `Secure` over HTTPS and omits it over direct HTTP)
- `TRUST_PROXY=true` (set `false` if exposed directly without a reverse proxy)
- `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` (optional at startup)

## 2. Start the Stack

### Using Published Images (GHCR / Dockge / TrueNAS SCALE)
```bash
docker compose pull
docker compose up -d
```

### Building Locally From Source
```bash
docker compose -f compose.yaml -f compose.local.yaml up --build -d
```

The `migration` service runs `prisma migrate deploy` once and exits; `app` and `worker` wait for `postgres` (healthy), `redis` (healthy), `minio` (healthy), and `migration` (completed successfully).

## 3. Verify & Bootstrap

```bash
docker compose ps
docker compose logs --tail=50 migration app worker
curl http://localhost:3080/api/health
```

Open `http://<SERVER_IP>:3080/setup` (using any IP or hostname pointing to the server), enter `INITIAL_SETUP_TOKEN`, create your `super_admin` account, and enroll TOTP MFA.

## 4. Reverse Proxy (Optional HTTPS)

Point Nginx Proxy Manager, Caddy, Traefik, or Cloudflare Tunnel to `http://<SERVER_IP>:3080` (or `http://127.0.0.1:3080` if `HOST_APP_BIND_IP=127.0.0.1`). Forward standard headers:
- `Host` / `X-Forwarded-Host`
- `X-Forwarded-Proto` (`https`)
- `X-Forwarded-For`

With `COOKIE_SECURE=auto`, HSTS and `Secure` cookies turn on automatically when `X-Forwarded-Proto: https` is present.

## 5. Backups & Upgrades

Named volumes (`provider_credentialing_pgdata`, `provider_credentialing_redisdata`, `provider_credentialing_miniodata`, `provider_credentialing_backups`) persist data across image updates. **Never run `docker compose down -v`.**

See [BACKUP-RESTORE.md](BACKUP-RESTORE.md), [UPGRADE.md](UPGRADE.md), and [ROLLBACK.md](ROLLBACK.md) for operational procedures.
