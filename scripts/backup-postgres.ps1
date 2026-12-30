# Backup logique Postgres local (Docker Compose).
# Usage: .\scripts\backup-postgres.ps1 [-OutDir .\backups]

param(
  [string]$OutDir = (Join-Path (Split-Path $PSScriptRoot -Parent) "backups")
)

$ErrorActionPreference = "Stop"
$stamp = Get-Date -Format "yyyyMMdd_HHmmss"
$compose = Join-Path (Split-Path $PSScriptRoot -Parent) "infra\docker\docker-compose.yml"
$dumpName = "gopaas_sign_$stamp.dump"

New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

Write-Host "Dumping Postgres → container /tmp/$dumpName"
docker compose -f $compose exec -T postgres `
  pg_dump -U gopaas_sign -d gopaas_sign -Fc -f "/tmp/$dumpName"

$dest = Join-Path $OutDir $dumpName
Write-Host "Copying to $dest"
docker compose -f $compose cp "postgres:/tmp/$dumpName" $dest

Write-Host "OK: $dest"
Get-Item $dest | Format-List Name, Length, LastWriteTime
