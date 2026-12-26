import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const HEX_64_RE = /^[0-9a-fA-F]{64}$/;
const SEQUENTIAL_PLACEHOLDER = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const SCHEMA_PATH = resolve(process.cwd(), 'prisma', 'schema.prisma');
const PRISMA_ENTRY = resolve(process.cwd(), 'node_modules', 'prisma', 'build', 'index.js');

function fail(message) {
  console.error(`[migration] ERROR: ${message}`);
  process.exit(1);
}

function validateAppPassword(password) {
  if (!password || typeof password !== 'string') {
    fail(
      'DB_APP_PASSWORD must be set. Generate one with: openssl rand -hex 32'
    );
  }
  const trimmed = password.trim();
  if (!HEX_64_RE.test(trimmed)) {
    fail(
      'DB_APP_PASSWORD must be a 64-character hexadecimal string (32 bytes) so it is safe in PostgreSQL URIs and SQL. Generate one with: openssl rand -hex 32'
    );
  }
  if (trimmed.toLowerCase() === SEQUENTIAL_PLACEHOLDER || /^(.)\1+$/.test(trimmed.toLowerCase())) {
    fail(
      'DB_APP_PASSWORD must not be a placeholder or repeated character. Generate one with: openssl rand -hex 32'
    );
  }
  return trimmed;
}

function runPrisma(args, options = {}) {
  const useNodeEntry = existsSync(PRISMA_ENTRY);
  const cmd = useNodeEntry ? process.execPath : 'npx';
  const fullArgs = useNodeEntry ? [PRISMA_ENTRY, ...args] : ['--no-install', 'prisma', ...args];
  return spawnSync(cmd, fullArgs, {
    stdio: options.input !== undefined ? ['pipe', 'inherit', 'inherit'] : 'inherit',
    input: options.input,
    env: process.env,
    encoding: 'utf8',
  });
}

function buildPreMigrationSql(appPasswordHex) {
  // appPasswordHex is validated to match /^[0-9a-fA-F]{64}$/, so it cannot contain quotes or SQL metacharacters.
  return `
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'credentialing_app') THEN
    CREATE ROLE credentialing_app WITH LOGIN PASSWORD '${appPasswordHex}';
  ELSE
    ALTER ROLE credentialing_app WITH LOGIN PASSWORD '${appPasswordHex}';
  END IF;
END
$$;

DO $$
BEGIN
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO credentialing_app', current_database());
END
$$;

GRANT USAGE ON SCHEMA public TO credentialing_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO credentialing_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO credentialing_app;
`;
}

function buildPostMigrationSql() {
  return `
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO credentialing_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO credentialing_app;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'audit_logs') THEN
    REVOKE UPDATE, DELETE, TRUNCATE ON TABLE "audit_logs" FROM credentialing_app;
    GRANT INSERT, SELECT ON TABLE "audit_logs" TO credentialing_app;
  END IF;
END
$$;
`;
}

function main() {
  if (!process.env.DATABASE_URL || !process.env.DATABASE_URL.trim()) {
    fail('DATABASE_URL must be set for migrations.');
  }
  if (!existsSync(SCHEMA_PATH)) {
    fail(`Prisma schema not found at ${SCHEMA_PATH}.`);
  }

  const appPasswordHex = validateAppPassword(process.env.DB_APP_PASSWORD);

  console.log('[migration] Ensuring credentialing_app role and base privileges exist...');
  const preResult = runPrisma(['db', 'execute', '--stdin', '--schema', SCHEMA_PATH], {
    input: buildPreMigrationSql(appPasswordHex),
  });
  if (preResult.error) {
    fail(`Failed to run prisma db execute: ${preResult.error.message}`);
  }
  if (preResult.status !== 0) {
    fail(
      `Pre-migration role bootstrap failed with exit code ${preResult.status}. Verify DATABASE_URL points to a PostgreSQL role with permission to create roles and grant privileges.`
    );
  }

  console.log('[migration] Running prisma migrate deploy...');
  const deployResult = runPrisma(['migrate', 'deploy', '--schema', SCHEMA_PATH]);
  if (deployResult.error) {
    fail(`Failed to run prisma migrate deploy: ${deployResult.error.message}`);
  }
  if (deployResult.status !== 0) {
    console.error(
      '[migration] HINT: If an existing database previously recorded a failed migration (P3009), such as 20261023073000_add_organization_management from before credentialing_app existed, inspect _prisma_migrations and mark it rolled back once before retrying:'
    );
    console.error(
      '[migration]   docker compose run --rm --entrypoint npx migration --no-install prisma migrate resolve --rolled-back 20261023073000_add_organization_management --schema ./prisma/schema.prisma'
    );
    fail(`prisma migrate deploy exited with code ${deployResult.status}.`);
  }

  console.log('[migration] Applying post-migration least-privilege grants and audit_logs protections...');
  const postResult = runPrisma(['db', 'execute', '--stdin', '--schema', SCHEMA_PATH], {
    input: buildPostMigrationSql(),
  });
  if (postResult.error) {
    fail(`Failed to apply post-migration grants: ${postResult.error.message}`);
  }
  if (postResult.status !== 0) {
    fail(`Post-migration grants failed with exit code ${postResult.status}.`);
  }

  console.log('[migration] Database role bootstrap, migrations, and grants completed successfully.');
}

main();
