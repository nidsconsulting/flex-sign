#!/usr/bin/env bash
# GoPaaS Sign — test de bout en bout : sauvegarde chiffrée -> restauration.
#
#   infra/prod/scripts/test-restore.sh
#
# Poste de développement uniquement (Linux ou Git Bash). DÉTRUIT puis recrée
# la pile local-check (projet Compose gopaas-sign-localcheck, et lui seul) et
# ses volumes. Prérequis : Docker Compose v2, curl, node, et
# infra/prod/.env.local-check (README.md, « Contrôle local de la pile »).
# age et aws ne sont pas requis sur le poste : ils tournent dans des
# conteneurs (image locale gopaas-sign-localcheck-age, amazon/aws-cli) via
# localcheck/{age,aws}-docker.sh, avec une paire de clés age générée pour le
# test et détruite à la fin.
#
# Déroulé :
#  1. pile local-check neuve ; données créées par l'API de production (pas de
#     simulation : l'inscription publique est fermée en production) :
#     organisation amorcée, clé API, 2 demandes envoyées dont 1 signée
#     (événements + paquet de preuve) ;
#  2. backup.sh vers le s3mock (BACKUP_DATE=2026-12-01 : copie mensuelle),
#     rétention vérifiée sur des objets datés factices, puis échecs en cours de
#     chaîne (destinataire age invalide, S3 injoignable, PostgreSQL arrêté) :
#     code de sortie non nul, aucun objet déposé, aucun fichier temporaire ;
#  3. volumes pgdata/redisdata détruits, pile VIERGE relancée (0 ligne),
#     refus sans confirmation, restore.sh ; comptes identiques,
#     /api/v1/health = 200, demandes lues par l'API (clé restaurée, rôle
#     gopaas_sign_app sous RLS) et en SQL direct avec gopaas_sign_app ; la
#     base remplacée est conservée (gopaas_sign_pre_restore_<ts>) ;
#  3b. restauration d'une copie au dump tronqué : pg_restore échoue après la
#     mise de côté de la base, retour automatique à la base d'origine
#     (mêmes comptes, santé 200, aucune base résiduelle) ;
#  4. même restauration sur un « serveur neuf » (aucun conteneur, aucun
#     volume : rôle gopaas_sign_app absent avant les globals).
# Affiche « RESTORE OK » en cas de succès, code non nul sinon.
#
# KEEP_STACK=1 : laisser la pile en place à la fin (débogage).
set -euo pipefail

LOG_TAG=test-restore
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
. "$SCRIPT_DIR/lib.sh"

gs_resolve_env localcheck
gs_check_env_file

NETWORK="${PROJECT}_default"
AGE_IMAGE=gopaas-sign-localcheck-age
AWS_IMAGE="${LOCALCHECK_AWS_IMAGE:-amazon/aws-cli:latest}"
BASE_URL="http://127.0.0.1:$GATEWAY_PORT/api/v1"
export HEALTH_TIMEOUT="${HEALTH_TIMEOUT:-240}"

WORK="$(mktemp -d)"
cleanup() {
  if [[ "${KEEP_STACK:-0}" != 1 ]]; then
    compose down -v --remove-orphans >/dev/null 2>&1 || true
  fi
  rm -rf "$WORK"
}
trap cleanup EXIT

fail() {
  echo "[test-restore] ÉCHEC : $*" >&2
  exit 1
}
step() {
  printf '\n== %s ==\n' "$*"
}
uuid() {
  node -e 'console.log(require("crypto").randomUUID())'
}
# json <chemin.pointé> : extrait une valeur du JSON lu sur l'entrée standard.
json() {
  node -e '
    let s = "";
    process.stdin.on("data", (d) => (s += d)).on("end", () => {
      const v = process.argv[1].split(".").reduce((o, k) => (o == null ? o : o[k]), JSON.parse(s));
      if (v === undefined || v === null) process.exit(1);
      console.log(typeof v === "object" ? JSON.stringify(v) : String(v));
    });
  ' "$1"
}
# Appels REST authentifiés par la clé API (Bearer gsk_…).
api() {
  local method="$1" path="$2"
  shift 2
  curl -sS --fail-with-body -X "$method" -H "Authorization: Bearer $API_KEY" \
    -H 'Accept: application/json' -H "Idempotency-Key: $(uuid)" "$@" "$BASE_URL$path"
}
# Appels du portail public (signataire, sans authentification).
pub() {
  local method="$1" path="$2"
  shift 2
  curl -sS --fail-with-body -X "$method" -H 'Accept: application/json' \
    -H 'Content-Type: application/json' -H "Idempotency-Key: $(uuid)" "$@" "$BASE_URL$path"
}
sql() {
  compose exec -T postgres psql -X -q -At -v ON_ERROR_STOP=1 -U gopaas_sign -d gopaas_sign -c "$1" | tr -d '\r'
}
# Bases mises de côté par restore.sh (gopaas_sign_pre_restore_<ts>).
pre_restore_dbs() {
  compose exec -T postgres psql -X -q -At -U gopaas_sign -d postgres \
    -c "SELECT datname FROM pg_database WHERE datname LIKE 'gopaas_sign_pre_restore_%' ORDER BY 1" | tr -d '\r'
}
# Copie de la sauvegarde <source> dont db.dump est tronqué de 2 Ko : le
# sommaire (lu par pg_restore --list) est intact, l'empreinte du manifeste est
# recalculée ; seul pg_restore échoue, APRÈS la mise de côté de la base.
make_truncated_backup() {
  local src="$1" dest="$2" dir="$WORK/tronque" size
  mkdir "$dir"
  s3 s3 cp --only-show-errors "s3://$BACKUP_BUCKET/$src" "$dir/in.tar.age"
  "$AGE_BIN" -d -i "$WORK/identity.txt" -o "$dir/in.tar" "$dir/in.tar.age"
  tar -C "$dir" -xf "$dir/in.tar" db.dump globals.sql manifest.txt
  size="$(wc -c <"$dir/db.dump" | tr -d ' ')"
  head -c $((size - 2048)) "$dir/db.dump" >"$dir/db.part"
  mv -f "$dir/db.part" "$dir/db.dump"
  sed -i "s/^sha256_db_dump=.*/sha256_db_dump=$(sha256sum "$dir/db.dump" | cut -d' ' -f1)/" "$dir/manifest.txt"
  tar -C "$dir" -cf "$dir/out.tar" db.dump globals.sql manifest.txt
  "$AGE_BIN" -e -r "$RECIPIENT" -o "$dir/out.tar.age" "$dir/out.tar"
  s3 s3 cp --only-show-errors "$dir/out.tar.age" "s3://$BACKUP_BUCKET/$dest"
  rm -rf "$dir"
}
counts() {
  sql "SELECT format('organization=%s signature_request=%s signature_event=%s evidence_package=%s',
         (SELECT count(*) FROM organization), (SELECT count(*) FROM signature_request),
         (SELECT count(*) FROM signature_event), (SELECT count(*) FROM evidence_package))"
}
# Clés présentes dans le bucket de sauvegarde, triées.
keys() {
  s3 s3api list-objects-v2 --bucket "$BACKUP_BUCKET" --query 'Contents[].Key' --output text |
    tr '\t' '\n' | tr -d '\r' | { grep -v -e '^None$' -e '^$' || true; } | sort
}
expect_keys() {
  local expected actual
  expected="$(printf '%s\n' "$@" | sort)"
  actual="$(keys)"
  [[ "$actual" == "$expected" ]] || fail "objets du bucket inattendus :
--- attendu
$expected
--- obtenu
$actual"
  echo "objets du bucket conformes :"
  printf '  %s\n' "${actual//$'\n'/$'\n'  }"
}
expect_tmp_empty() {
  [[ -z "$(ls -A "$TMPDIR")" ]] || fail "fichiers temporaires laissés : $(ls -A "$TMPDIR")"
}
# backup_must_fail <libellé> <date> [VAR=valeur…] : backup.sh doit échouer
# sans déposer daily/<date>.tar.age ni laisser de fichier temporaire.
backup_must_fail() {
  local label="$1" date="$2"
  shift 2
  if env "$@" BACKUP_DATE="$date" "$SCRIPT_DIR/backup.sh" localcheck; then
    fail "backup.sh a réussi malgré : $label"
  fi
  echo "-> backup.sh en échec comme attendu ($label)"
  ! grep -q "localcheck/daily/$date" <<<"$(keys)" || fail "objet partiel déposé malgré : $label"
  expect_tmp_empty
}
destroy_db_volumes() {
  # s3 (sauvegardes, documents) et mailpit restent en place.
  compose stop api worker gateway postgres redis
  compose rm -f api worker gateway postgres redis
  docker volume rm "${PROJECT}_pgdata" "${PROJECT}_redisdata"
}
# Vérifications après restauration : comptes, santé, lecture par l'API et
# par le rôle d'exécution.
verify_restored() {
  local after app_rows listing id
  after="$(counts)"
  echo "après  : $after"
  [[ "$after" == "$BEFORE" ]] || fail "comptes différents (avant : $BEFORE)"

  [[ "$(curl -s -o /dev/null -w '%{http_code}' "$BASE_URL/health")" == 200 ]] ||
    fail "/api/v1/health ne répond pas 200"
  echo "/api/v1/health : 200"

  listing="$(api GET /signature-requests)" || fail "lecture des demandes par l'API refusée"
  for id in "${REQUEST_IDS[@]}"; do
    grep -q "$id" <<<"$listing" || fail "demande $id absente de GET /signature-requests"
  done
  echo "API (clé restaurée, gopaas_sign_app) : ${#REQUEST_IDS[@]} demandes de l'organisation lues"

  # Connexion TCP avec le mot de passe réappliqué par migrate.sh ; sans
  # contexte d'organisation la RLS ne laisse rien voir.
  app_rows="$(
    PGPASSWORD="$(env_value APP_DB_PASSWORD)" compose exec -T -e PGPASSWORD postgres \
      psql -X -q -At -v ON_ERROR_STOP=1 -h 127.0.0.1 -U gopaas_sign_app -d gopaas_sign <<SQL | tr -d '\r'
SELECT count(*) FROM signature_request;
BEGIN;
SELECT set_config('app.current_organization_id', '$ORG_ID', true) IS NOT NULL;
SELECT count(*) FROM signature_request;
COMMIT;
SQL
  )"
  [[ "$app_rows" == $'0\nt\n'"${#REQUEST_IDS[@]}" ]] ||
    fail "lecture SQL par gopaas_sign_app inattendue : $(tr '\n' ' ' <<<"$app_rows")"
  echo "SQL gopaas_sign_app : 0 ligne sans organisation, ${#REQUEST_IDS[@]} dans l'organisation restaurée"
}

# ── Préparation ───────────────────────────────────────────────────────────────
step "0. outils (age, aws) et clés de test"
printf 'FROM alpine:3.22\nRUN apk add --no-cache age\n' |
  docker build -q -t "$AGE_IMAGE" - >/dev/null
docker pull -q "$AWS_IMAGE" >/dev/null
docker run --rm "$AGE_IMAGE" age-keygen >"$WORK/identity.txt" 2>/dev/null
RECIPIENT="$(sed -n 's/^# public key: //p' "$WORK/identity.txt" | tr -d '\r')"
[[ "$RECIPIENT" == age1* ]] || fail "clé age de test non générée"

mkdir "$WORK/tmp"
export TMPDIR="$WORK/tmp"
export LOCALCHECK_AGE_IMAGE="$AGE_IMAGE" LOCALCHECK_AWS_IMAGE="$AWS_IMAGE"
export LOCALCHECK_NETWORK="$NETWORK" LOCALCHECK_MOUNT="$WORK"
export AGE_BIN="$SCRIPT_DIR/localcheck/age-docker.sh" AWS_BIN="$SCRIPT_DIR/localcheck/aws-docker.sh"
export BACKUP_ENV_FILE="$WORK/backup.env"
backup_env() {
  printf '%s\n' \
    "BACKUP_BUCKET=gopaas-sign-backup" \
    "BACKUP_S3_ENDPOINT=${1:-http://s3:9090}" \
    "BACKUP_S3_REGION=eu-west-1" \
    "BACKUP_S3_ACCESS_KEY_ID=localcheck-backup-access" \
    "BACKUP_S3_SECRET_ACCESS_KEY=localcheck-backup-secret" \
    "BACKUP_AGE_RECIPIENT=${2:-$RECIPIENT}"
}
backup_env >"$BACKUP_ENV_FILE"
backup_env http://s3:9090 age1invalide >"$WORK/backup-bad-recipient.env"
backup_env http://s3-injoignable:9090 >"$WORK/backup-unreachable.env"
gs_load_backup_env
gs_s3_init "$WORK"

# ── 1. Données ────────────────────────────────────────────────────────────────
step "1. pile local-check neuve et données"
compose down -v --remove-orphans
compose up -d --build --quiet-pull
wait_healthy || fail "la pile ne répond pas sur $BASE_URL/health"

compose run --rm -T migrate node dist/cli/bootstrap-org.js \
  --name "Org restauration" --admin-email admin@restore.localhost >/dev/null
API_KEY="$(compose run --rm -T migrate node dist/cli/api-key.js create \
  --org "Org restauration" --name test-restore | grep -o 'gsk_[A-Za-z0-9_-]*' | head -n 1)"
[[ -n "$API_KEY" ]] || fail "clé API non émise"
# L'OTP par email est exigé pour signer, mais la pile local-check n'envoie pas
# d'email (RUNBOOK §19) : cette organisation de test signe sans OTP.
sql "UPDATE organization SET settings = settings || '{\"otp_required\": false}'::jsonb
      WHERE name = 'Org restauration'" >/dev/null

# PDF minimal d'une page (même contenu que tests/helpers/live-api.ts).
printf '%s\n' '%PDF-1.4' \
  '1 0 obj<< /Type /Catalog /Pages 2 0 R >>endobj' \
  '2 0 obj<< /Type /Pages /Kids [3 0 R] /Count 1 >>endobj' \
  '3 0 obj<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>endobj' \
  'xref' '0 4' '0000000000 65535 f ' '0000000009 00000 n ' '0000000058 00000 n ' \
  '0000000115 00000 n ' 'trailer<< /Size 4 /Root 1 0 R >>' 'startxref' '190' '%%EOF' >"$WORK/contrat.pdf"
EXPIRES="$(date -u -d '+7 days' +%Y-%m-%dT%H:%M:%SZ)"

REQUEST_IDS=()
TOKENS=()
for n in 1 2; do
  doc_id="$(cd "$WORK" && api POST /documents -F 'file=@contrat.pdf;type=application/pdf' | json id)"
  req_id="$(api POST /signature-requests -H 'Content-Type: application/json' -d "{
    \"document_id\": \"$doc_id\", \"ordering\": \"parallel\", \"expires_at\": \"$EXPIRES\",
    \"external_reference\": \"test-restore:$n\",
    \"recipients\": [{ \"name\": \"Signataire $n\", \"email\": \"signataire$n@restore.localhost\", \"order_index\": 1 }]
  }" | json id)"
  token="$(api POST "/signature-requests/$req_id/send" -H 'Content-Type: application/json' -d '{}' |
    json invitation_tokens.0.token)"
  REQUEST_IDS+=("$req_id")
  TOKENS+=("$token")
done
# La première demande est signée : événements, PDF final et paquet de preuve.
session_id="$(pub POST /public/sessions -d "{\"token\": \"${TOKENS[0]}\"}" | json session_id)"
pub POST "/public/sessions/$session_id/complete" \
  -d '{"consent_text": "Je consens.", "consent_version": "2026-11-01"}' >/dev/null
status="$(api GET "/signature-requests/${REQUEST_IDS[0]}" | json status)"
[[ "$status" == completed ]] || fail "demande signée au statut $status"
for _ in $(seq 1 45); do
  [[ "$(sql 'SELECT count(*) FROM evidence_package')" -ge 1 ]] && break
  sleep 2
done

ORG_ID="$(sql "SELECT id FROM organization WHERE name = 'Org restauration'")"
BEFORE="$(counts)"
echo "avant  : $BEFORE"
[[ "$BEFORE" =~ ^organization=1\ signature_request=2\ signature_event=[1-9][0-9]*\ evidence_package=[1-9] ]] ||
  fail "données de test incomplètes : $BEFORE"

# ── 2. Sauvegardes ────────────────────────────────────────────────────────────
step "2. backup.sh, rétention, copie mensuelle"
s3 s3 mb "s3://$BACKUP_BUCKET" >/dev/null
# Objets factices datés par rapport à BACKUP_DATE=2026-12-01 : quotidiens de
# 31 jours (purgé), 30 et 29 jours (gardés) ; mensuels de 13 mois (purgé) et
# 12 mois (gardé) ; un fichier hors convention et un objet d'un autre
# environnement (jamais touchés).
printf 'factice\n' >"$WORK/factice"
for key in localcheck/daily/2026-10-31.tar.age localcheck/daily/2026-11-01.tar.age \
  localcheck/daily/2026-11-02.tar.age localcheck/daily/notes.txt \
  localcheck/monthly/2025-11.tar.age localcheck/monthly/2025-12.tar.age \
  prod/daily/2026-01-01.tar.age; do
  s3 s3 cp --only-show-errors "$WORK/factice" "s3://$BACKUP_BUCKET/$key"
done

BACKUP_DATE=2026-12-01 "$SCRIPT_DIR/backup.sh" localcheck
expect_tmp_empty
expect_keys localcheck/daily/2026-11-01.tar.age localcheck/daily/2026-11-02.tar.age \
  localcheck/daily/2026-12-01.tar.age localcheck/daily/notes.txt \
  localcheck/monthly/2025-12.tar.age localcheck/monthly/2026-12.tar.age \
  prod/daily/2026-01-01.tar.age

# Objet chiffré (en-tête age), jamais l'archive en clair.
s3 s3 cp --only-show-errors "s3://$BACKUP_BUCKET/localcheck/daily/2026-12-01.tar.age" "$WORK/check.age"
[[ "$(head -c 21 "$WORK/check.age")" == age-encryption.org/v1 ]] || fail "objet déposé non chiffré par age"
echo "objet chiffré par age : $(wc -c <"$WORK/check.age") octets"
rm -f "$WORK/check.age"

# Hors 1er du mois : pas de copie mensuelle ; 2026-11-01 a maintenant 31 jours.
BACKUP_DATE=2026-12-02 "$SCRIPT_DIR/backup.sh" localcheck
expect_tmp_empty
expect_keys localcheck/daily/2026-11-02.tar.age localcheck/daily/2026-12-01.tar.age \
  localcheck/daily/2026-12-02.tar.age localcheck/daily/notes.txt \
  localcheck/monthly/2025-12.tar.age localcheck/monthly/2026-12.tar.age \
  prod/daily/2026-01-01.tar.age

step "2b. échecs en cours de chaîne"
backup_must_fail "destinataire age invalide" 2026-12-03 BACKUP_ENV_FILE="$WORK/backup-bad-recipient.env"
backup_must_fail "S3 injoignable" 2026-12-04 BACKUP_ENV_FILE="$WORK/backup-unreachable.env"
compose stop postgres
backup_must_fail "PostgreSQL arrêté" 2026-12-05

# ── 3. Restauration sur une pile vierge ──────────────────────────────────────
step "3. pile vierge puis restore.sh"
destroy_db_volumes
compose up -d
wait_healthy || fail "la pile vierge ne répond pas"
EMPTY="$(counts)"
echo "vierge : $EMPTY"
[[ "$EMPTY" == "organization=0 signature_request=0 signature_event=0 evidence_package=0" ]] ||
  fail "la pile n'est pas vierge"

OBJECT="s3://$BACKUP_BUCKET/localcheck/daily/2026-12-01.tar.age"
if "$SCRIPT_DIR/restore.sh" localcheck "$OBJECT" "$WORK/identity.txt" </dev/null; then
  fail "restore.sh a accepté de s'exécuter sans confirmation"
fi
if "$SCRIPT_DIR/restore.sh" localcheck prod/daily/2026-01-01.tar.age "$WORK/identity.txt" --confirm=localcheck; then
  fail "restore.sh a accepté une sauvegarde d'un autre environnement"
fi
[[ "$(counts)" == "$EMPTY" ]] || fail "un refus de restore.sh a modifié la base"
echo "-> refus sans confirmation et pour un autre environnement : base intacte"

"$SCRIPT_DIR/restore.sh" localcheck "$OBJECT" "$WORK/identity.txt" --confirm=localcheck
expect_tmp_empty
verify_restored
KEPT="$(pre_restore_dbs)"
[[ "$KEPT" =~ ^gopaas_sign_pre_restore_[0-9]{14}$ ]] || fail "base d'avant restauration non conservée : ${KEPT:-<aucune>}"
echo "base d'avant restauration conservée : $KEPT"

step "3b. échec de pg_restore après la mise de côté : retour à la base d'origine"
make_truncated_backup localcheck/daily/2026-12-01.tar.age localcheck/daily/2026-12-06.tar.age
if OUT="$("$SCRIPT_DIR/restore.sh" localcheck localcheck/daily/2026-12-06.tar.age "$WORK/identity.txt" \
  --confirm=localcheck 2>&1)"; then
  echo "$OUT"
  fail "restore.sh a réussi avec un dump tronqué"
fi
echo "$OUT" | grep -E '^\[restore\]|pg_restore:' || true
grep -q 'base actuelle conservée sous le nom gopaas_sign_pre_restore_' <<<"$OUT" ||
  fail "l'échec n'est pas survenu après la mise de côté de la base"
grep -q 'restauration NON effectuée' <<<"$OUT" || fail "pas de retour automatique à la base d'origine"
expect_tmp_empty
verify_restored
[[ "$(pre_restore_dbs)" == "$KEPT" ]] ||
  fail "bases mises de côté inattendues après le retour arrière : $(pre_restore_dbs | tr '\n' ' ')"
echo "-> données d'origine intactes dans gopaas_sign, aucune base résiduelle"

# ── 4. Serveur neuf ──────────────────────────────────────────────────────────
step "4. restore.sh sur un serveur neuf (aucun conteneur applicatif, aucun volume)"
destroy_db_volumes
"$SCRIPT_DIR/restore.sh" localcheck localcheck/daily/2026-12-01.tar.age "$WORK/identity.txt" --confirm=localcheck
expect_tmp_empty
verify_restored
[[ "$(pre_restore_dbs)" =~ ^gopaas_sign_pre_restore_[0-9]{14}$ ]] ||
  fail "base d'avant restauration non conservée (serveur neuf)"
echo "base d'avant restauration conservée : $(pre_restore_dbs)"

printf '\nRESTORE OK (%s)\n' "$BEFORE"
