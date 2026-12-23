#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
STACK_DIR="$(cd "$SCRIPT_DIR/../provider-credentialing" && pwd)"

echo "Validating Dockge Stack Compose file in: $STACK_DIR"
cd "$STACK_DIR"
docker compose -f compose.yaml config
echo "[PASS] Docker Compose syntax is valid and healthy!"
