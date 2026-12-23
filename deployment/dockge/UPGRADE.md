# Upgrade Procedures & Best Practices
**Provider Credentialing & Payer Enrollment Management System**

This procedure applies versioned images to an existing TrueNAS SCALE / Dockge stack. It never resets PostgreSQL or deletes Docker volumes.

## 1. Rules

1. Use immutable image tags; do not use `latest`.
2. Never run `docker compose down -v`, remove named volumes, or use `prisma migrate reset` / `prisma db push` during an upgrade.
3. Create and verify a coordinated application ZIP and an off-host backup before an upgrade.
4. Preserve the existing `ENCRYPTION_KEY`; changing it can make previously encrypted values unrecoverable.
5. Apply migrations with the dedicated migration image before replacing app/worker containers.

## 2. Build and Transfer Images

Build both images from the same project source revision on a Docker build host:

```bash
docker build -t trunasdock/providercredentialing-app:1.0.2 -f Dockerfile .
docker build -t trunasdock/providercredentialing-migrations:1.0.2 -f Dockerfile.migrate .
docker save trunasdock/providercredentialing-app:1.0.2 trunasdock/providercredentialing-migrations:1.0.2 -o provider-credentialing-1.0.2-images.tar
```

Transfer the archive to TrueNAS and load it with `docker load -i provider-credentialing-1.0.2-images.tar`, or use Docker Hub. The worker intentionally uses the app image and runs `node workers/runner.js`; no separate worker image is required.

Update `APP_IMAGE` and `MIGRATION_IMAGE` in the stack `.env` to the new tags.

## 3. Pre-Upgrade Checks

1. Confirm all services are healthy and the HTTPS reverse-proxy URL works.
2. Create and verify a coordinated System Administration ZIP, download an off-host copy, and verify that the original encryption key is safely escrowed.
3. Confirm the new image tags are available locally or from the configured private registry.

## 4. Apply Migrations

Run the dedicated migration image before deploying the new app image:

```bash
docker compose --profile tools run --rm migration
```

The dedicated image contains only Node, the Prisma CLI, and the current `prisma/migrations` directory. It executes `prisma migrate deploy`; it does not reset or push the schema. Timestamped migrations install schema changes and audit immutability triggers. If migration fails, stop and follow `ROLLBACK.md`; do not recreate app or worker containers until the failure is understood.

## 5. Recreate Services Without Removing Volumes

Deploy in Dockge or run:

```bash
docker compose up -d
```

This recreates changed services while retaining `pgdata`, `redisdata`, `miniodata`, and `backups_data`. Never add `-v`.

## 6. Verify

1. Check `docker compose ps` for healthy app, worker, Postgres, Redis, and MinIO services.
2. Check the health endpoint through the configured HTTPS proxy.
3. Review app and worker logs for errors.
4. Smoke-test login/MFA, provider/enrollment pages, document access, and background jobs.
5. Confirm the migration status is current before closing the maintenance window.