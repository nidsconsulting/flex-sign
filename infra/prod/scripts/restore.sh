#!/usr/bin/env bash
# GoPaaS Sign — restauration de la base depuis une sauvegarde chiffrée (backup.sh).
#
#   restore.sh <prod|preprod> <objet S3> <fichier identité age> [--confirm=<env>]
#
# <objet S3> : s3://<bucket>/<env>/daily/2026-12-07.tar.age, ou la clé seule
#   (<env>/daily/2026-12-07.tar.age, dans BACKUP_BUCKET). Une sauvegarde d'un
#   autre environnement est refusée (clés de scellement et buckets différents).
# <fichier identité age> : clé privée age correspondant à BACKUP_AGE_RECIPIENT
#   (gardée hors serveur ; à copier le temps de la restauration, puis effacer).
#
# Remplace la base gopaas_sign de l'environnement. Confirmation obligatoire :
# --confirm=<env> (même nom que le premier argument) ou, dans un terminal,
# saisie du nom de l'environnement. Sans confirmation, refus sans rien modifier.
# La base remplacée n'est PAS supprimée : elle est renommée
# gopaas_sign_pre_restore_<horodatage UTC> et sert au retour arrière.
#
# 0. vérifie <env>.env comme deploy.sh et lit backup.env ; prend le verrou de
#    déploiement (ni déploiement ni sauvegarde pendant la restauration) ;
# 1. télécharge, déchiffre (age -d -i), extrait et contrôle l'archive
#    (manifest, sha256, pg_restore --list) : rien n'est modifié avant la
#    confirmation ;
# 2. applique les globals (rôles, sans mots de passe ; « already exists »
#    toléré, toute autre erreur arrête tout) ;
# 3. arrête api et worker, coupe les connexions restantes, renomme la base
#    actuelle en gopaas_sign_pre_restore_<ts>, crée une base gopaas_sign vide ;
# 4. pg_restore --exit-on-error --single-transaction ;
# 5. service migrate (migrate.sh : migrations manquantes, rls.sql,
#    auth-lookups.sql, mot de passe de gopaas_sign_app depuis <env>.env) ;
# 6. docker compose up -d, attente de /api/v1/health = 200 ; affiche la
#    commande pour supprimer l'ancienne base une fois la restauration validée.
# Échec, Ctrl-C ou session perdue entre 3 et 5 : la base incomplète est supprimée, l'ancienne
# reprend son nom et api/worker redémarrent dessus (sinon, les commandes
# exactes sont affichées). Échec en 6 seulement : les données restaurées
# restent en place, l'ancienne base est gardée, le message le dit.
# Fonctionne aussi sur un serveur neuf (aucun conteneur ni volume).
# Non restaurés : Redis (files BullMQ en cours) et objets S3 (documents,
# preuves) — voir README.
#
# Lancer dans tmux ou screen : une session SSH perdue (SIGHUP) déclenche le
# même retour arrière qu'un échec, et tout est tracé dans le journal
# <GOPAAS_SIGN_DIR>/restore-<env>-<horodatage UTC>.log (chemin affiché au début).
#
# Variables facultatives : BACKUP_ENV_FILE, AGE_BIN, AWS_BIN, TMPDIR (place
# pour l'archive en clair), HEALTH_TIMEOUT, RESTORE_LOG_DIR (défaut : répertoire
# des fichiers d'environnement), GOPAAS_SIGN_DIR, GOPAAS_SIGN_COMPOSE_FILE.
set -euo pipefail
umask 077

LOG_TAG=restore
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
. "$SCRIPT_DIR/lib.sh"

usage() {
  echo "Usage : $0 <prod|preprod> <objet S3> <fichier identité age> [--confirm=<env>]" >&2
  exit 2
}

CONFIRM=""
ARGS=()
for arg in "$@"; do
  case "$arg" in
    --confirm=*) CONFIRM="${arg#--confirm=}" ;;
    -*) usage ;;
    *) ARGS+=("$arg") ;;
  esac
done
[[ ${#ARGS[@]} -eq 3 ]] || usage
gs_resolve_env "${ARGS[0]}" || usage
OBJECT="${ARGS[1]}"
IDENTITY="${ARGS[2]}"
[[ -z "$CONFIRM" || "$CONFIRM" == "$ENV_NAME" ]] ||
  die "--confirm=$CONFIRM ne correspond pas à l'environnement « $ENV_NAME » ; aucune action effectuée"
[[ -f "$IDENTITY" && -r "$IDENTITY" ]] || die "fichier d'identité age illisible : $IDENTITY"

gs_check_env_file
gs_load_backup_env

if [[ "$OBJECT" == s3://* ]]; then
  BUCKET="${OBJECT#s3://}"
  BUCKET="${BUCKET%%/*}"
  KEY="${OBJECT#s3://"$BUCKET"/}"
else
  BUCKET="$BACKUP_BUCKET"
  KEY="$OBJECT"
fi
[[ "$KEY" == "$ENV_NAME/"*.tar.age ]] ||
  die "objet $KEY : sauvegarde d'un autre environnement ou nom inattendu (attendu $ENV_NAME/…/….tar.age) ; aucune action effectuée"

gs_lock -n

# Journal de la restauration (droits 600) : garde la trace des étapes et du
# retour arrière même si la session de l'opérateur est perdue (SSH coupé).
RESTORE_LOG="${RESTORE_LOG_DIR:-$BASE_DIR}/restore-$ENV_NAME-$(date -u +%Y%m%dT%H%M%SZ).log"
: >>"$RESTORE_LOG" || die "journal impossible à créer : $RESTORE_LOG"
journal() {
  printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >>"$RESTORE_LOG" 2>/dev/null || true
}
# Étapes normales : journal + sortie standard (une sortie fermée arrête le
# script, qui passe alors par on_exit).
log() {
  journal "$*"
  echo "[restore] $*"
}
die() {
  journal "ERREUR : $*"
  echo "[restore] ERREUR : $*" >&2
  exit 1
}
# Messages du retour arrière : journal d'abord, puis la sortie d'erreur si
# elle existe encore (jamais bloquant).
say() {
  journal "$*"
  printf '[restore] %s\n' "$*" >&2 || true
}
log "journal : $RESTORE_LOG"

psql_admin() {
  compose exec -T postgres psql -X -q -v ON_ERROR_STOP=1 -U gopaas_sign -d postgres "$@"
}
COMPOSE_CMD="docker compose -p $PROJECT ${COMPOSE_ARGS[*]} --env-file $ENV_PATH"

# Étape atteinte, pour le traitement d'un échec :
#   checks    rien de modifié
#   stopped   api/worker arrêtés, base inchangée
#   swapped   base d'origine renommée en $OLD_DB, nouvelle base en cours
#   restored  données restaurées et migrées, redémarrage en cours
#   finished  terminé
STAGE=checks
OLD_DB=""
TMP="$(mktemp -d)"

# Retour à la base d'origine après un échec à l'étape « swapped ». Sorties des
# commandes dans le journal : la session peut avoir disparu.
rollback() {
  say "ÉCHEC pendant la restauration : la base incomplète est supprimée et la base d'origine remise en service."
  if [[ -z "$OLD_DB" ]]; then
    say "ATTENTION : il n'existait pas de base gopaas_sign avant la restauration ; base laissée en l'état, $ENV_NAME arrêté."
    return
  fi
  if ! psql_admin -c 'DROP DATABASE IF EXISTS gopaas_sign WITH (FORCE)' \
    -c "ALTER DATABASE \"$OLD_DB\" RENAME TO gopaas_sign" >>"$RESTORE_LOG" 2>&1; then
    say "ATTENTION : retour automatique impossible. À exécuter :"
    say "  $COMPOSE_CMD exec -T postgres psql -U gopaas_sign -d postgres -c 'DROP DATABASE IF EXISTS gopaas_sign WITH (FORCE)' -c 'ALTER DATABASE \"$OLD_DB\" RENAME TO gopaas_sign'"
    say "  $COMPOSE_CMD up -d"
    return
  fi
  say "base d'origine remise sous le nom gopaas_sign ; redémarrage d'api et worker"
  if compose up -d >>"$RESTORE_LOG" 2>&1 && wait_healthy; then
    say "$ENV_NAME de nouveau en service sur sa base d'origine (/api/v1/health = 200) ; restauration NON effectuée"
  else
    say "ATTENTION : base d'origine en place mais /api/v1/health ≠ 200. À vérifier :"
    say "  $COMPOSE_CMD up -d && $COMPOSE_CMD logs --tail 100 api worker"
  fi
}

on_exit() {
  local rc=$?
  # Le retour arrière va jusqu'au bout : plus de set -e, signaux ignorés
  # (session SSH perdue, second Ctrl-C), sortie d'erreur peut-être fermée.
  set +e
  trap '' HUP INT TERM PIPE
  trap - EXIT
  rm -rf "$TMP"
  # Sortie normale : seulement en fin de script (finished). Une sortie en
  # code 0 à une étape intermédiaire est traitée comme une interruption.
  if [[ "$STAGE" == finished || ("$STAGE" == checks && $rc -eq 0) ]]; then
    return 0
  fi
  journal "arrêt (code $rc) à l'étape $STAGE"
  case "$STAGE" in
    checks) say "aucune modification effectuée (journal : $RESTORE_LOG)" ;;
    stopped)
      say "échec avant tout changement de la base : redémarrage d'api et worker"
      compose up -d >>"$RESTORE_LOG" 2>&1 || say "ATTENTION : à relancer : $COMPOSE_CMD up -d"
      ;;
    swapped) rollback ;;
    restored)
      say "ATTENTION : données restaurées et migrées dans gopaas_sign, mais /api/v1/health ≠ 200."
      say "Diagnostic : $COMPOSE_CMD logs --tail 100 api worker"
      if [[ -n "$OLD_DB" ]]; then
        say "Base d'avant la restauration conservée : $OLD_DB. Pour y revenir :"
        say "  $COMPOSE_CMD stop api worker"
        say "  $COMPOSE_CMD exec -T postgres psql -U gopaas_sign -d postgres -c 'DROP DATABASE gopaas_sign WITH (FORCE)' -c 'ALTER DATABASE \"$OLD_DB\" RENAME TO gopaas_sign'"
        say "  $COMPOSE_CMD up -d"
      fi
      ;;
  esac
  say "journal : $RESTORE_LOG"
}
trap on_exit EXIT
# Session SSH perdue (HUP), Ctrl-C, arrêt, sortie fermée : tous passent par
# on_exit (retour arrière selon l'étape). Bash traite le signal à la fin de
# la commande en cours (pg_restore interrompu avec la session, en pratique).
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 141' PIPE
gs_s3_init "$TMP"

# ── 1. Téléchargement et contrôle (aucune modification) ──────────────────────
log "téléchargement de s3://$BUCKET/$KEY"
s3 s3 cp --only-show-errors "s3://$BUCKET/$KEY" "$TMP/backup.tar.age"
"$AGE_BIN" -d -i "$IDENTITY" -o "$TMP/backup.tar" "$TMP/backup.tar.age" ||
  die "déchiffrement impossible (mauvaise identité age ?)"
rm -f "$TMP/backup.tar.age"
# Seuls les membres attendus sont extraits (pas de chemin arbitraire).
tar -C "$TMP" -xf "$TMP/backup.tar" db.dump globals.sql manifest.txt ||
  die "archive incomplète (db.dump, globals.sql, manifest.txt attendus)"
rm -f "$TMP/backup.tar"

echo "[restore] sauvegarde :"
sed 's/^/    /' "$TMP/manifest.txt"
[[ "$(file_value "$TMP/manifest.txt" environnement)" == "$ENV_NAME" ]] ||
  die "le manifeste n'indique pas l'environnement « $ENV_NAME » ; aucune action effectuée"
[[ "$(sha256sum "$TMP/db.dump" | cut -d' ' -f1)" == "$(file_value "$TMP/manifest.txt" sha256_db_dump)" ]] ||
  die "empreinte de db.dump différente du manifeste ; aucune action effectuée"

# PostgreSQL démarré (serveur neuf : volume vide initialisé par l'image).
compose up -d --wait postgres redis
compose exec -T postgres pg_restore --list <"$TMP/db.dump" >/dev/null ||
  die "dump illisible par pg_restore ; aucune action effectuée"

# ── Confirmation ─────────────────────────────────────────────────────────────
if [[ -z "$CONFIRM" && -t 0 ]]; then
  printf '[restore] La base de « %s » (projet %s) va être REMPLACÉE par cette sauvegarde.\n' "$ENV_NAME" "$PROJECT" >&2
  printf '[restore] Tapez « %s » pour confirmer : ' "$ENV_NAME" >&2
  read -r CONFIRM || true
fi
[[ "$CONFIRM" == "$ENV_NAME" ]] ||
  die "restauration non confirmée (--confirm=$ENV_NAME ou saisie dans un terminal) ; aucune action effectuée"

# ── 2. Rôles ─────────────────────────────────────────────────────────────────
# Sur une pile déjà initialisée, gopaas_sign (et gopaas_sign_app si migrate est
# passé) existent : seules ces erreurs-là sont tolérées.
log "rôles (globals)"
GLOBALS_ERR="$(compose exec -T postgres psql -X -q -U gopaas_sign -d postgres \
  <"$TMP/globals.sql" 2>&1 >/dev/null)" || die "application des globals impossible : $GLOBALS_ERR"
UNEXPECTED="$(grep -E 'ERROR|FATAL' <<<"$GLOBALS_ERR" | grep -v -E 'role "[^"]+" already exists' || true)"
[[ -z "$UNEXPECTED" ]] || die "globals : $UNEXPECTED ; base non modifiée"

# ── 3. Base actuelle mise de côté, nouvelle base vide ────────────────────────
log "arrêt d'api et worker"
STAGE=stopped
compose stop api worker
if [[ "$(psql_admin -At -c "SELECT 1 FROM pg_database WHERE datname = 'gopaas_sign'" | tr -d '\r')" == 1 ]]; then
  OLD_DB="gopaas_sign_pre_restore_$(date -u +%Y%m%d%H%M%S)"
  log "base actuelle conservée sous le nom $OLD_DB"
  # RENAME n'a pas d'option FORCE : connexions restantes coupées d'abord
  # (attente de 5 s chacune).
  psql_admin -At -c "SELECT count(pg_terminate_backend(pid, 5000)) FROM pg_stat_activity
                     WHERE datname = 'gopaas_sign' AND pid <> pg_backend_pid()" >/dev/null
  psql_admin -c "ALTER DATABASE gopaas_sign RENAME TO \"$OLD_DB\""
fi
STAGE=swapped
psql_admin -c 'CREATE DATABASE gopaas_sign OWNER gopaas_sign'

# ── 4. Données ───────────────────────────────────────────────────────────────
log "pg_restore"
compose exec -T postgres pg_restore -U gopaas_sign -d gopaas_sign \
  --exit-on-error --single-transaction <"$TMP/db.dump"
rm -f "$TMP/db.dump"

# ── 5. Migrations, RLS, fonctions, mot de passe de gopaas_sign_app ───────────
log "migrate.sh"
compose run --rm -T migrate
STAGE=restored

# ── 6. Redémarrage ───────────────────────────────────────────────────────────
log "redémarrage"
compose up -d
wait_healthy || die "/api/v1/health ne répond pas 200 après ${HEALTH_TIMEOUT:-90} s"
STAGE=finished
log "OK : $ENV_NAME restauré depuis s3://$BUCKET/$KEY, /api/v1/health = 200"
if [[ -n "$OLD_DB" ]]; then
  OLD_SIZE="$(psql_admin -At -c "SELECT pg_size_pretty(pg_database_size('$OLD_DB'))" | tr -d '\r')"
  log "base d'avant la restauration conservée : $OLD_DB ($OLD_SIZE, occupe de la place disque)."
  log "Une fois la restauration validée, la supprimer :"
  echo "  $COMPOSE_CMD exec -T postgres psql -U gopaas_sign -d postgres -c 'DROP DATABASE \"$OLD_DB\"'"
fi
