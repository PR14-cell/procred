# Release & Deployment Checklist
**Provider Credentialing & Payer Enrollment Management System**

Use this checklist before releasing or deploying any new version to TrueNAS SCALE / Dockge.

---

## 1. Pre-Release Verification (Build Environment)

- [ ] **TypeScript Compilation:**
  ```bash
  npx tsc --noEmit
  ```
  *Requirement: 0 compilation errors.*
- [ ] **ESLint Static Analysis:**
  ```bash
  npm run lint
  ```
  *Requirement: 0 errors.*
- [ ] **Automated Test Matrix:**
  ```bash
  npx vitest run
  ```
  *Requirement: Required tests pass using an isolated test database; do not run reset/restore suites against production data.*
- [ ] **Production Standalone Build:**
  ```bash
  npm run build
  ```
  *Requirement: Successful exit code 0; `.next/standalone` created with all 27 pages.*
- [ ] **Prisma Migration Verification:**
  ```bash
  docker compose --profile tools run --rm migration status
  ```
  *Requirement: 0 pending migrations; schema in sync.*
- [ ] **Audit Immutability:** Verify `audit_no_update` and `audit_no_delete` triggers exist after `prisma migrate deploy`.
- [ ] **Secret Exposure Audit:**
  - [ ] `.env` is listed in `.dockerignore` and `.gitignore`.
  - [ ] No hardcoded passwords, JWT secrets, or encryption keys in source files.
  - [ ] `deployment/dockge/.env.example` contains placeholders only; generate a unique encryption key and unique service secrets for each deployment.

---

## 2. Image Packaging & Tagging

- [ ] Build candidate application image with immutable semantic version tag:
  ```bash
  docker build -t trunasdock/providercredentialing-app:1.0.2 -f Dockerfile .
  ```
- [ ] Build a dedicated Prisma migration image containing the CLI and current migration directory:
  ```bash
  docker build -t trunasdock/providercredentialing-migrations:1.0.2 -f Dockerfile.migrate .
  ```
- [ ] Verify `docker compose --profile tools run --rm migration --version` and confirm the worker uses the app image with `node workers/runner.js`.
- [ ] Verify image build labels and sizes (`docker images | grep providercredentialing`).
- [ ] Validate Dockge compose syntax:
  ```bash
  docker compose -f deployment/dockge/compose.yaml config
  ```
  *Requirement: Valid YAML structure, zero syntax errors.*

---

## 3. Pre-Deployment (TrueNAS / Dockge Host)

- [ ] Verify TrueNAS host resources (Minimum 4 GB RAM free, 20 GB free disk space on pool).
- [ ] Confirm dataset permissions on `/mnt/<pool>/stacks/provider-credentialing/`.
- [ ] Copy `.env.example` to `.env` and populate strong, unique production secrets.
- [ ] Securely back up `ENCRYPTION_KEY` in an organizational password vault.
- [ ] Confirm `init-db/01-init-roles.sh` has executable permissions (`chmod +x`).
- [ ] (If upgrading) Execute pre-upgrade database dump and verify non-zero size.

---

## 4. Deployment Execution

- [ ] Configure the TrueNAS HTTPS reverse proxy and set `NEXTAUTH_URL`, `COOKIE_SECURE=true`, and trusted proxy headers before user access.
- [ ] Apply database migrations via controlled migration runner:
  ```bash
  docker compose --profile tools run --rm migration
  ```
- [ ] Launch application stack:
  ```bash
  docker compose up -d
  ```
- [ ] Wait 30 seconds for initial container health checks to settle.

---

## 5. Post-Deployment Verification

- [ ] Confirm all containers report `healthy`:
  ```bash
  docker compose ps
  ```
- [ ] Query application health endpoint:
  ```bash
  curl -f http://127.0.0.1:3000/api/health
  ```
  *Requirement: `{"status": "ok", "services": {"postgres": "ok", "redis": "ok", "minio": "ok"}}`.*
- [ ] Inspect container logs for startup errors:
  ```bash
  docker compose logs --tail=50 app
  docker compose logs --tail=50 worker
  ```
- [ ] Perform administrative smoke test:
  - [ ] Log in with Super Administrator account (including MFA).
  - [ ] Access Provider directory and view masked SSN.
  - [ ] Access Organization directory and verify provider affiliations.
  - [ ] Test a document upload and secure download.
- [ ] Check `audit_logs` table in PostgreSQL to verify that deployment and login events were logged.

---

## 6. Sign-Off & Documentation

- [ ] Update [`CHANGELOG.md`](file:///c:/Users/Bhatt/Downloads/provider%20credentialing/deployment/dockge/CHANGELOG.md) with deployment date and operator name.
- [ ] Record deployment in operational handover notes.
- [ ] Confirm TrueNAS periodic snapshot task is active for the stack dataset.
