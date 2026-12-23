<#
.SYNOPSIS
    Validates Dockge Stack Docker Compose configurations.
#>
$ErrorActionPreference = "Stop"
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$baseDir = Split-Path -Parent $scriptDir
$stackDir = Join-Path $baseDir "provider-credentialing"

Write-Host "Validating Dockge Stack Compose file in: $stackDir" -ForegroundColor Cyan
Set-Location $stackDir

try {
    $output = docker compose -f compose.yaml config
    Write-Host "[PASS] Docker Compose syntax is valid and healthy!" -ForegroundColor Green
} catch {
    Write-Error "Docker Compose validation failed: $_"
}
