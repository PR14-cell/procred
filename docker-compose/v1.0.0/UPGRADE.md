# Upgrade Procedures & Best Practices
**Provider Credentialing & Payer Enrollment Management System**

This guide outlines the safe, versioned upgrade process for the application in a TrueNAS SCALE / Dockge production environment.

---

## 1. Upgrade Philosophy & Rules

1. **Always Tag Explicitly:** Never use the `latest` tag in production. Every deployment must specify an immutable semantic version (e.g. `1.0.0`, `1.1.0`).
2. **Never Drop Volumes:** Data volumes (`pgdata`, `redisdata`, `miniodata`, `backups_data`) must persist across all upgrades. Never use `docker compose down -v`.
3. **Pre-Upgrade Backup Mandatory:** A full, verified database dump and MinIO snapshot must be completed immediately prior to initiating any upgrade.
4. **Controlled Migrations:** Migrations are applied in a standalone step prior to launching the new application version, ensuring zero concurrency conflicts across replicas.

---

## 2. Step-by-Step Upgrade Workflow

```mermaid
graph TD
    A["1. Health Check & Pre-Upgrade Backup"] --> B["2. Build & Stage Candidate Images"]
    B --> C["3. Update Image Tags in .env"]
    C --> D["4. Execute Prisma Migration Runner"]
    D --> E["5. In-Place Container Recreation (up -d)"]
    E --> F["6. Post-Upgrade Healthcheck & Smoke Test"]
```

### Phase 1: Pre-Upgrade Verification & Backup
1. Verify current system status:
   ```bash
   curl -f http://127.0.0.1:3000/api/health
   ```
2. Trigger an immediate administrative backup via the Web UI (`Admin -> Backup & Restore`) or CLI:
   ```bash
   # Generate an explicit pre-upgrade PostgreSQL dump
   docker compose exec postgres pg_dump -U credentialing_admin -d credentialing -Fc -f /var/lib/postgresql/data/pre_upgrade_backup_$(date +%Y%m%d%H%M%S).dump
   ```
3. Confirm backup file size is non-zero.

### Phase 2: Build and Stage Candidate Release Images
On your build machine or TrueNAS host:
```bash
# Example: Building candidate version 1.1.0
docker build -t providercredentialing-app:1.1.0 -f Dockerfile .
docker tag providercredentialing-app:1.1.0 providercredentialing-worker:1.1.0
```

### Phase 3: Update Version Tags in Configuration
In your stack's `.env` file or Dockge UI:
```ini
APP_IMAGE=providercredentialing-app:1.1.0
WORKER_IMAGE=providercredentialing-worker:1.1.0
```

### Phase 4: Apply Database Migrations
Run the controlled migration runner service before recreating application containers:
```bash
docker compose --profile tools run --rm migration
```

Verify that the output reports all migrations successfully applied without errors:
```text
All migrations have been successfully applied.
```

> [!WARNING]
> If a migration fails or encounters an error, **STOP IMMEDIATELY**. Do not proceed to recreate containers. Consult [`ROLLBACK.md`](file:///c:/Users/Bhatt/Downloads/provider%20credentialing/deployment/dockge/ROLLBACK.md) to inspect and recover.

### Phase 5: In-Place Service Recreation
In Dockge, click **Deploy**, or execute:
```bash
docker compose up -d
```
Docker Compose will download/load the new image layers, recreate the `app` and `worker` containers, and preserve all backing database volumes (`pgdata`, `redisdata`, `miniodata`).

### Phase 6: Post-Upgrade Verification
1. Confirm all containers report `healthy`:
   ```bash
   docker compose ps
   ```
2. Check the unified health endpoint:
   ```bash
   curl -f http://127.0.0.1:3000/api/health
   ```
3. Inspect application logs for unhandled exceptions:
   ```bash
   docker compose logs --tail=100 app
   docker compose logs --tail=100 worker
   ```
4. Perform an administrative smoke test:
   - Log in using an administrator account.
   - Verify Provider directory loads.
   - Verify Organization affiliations load.
   - Test a document download.
