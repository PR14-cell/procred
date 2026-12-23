<#
.SYNOPSIS
    Automated Upgrade Version Creator & Logger for PowerShell
.DESCRIPTION
    Creates a new versioned release snapshot, bumps image tags, updates manifest,
    and logs the upgrade in UPGRADE-LOG.md and VERSIONS.json.
.EXAMPLE
    .\scripts\create-upgrade-version.ps1 1.1.0
#>
[CmdletBinding()]
param (
    [Parameter(Mandatory = $true, Position = 0)]
    [string]$NewVersion
)

$ErrorActionPreference = "Stop"

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$baseDir = Split-Path -Parent $scriptDir
$stackDir = Join-Path $baseDir "provider-credentialing"
$targetDir = Join-Path $baseDir "v$NewVersion"
$releaseDate = Get-Date -Format "yyyy-MM-dd"

Write-Host "=== Creating Upgrade Version $NewVersion ===" -ForegroundColor Cyan
Write-Host "Base Directory: $baseDir"
Write-Host "Target Snapshot: $targetDir"

if (Test-Path $targetDir) {
    Write-Error "Snapshot directory '$targetDir' already exists."
    return
}

# 1. Update VERSION file
Set-Content -Path (Join-Path $stackDir "VERSION") -Value $NewVersion -Encoding utf8

# 2. Update compose.yaml image tags
$composePath = Join-Path $stackDir "compose.yaml"
$composeContent = Get-Content $composePath -Raw
$composeContent = $composeContent -replace 'providercredentialing-app:\d+\.\d+\.\d+', "providercredentialing-app:$NewVersion"
$composeContent = $composeContent -replace 'providercredentialing-worker:\d+\.\d+\.\d+', "providercredentialing-worker:$NewVersion"
$composeContent = $composeContent -replace 'Release: \d+\.\d+\.\d+', "Release: $NewVersion"
Set-Content -Path $composePath -Value $composeContent -Encoding utf8

# 3. Update manifest.json
$manifestPath = Join-Path $stackDir "manifest.json"
if (Test-Path $manifestPath) {
    $manifest = Get-Content $manifestPath -Raw | ConvertFrom-Json
    $manifest.version = $NewVersion
    $manifest.releaseDate = $releaseDate
    if ($manifest.images.app) { $manifest.images.app.tag = $NewVersion }
    if ($manifest.images.worker) { $manifest.images.worker.tag = $NewVersion }
    $manifest | ConvertTo-Json -Depth 10 | Set-Content -Path $manifestPath -Encoding utf8
}

# 4. Copy to target snapshot
Copy-Item -Path $stackDir -Destination $targetDir -Recurse -Force
Write-Host "[OK] Frozen snapshot created at: $targetDir" -ForegroundColor Green

# 5. Append to UPGRADE-LOG.md
$upgradeLogPath = Join-Path $baseDir "UPGRADE-LOG.md"
$logEntry = @"

### Version $NewVersion - $releaseDate (Production Upgrade)

- **Release Date:** $releaseDate
- **Release Status:** Active Production
- **Manifest File:** [``v$NewVersion/manifest.json``](v$NewVersion/manifest.json)
- **Snapshot Directory:** [``v$NewVersion/``](v$NewVersion/)
- **Dockge Stack Name:** ``provider-credentialing``

#### A. Container Images Specification
| Service | Image Repository | Tag | Base / Notes |
|---|---|:---:|---|
| ``app`` | ``providercredentialing-app`` | ``$NewVersion`` | Node.js 20 Alpine |
| ``worker`` | ``providercredentialing-worker`` | ``$NewVersion`` | Node.js 20 Alpine |
| ``postgres`` | ``postgres`` | ``16-alpine`` | Relational database |
| ``redis`` | ``redis`` | ``7-alpine`` | Queue broker |
| ``minio`` | ``cgr.dev/chainguard/minio`` | ``latest`` | S3 object store |

#### B. Database Schema & Migrations
- **Migration Command:** ``docker compose --profile tools run --rm migration``
- **Breaking Changes:** None reported for this release.

#### C. Volume Preservation
- All 4 persistent data volumes maintained without recreation:
  - ``provider_credentialing_pgdata``
  - ``provider_credentialing_redisdata``
  - ``provider_credentialing_miniodata``
  - ``provider_credentialing_backups``
"@

Add-Content -Path $upgradeLogPath -Value $logEntry -Encoding utf8
Write-Host "[OK] Upgrade logged in: $upgradeLogPath" -ForegroundColor Green

# 6. Update VERSIONS.json
$versionsJsonPath = Join-Path $baseDir "VERSIONS.json"
if (Test-Path $versionsJsonPath) {
    $vData = Get-Content $versionsJsonPath -Raw | ConvertFrom-Json
    $vData.currentVersion = $NewVersion
    $vData.lastUpdated = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")
    
    $newRelease = [PSCustomObject]@{
        version = $NewVersion
        releaseDate = $releaseDate
        releaseType = "minor"
        status = "active-production"
        snapshotDirectory = "docker-compose/v$NewVersion"
        images = [PSCustomObject]@{
            app = "providercredentialing-app:$NewVersion"
            worker = "providercredentialing-worker:$NewVersion"
            postgres = "postgres:16-alpine"
            redis = "redis:7-alpine"
            minio = "cgr.dev/chainguard/minio:latest"
        }
        database = [PSCustomObject]@{
            engine = "PostgreSQL 16"
            migrations = @()
        }
        volumes = @(
            "provider_credentialing_pgdata",
            "provider_credentialing_redisdata",
            "provider_credentialing_miniodata",
            "provider_credentialing_backups"
        )
        breakingChanges = @()
        rollbackAnchor = [PSCustomObject]@{
            supported = $true
            previousVersion = (Get-Content (Join-Path $baseDir "v1.0.0\VERSION") -Raw).Trim()
        }
    }
    
    $releasesList = [System.Collections.ArrayList]@($vData.releases)
    $releasesList.Add($newRelease) | Out-Null
    $vData.releases = $releasesList

    $vData | ConvertTo-Json -Depth 10 | Set-Content -Path $versionsJsonPath -Encoding utf8
    Write-Host "[OK] VERSIONS.json registry updated." -ForegroundColor Green
}

Write-Host "=== Version $NewVersion Successfully Created and Logged ===" -ForegroundColor Cyan
Write-Host "Next steps on TrueNAS SCALE:"
Write-Host "1. Build and tag release images: providercredentialing-app:$NewVersion"
Write-Host "2. Run migrations: docker compose --profile tools run --rm migration"
Write-Host "3. Deploy in Dockge: click 'Deploy' in the Web UI."
