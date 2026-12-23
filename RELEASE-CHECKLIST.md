# Release & Deployment Checklist

- [ ] Run `npm test`, `npm run lint`, and `npm run build` from the application root.
- [ ] Confirm root `prisma/schema.prisma` and its migrations are the release source; the workflow syncs them into `migration/prisma` before building.
- [ ] Validate `docker compose -f compose.yaml -f compose.local.yaml config --quiet`.
- [ ] Confirm `.env` is excluded by `.gitignore` and `.dockerignore`; do not commit secrets or local backup archives.
- [ ] Back up PostgreSQL and MinIO data, and verify `ENCRYPTION_KEY` is escrowed before a production upgrade.
- [ ] Update `APP_VERSION` in the deployment `.env` only after the matching tags are published.
- [ ] For a release, push to `main` or push a semantic tag such as `v1.0.3`; GitHub Actions publishes both GHCR images with `latest`, ref, and semantic-version tags.
- [ ] Deploy with `docker compose pull` followed by `docker compose up -d`; the migration must complete successfully before app and worker start.
- [ ] Verify `docker compose ps`, `/api/health`, and `docker compose logs --tail=50 migration app worker`.
- [ ] Preserve the named volumes `pgdata`, `redisdata`, `miniodata`, and `backups_data`; never use `docker compose down -v` for upgrades.
