#!/usr/bin/env bash
# ==============================================================================
# Automated Upgrade Version Creator & Logger
# Provider Credentialing & Payer Enrollment Management System
# Usage: ./scripts/create-upgrade-version.sh <version> (e.g. 1.1.0)
# ==============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BASE_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

if [ $# -lt 1 ]; then
    echo "ERROR: Version argument missing."
    echo "Usage: $0 <version> (e.g. $0 1.1.0)"
    exit 1
fi

NEW_VERSION="$1"
RELEASE_DATE="$(date +%Y-%m-%d)"
STACK_DIR="$BASE_DIR/provider-credentialing"
TARGET_SNAPSHOT_DIR="$BASE_DIR/v$NEW_VERSION"

echo "=== Creating Upgrade Version $NEW_VERSION ==="
echo "Base Directory: $BASE_DIR"
echo "Target Snapshot: $TARGET_SNAPSHOT_DIR"

if [ -d "$TARGET_SNAPSHOT_DIR" ]; then
    echo "ERROR: Snapshot directory $TARGET_SNAPSHOT_DIR already exists."
    exit 1
fi

# 1. Update the active stack VERSION file
echo "$NEW_VERSION" > "$STACK_DIR/VERSION"

# 2. Update image tags in provider-credentialing/compose.yaml
sed -i -E "s/providercredentialing-app:[0-9]+\.[0-9]+\.[0-9]+/providercredentialing-app:$NEW_VERSION/g" "$STACK_DIR/compose.yaml"
sed -i -E "s/providercredentialing-worker:[0-9]+\.[0-9]+\.[0-9]+/providercredentialing-worker:$NEW_VERSION/g" "$STACK_DIR/compose.yaml"
sed -i -E "s/Release: [0-9]+\.[0-9]+\.[0-9]+/Release: $NEW_VERSION/g" "$STACK_DIR/compose.yaml"

# 3. Update manifest.json in active stack
if command -v jq >/dev/null 2>&1; then
    jq --arg v "$NEW_VERSION" --arg d "$RELEASE_DATE" \
       '.version = $v | .releaseDate = $d | .images.app.tag = $v | .images.worker.tag = $v' \
       "$STACK_DIR/manifest.json" > "$STACK_DIR/manifest.json.tmp" && mv "$STACK_DIR/manifest.json.tmp" "$STACK_DIR/manifest.json"
fi

# 4. Create the frozen release snapshot directory
cp -r "$STACK_DIR" "$TARGET_SNAPSHOT_DIR"
echo "✓ Frozen snapshot created at: $TARGET_SNAPSHOT_DIR"

# 5. Append upgrade record to UPGRADE-LOG.md
LOG_ENTRY="
### Version $NEW_VERSION - $RELEASE_DATE (Production Upgrade)

- **Release Date:** $RELEASE_DATE
- **Release Status:** Active Production
- **Manifest File:** [\`v$NEW_VERSION/manifest.json\`](v$NEW_VERSION/manifest.json)
- **Snapshot Directory:** [\`v$NEW_VERSION/\`](v$NEW_VERSION/)
- **Dockge Stack Name:** \`provider-credentialing\`

#### A. Container Images Specification
| Service | Image Repository | Tag | Base / Notes |
|---|---|:---:|---|
| \`app\` | \`providercredentialing-app\` | \`$NEW_VERSION\` | Node.js 20 Alpine |
| \`worker\` | \`providercredentialing-worker\` | \`$NEW_VERSION\` | Node.js 20 Alpine |
| \`postgres\` | \`postgres\` | \`16-alpine\` | Relational database |
| \`redis\` | \`redis\` | \`7-alpine\` | Queue broker |
| \`minio\` | \`cgr.dev/chainguard/minio\` | \`latest\` | S3 object store |

#### B. Database Schema & Migrations
- **Migration Command:** \`docker compose --profile tools run --rm migration\`
- **Breaking Changes:** None reported for this release.

#### C. Volume Preservation
- All 4 persistent data volumes maintained without recreation:
  - \`provider_credentialing_pgdata\`
  - \`provider_credentialing_redisdata\`
  - \`provider_credentialing_miniodata\`
  - \`provider_credentialing_backups\`
"

echo "$LOG_ENTRY" >> "$BASE_DIR/UPGRADE-LOG.md"
echo "✓ Upgrade logged in: $BASE_DIR/UPGRADE-LOG.md"

# 6. Update VERSIONS.json if jq is available
if command -v jq >/dev/null 2>&1; then
    NEW_RELEASE_JSON=$(jq -n \
      --arg v "$NEW_VERSION" \
      --arg d "$RELEASE_DATE" \
      --arg snap "docker-compose/v$NEW_VERSION" \
      '{
        version: $v,
        releaseDate: $d,
        releaseType: "minor",
        status: "active-production",
        snapshotDirectory: $snap,
        images: {
          app: ("providercredentialing-app:" + $v),
          worker: ("providercredentialing-worker:" + $v),
          postgres: "postgres:16-alpine",
          redis: "redis:7-alpine",
          minio: "cgr.dev/chainguard/minio:latest"
        },
        database: {
          engine: "PostgreSQL 16",
          migrations: []
        },
        volumes: [
          "provider_credentialing_pgdata",
          "provider_credentialing_redisdata",
          "provider_credentialing_miniodata",
          "provider_credentialing_backups"
        ],
        breakingChanges: [],
        rollbackAnchor: {
          supported: true
        }
      }')

    jq --arg v "$NEW_VERSION" \
       --arg d "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
       --argjson r "$NEW_RELEASE_JSON" \
       '.currentVersion = $v | .lastUpdated = $d | .releases += [$r]' \
       "$BASE_DIR/VERSIONS.json" > "$BASE_DIR/VERSIONS.json.tmp" && mv "$BASE_DIR/VERSIONS.json.tmp" "$BASE_DIR/VERSIONS.json"
    echo "✓ VERSIONS.json registry updated."
fi

echo "=== Version $NEW_VERSION Successfully Created and Logged ==="
echo "Next steps on TrueNAS SCALE:"
echo "1. Build and tag release images: providercredentialing-app:$NEW_VERSION"
echo "2. Run migrations: docker compose --profile tools run --rm migration"
echo "3. Deploy in Dockge: click 'Deploy' in the Web UI."
