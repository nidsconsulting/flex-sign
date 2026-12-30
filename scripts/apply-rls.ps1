# Applique la securite base de donnees (developpement local), avec le role proprietaire :
#   1. prisma/sql/rls.sql          - role gopaas_sign_app (sans mot de passe) + policies FORCE RLS
#   2. prisma/sql/auth-lookups.sql - fonctions SECURITY DEFINER "avant authentification"
#   3. mot de passe de dev du role gopaas_sign_app : gopaas_sign_app_dev
# Prerequis : pnpm exec prisma migrate deploy.
# Connexion : DATABASE_URL_OWNER si defini, sinon DATABASE_URL (.env) - doit etre le proprietaire.
# (Fichier volontairement en ASCII : Windows PowerShell 5.1 lit les .ps1 sans BOM en ANSI.)
$ErrorActionPreference = "Stop"
$root = Split-Path $PSScriptRoot -Parent
Set-Location $root

$target = @("--schema=prisma/schema.prisma")
if ($env:DATABASE_URL_OWNER) {
  $target = @("--url", $env:DATABASE_URL_OWNER)
}

function Invoke-DbExecute([string[]]$extra) {
  pnpm exec prisma db execute @target @extra
  if ($LASTEXITCODE -ne 0) { throw "prisma db execute failed ($($extra -join ' '))" }
}

Invoke-DbExecute @("--file", "prisma/sql/rls.sql")
Invoke-DbExecute @("--file", "prisma/sql/auth-lookups.sql")
"ALTER ROLE gopaas_sign_app PASSWORD 'gopaas_sign_app_dev';" | pnpm exec prisma db execute @target --stdin
if ($LASTEXITCODE -ne 0) { throw "ALTER ROLE gopaas_sign_app failed" }

Write-Host "RLS + auth-lookups applied. Runtime (API, worker):"
Write-Host "  DATABASE_URL=postgresql://gopaas_sign_app:gopaas_sign_app_dev@localhost:5432/gopaas_sign?schema=public"
Write-Host "Migrations, rls.sql, auth-lookups.sql and bootstrap:org stay on the owner role."
