#!/usr/bin/env bash
# GoPaaS Sign — migrations et sécurité de la base, avant le démarrage d'api/worker.
#
# Exécuté par le service Compose « migrate » (image API, /app) à chaque
# déploiement, avec le rôle propriétaire gopaas_sign. Ordre imposé :
#   1. prisma migrate deploy
#   2. prisma/sql/rls.sql          (rôle gopaas_sign_app, policies FORCE RLS)
#   3. prisma/sql/auth-lookups.sql (fonctions SECURITY DEFINER ; refuse de
#                                   s'installer si le propriétaire n'est ni
#                                   superutilisateur ni BYPASSRLS)
#   4. ALTER ROLE gopaas_sign_app PASSWORD (depuis APP_DB_PASSWORD)
# Tout est idempotent : relançable sans effet de bord.
#
# Variables :
#   DATABASE_URL_OWNER  URL du rôle propriétaire (postgresql://gopaas_sign:…@postgres:5432/gopaas_sign)
#   APP_DB_PASSWORD     mot de passe du rôle d'exécution gopaas_sign_app
#
# Aucun secret n'est affiché ni passé en argument de processus (visible par
# « ps » sur l'hôte) : connexion psql par variables PG*, mot de passe applicatif
# lu par psql depuis l'environnement (\getenv) et lié en littéral (:'pw').
set -euo pipefail

: "${DATABASE_URL_OWNER:?DATABASE_URL_OWNER requis (rôle propriétaire)}"
: "${APP_DB_PASSWORD:?APP_DB_PASSWORD requis (rôle gopaas_sign_app)}"

cd "${APP_DIR:-/app}"

# Décompose l'URL propriétaire en variables libpq (psql ne comprend pas
# « ?schema=public » de Prisma, et l'URL contient le mot de passe).
IFS=$'\t' read -r PGHOST PGPORT PGUSER PGDATABASE < <(
  node -e '
    const u = new URL(process.env.DATABASE_URL_OWNER);
    const db = decodeURIComponent(u.pathname.replace(/^\//, ""));
    console.log([u.hostname, u.port || "5432", decodeURIComponent(u.username), db].join("\t"));
  '
)
PGPASSWORD="$(node -e 'process.stdout.write(decodeURIComponent(new URL(process.env.DATABASE_URL_OWNER).password))')"
export PGHOST PGPORT PGUSER PGDATABASE PGPASSWORD
# Masque les NOTICE attendues des scripts idempotents (DROP … IF EXISTS).
export PGOPTIONS="-c client_min_messages=warning"

psql_owner() {
  psql -X -q -v ON_ERROR_STOP=1 "$@"
}

echo "[migrate] 1/4 prisma migrate deploy"
DATABASE_URL="$DATABASE_URL_OWNER" node_modules/.bin/prisma migrate deploy --schema prisma/schema.prisma

# Transaction unique (-1) : pas de fenêtre où une politique est supprimée
# sans être recréée, et rien d'appliqué à moitié en cas d'erreur.
echo "[migrate] 2/4 prisma/sql/rls.sql"
psql_owner -1 -f prisma/sql/rls.sql

echo "[migrate] 3/4 prisma/sql/auth-lookups.sql"
psql_owner -1 -f prisma/sql/auth-lookups.sql

echo "[migrate] 4/4 mot de passe du rôle gopaas_sign_app"
psql_owner <<'SQL'
\getenv pw APP_DB_PASSWORD
ALTER ROLE gopaas_sign_app PASSWORD :'pw';
SQL

echo "[migrate] terminé"
