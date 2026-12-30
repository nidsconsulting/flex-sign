#!/usr/bin/env bash
# GoPaaS Sign — sauvegarde chiffrée de la base PostgreSQL vers S3.
#
#   backup.sh <prod|preprod>
#
# Lancé chaque nuit par gopaas-sign-backup.timer (02:30). Étapes :
# 0. vérifie /opt/gopaas-sign/<env>.env comme deploy.sh (COMPOSE_PROJECT_NAME,
#    GATEWAY_PORT, ENV_FILE de l'environnement visé) et lit
#    /opt/gopaas-sign/backup.env (identifiants et bucket DÉDIÉS, voir
#    backup.env.example) ;
# 1. sous le verrou de déploiement (attente bornée) : dans le conteneur
#    postgres, pg_dump -Fc de gopaas_sign et pg_dumpall --globals-only
#    --no-role-passwords (rôles, sans mots de passe) ; dump contrôlé par
#    pg_restore --list ;
# 2. archive tar (db.dump, globals.sql, manifest.txt) chiffrée par
#    age -r "$BACKUP_AGE_RECIPIENT". Rien en clair hors d'un répertoire
#    temporaire privé (umask 077), supprimé à la sortie quoi qu'il arrive ;
# 3. aws s3 cp vers s3://$BACKUP_BUCKET/<env>/daily/YYYY-MM-DD.tar.age (taille
#    vérifiée) ; si l'archive du mois manque (1er du mois, ou première
#    sauvegarde réussie après un 1er manqué), aussi <env>/monthly/YYYY-MM.tar.age ;
# 4. purge, d'après la date du NOM d'objet : <env>/daily/ de plus de 30 jours,
#    <env>/monthly/ de plus de 12 mois. Les autres objets ne sont pas touchés.
# Code de sortie non nul à la moindre erreur ; une erreur avant l'étape 3 ne
# dépose aucun objet.
#
# Ne couvre PAS les objets S3 de l'application (documents, preuves) : voir README.
#
# Variables facultatives : BACKUP_ENV_FILE (défaut /opt/gopaas-sign/backup.env),
# BACKUP_DATE (YYYY-MM-DD, défaut : date du jour ; tests), BACKUP_LOCK_WAIT
# (secondes d'attente du verrou, défaut 1800), AGE_BIN / AWS_BIN (défaut
# « age » / « aws »), TMPDIR, GOPAAS_SIGN_DIR, GOPAAS_SIGN_COMPOSE_FILE.
# L'environnement « localcheck » (pile de contrôle du poste) sert à test-restore.sh.
set -euo pipefail
umask 077

LOG_TAG=backup
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
. "$SCRIPT_DIR/lib.sh"

usage() {
  echo "Usage : $0 <prod|preprod>" >&2
  exit 2
}
[[ $# -eq 1 ]] || usage
gs_resolve_env "$1" || usage

BACKUP_DATE="${BACKUP_DATE:-$(date +%F)}"
if ! [[ "$BACKUP_DATE" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] || ! date -d "$BACKUP_DATE" >/dev/null 2>&1; then
  die "BACKUP_DATE invalide : $BACKUP_DATE (attendu YYYY-MM-DD)"
fi
DAILY_CUTOFF="$(date -d "$BACKUP_DATE -30 days" +%F)"
MONTHLY_CUTOFF="$(date -d "${BACKUP_DATE:0:7}-01 -12 months" +%Y-%m)"

gs_check_env_file
gs_load_backup_env
[[ "$BACKUP_AGE_RECIPIENT" == age1* ]] ||
  die "$BACKUP_ENV_PATH : BACKUP_AGE_RECIPIENT doit être une clé publique age (age1…)"

DAILY_KEY="$ENV_NAME/daily/$BACKUP_DATE.tar.age"
MONTHLY_KEY="$ENV_NAME/monthly/${BACKUP_DATE:0:7}.tar.age"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
gs_s3_init "$TMP"

# ── 1. Export ────────────────────────────────────────────────────────────────
log "$ENV_NAME ($PROJECT) : export de la base"
gs_lock -w "${BACKUP_LOCK_WAIT:-1800}"
compose exec -T postgres pg_dump -U gopaas_sign -Fc gopaas_sign >"$TMP/db.dump"
compose exec -T postgres pg_dumpall -U gopaas_sign --globals-only --no-role-passwords >"$TMP/globals.sql"
PG_DUMP_VERSION="$(compose exec -T postgres pg_dump --version | tr -d '\r')"
gs_unlock
[[ -s "$TMP/db.dump" && -s "$TMP/globals.sql" ]] || die "export vide"
compose exec -T postgres pg_restore --list <"$TMP/db.dump" >/dev/null ||
  die "dump illisible par pg_restore"

{
  echo "environnement=$ENV_NAME"
  echo "projet=$PROJECT"
  echo "date=$BACKUP_DATE"
  echo "cree_le=$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo "image_tag=$(env_value IMAGE_TAG)"
  echo "pg_dump=$PG_DUMP_VERSION"
  echo "sha256_db_dump=$(sha256sum "$TMP/db.dump" | cut -d' ' -f1)"
} >"$TMP/manifest.txt"

# ── 2. Archive chiffrée ──────────────────────────────────────────────────────
tar -C "$TMP" -cf "$TMP/backup.tar" db.dump globals.sql manifest.txt
rm -f "$TMP/db.dump" "$TMP/globals.sql"
"$AGE_BIN" -e -r "$BACKUP_AGE_RECIPIENT" -o "$TMP/backup.tar.age" "$TMP/backup.tar"
rm -f "$TMP/backup.tar"
[[ -s "$TMP/backup.tar.age" ]] || die "archive chiffrée vide"
SIZE="$(wc -c <"$TMP/backup.tar.age" | tr -d ' ')"

# ── 3. Envoi ─────────────────────────────────────────────────────────────────
upload() {
  local key="$1" remote_size
  s3 s3 cp --only-show-errors "$TMP/backup.tar.age" "s3://$BACKUP_BUCKET/$key"
  remote_size="$(s3 s3api head-object --bucket "$BACKUP_BUCKET" --key "$key" \
    --query ContentLength --output text | tr -d '\r')"
  [[ "$remote_size" == "$SIZE" ]] ||
    die "s3://$BACKUP_BUCKET/$key : $remote_size octets en ligne, $SIZE attendus"
  log "déposé : s3://$BACKUP_BUCKET/$key ($SIZE octets)"
}
upload "$DAILY_KEY"
# Mensuelle : la première sauvegarde réussie du mois (pas seulement le 1ᵉʳ :
# un 1ᵉʳ manqué — serveur arrêté, échec — ne laisse pas le mois sans archive).
if ! s3 s3api head-object --bucket "$BACKUP_BUCKET" --key "$MONTHLY_KEY" >/dev/null 2>&1; then
  upload "$MONTHLY_KEY"
fi

# ── 4. Rétention ─────────────────────────────────────────────────────────────
list_keys() {
  s3 s3api list-objects-v2 --bucket "$BACKUP_BUCKET" --prefix "$1" \
    --query 'Contents[].Key' --output text |
    tr '\t' '\n' | tr -d '\r' | { grep -v -e '^None$' -e '^$' || true; }
}
# purge <sous-dossier> <motif du nom (groupe 1 = date)> <seuil> : supprime les
# objets <env>/<sous-dossier>/<nom> dont la date est strictement antérieure au seuil.
purge() {
  local dir="$ENV_NAME/$1/" pattern="$2" cutoff="$3" keys key name
  keys="$(list_keys "$dir")"
  while IFS= read -r key; do
    [[ -n "$key" ]] || continue
    name="${key#"$dir"}"
    [[ "$name" =~ $pattern ]] || continue
    [[ "${BASH_REMATCH[1]}" < "$cutoff" ]] || continue
    s3 s3 rm --only-show-errors "s3://$BACKUP_BUCKET/$key"
    log "purgé : s3://$BACKUP_BUCKET/$key"
  done <<<"$keys"
}
purge daily '^([0-9]{4}-[0-9]{2}-[0-9]{2})\.tar\.age$' "$DAILY_CUTOFF"
purge monthly '^([0-9]{4}-[0-9]{2})\.tar\.age$' "$MONTHLY_CUTOFF"

log "OK : $ENV_NAME sauvegardé dans s3://$BACKUP_BUCKET/$DAILY_KEY (rétention : daily >= $DAILY_CUTOFF, monthly >= $MONTHLY_CUTOFF)"
