# shellcheck shell=bash
# GoPaaS Sign — fonctions communes à deploy.sh, backup.sh et restore.sh.
#
# À « sourcer » après avoir défini LOG_TAG (préfixe des messages) :
#   LOG_TAG=deploy; . "$SCRIPT_DIR/lib.sh"; gs_resolve_env prod
#
# Environnements :
#   prod        projet gopaas-sign,            gateway 8480, /opt/gopaas-sign/prod.env
#   preprod     projet gopaas-sign-preprod,    gateway 8481, /opt/gopaas-sign/preprod.env
#   localcheck  projet gopaas-sign-localcheck, gateway 8480, infra/prod/.env.local-check
#               (poste de développement uniquement : surcharge local-check,
#               utilisée par test-restore.sh ; jamais par deploy.sh)
#
# Variables facultatives (prod/preprod) : GOPAAS_SIGN_DIR (défaut
# /opt/gopaas-sign), GOPAAS_SIGN_COMPOSE_FILE (défaut ../docker-compose.yml à
# côté de ce fichier), HEALTH_TIMEOUT (secondes, défaut 90).

GS_LIB_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

die() {
  echo "[${LOG_TAG:-gopaas-sign}] ERREUR : $*" >&2
  exit 1
}
log() {
  echo "[${LOG_TAG:-gopaas-sign}] $*"
}

# gs_resolve_env <prod|preprod|localcheck>
# Définit ENV_NAME, PROJECT, GATEWAY_PORT, BASE_DIR, ENV_PATH,
# EXPECTED_ENV_FILE et COMPOSE_ARGS (options -f de docker compose).
# Le projet Compose et le port sont imposés par l'environnement : un fichier
# d'environnement copié d'un autre environnement ne doit jamais faire viser
# la mauvaise pile (ex. preprod.env resté en gopaas-sign/8480 -> production).
gs_resolve_env() {
  ENV_NAME="$1"
  case "$ENV_NAME" in
    prod | preprod)
      if [[ "$ENV_NAME" == prod ]]; then
        PROJECT=gopaas-sign
        GATEWAY_PORT=8480
      else
        PROJECT=gopaas-sign-preprod
        GATEWAY_PORT=8481
      fi
      BASE_DIR="${GOPAAS_SIGN_DIR:-/opt/gopaas-sign}"
      ENV_PATH="$BASE_DIR/$ENV_NAME.env"
      EXPECTED_ENV_FILE="$ENV_PATH"
      COMPOSE_ARGS=(-f "${GOPAAS_SIGN_COMPOSE_FILE:-$GS_LIB_DIR/../docker-compose.yml}")
      ;;
    localcheck)
      PROJECT=gopaas-sign-localcheck
      GATEWAY_PORT=8480
      BASE_DIR="$(cd "$GS_LIB_DIR/.." && pwd)"
      ENV_PATH="$BASE_DIR/.env.local-check"
      # Relatif au répertoire du fichier Compose (voir README, contrôle local).
      EXPECTED_ENV_FILE=.env.local-check
      COMPOSE_ARGS=(-f "$BASE_DIR/docker-compose.yml" -f "$BASE_DIR/docker-compose.local-check.yml")
      ;;
    *) return 1 ;;
  esac
  local i
  for ((i = 1; i < ${#COMPOSE_ARGS[@]}; i += 2)); do
    [[ -f "${COMPOSE_ARGS[i]}" ]] || die "fichier Compose introuvable : ${COMPOSE_ARGS[i]}"
  done
  [[ -f "$ENV_PATH" ]] || die "fichier d'environnement introuvable : $ENV_PATH"
}

# file_value <fichier> <NOM> : lecture d'une variable simple d'un fichier
# d'environnement, sans le « sourcer » (il contient des secrets et une clé PEM).
file_value() {
  { grep -E "^$2=" "$1" || true; } | tail -n 1 | cut -d= -f2- | tr -d "\"'\r"
}
env_value() {
  file_value "$ENV_PATH" "$1"
}

# Le fichier doit déclarer exactement les valeurs de l'environnement visé
# (elles servent aussi aux commandes docker compose manuelles). À vérifier
# avant toute commande docker.
gs_check_env_file() {
  local name expected actual
  for name in COMPOSE_PROJECT_NAME GATEWAY_PORT ENV_FILE; do
    case "$name" in
      COMPOSE_PROJECT_NAME) expected="$PROJECT" ;;
      GATEWAY_PORT) expected="$GATEWAY_PORT" ;;
      ENV_FILE) expected="$EXPECTED_ENV_FILE" ;;
    esac
    actual="$(env_value "$name")"
    [[ "$actual" == "$expected" ]] ||
      die "$ENV_PATH : $name=${actual:-<vide>}, attendu $name=$expected pour « $ENV_NAME » (fichier copié d'un autre environnement ?) ; aucune action effectuée"
  done
  # Valeurs imposées aussi dans l'environnement du processus (prioritaires sur
  # le fichier pour l'interpolation Compose).
  export ENV_FILE="$EXPECTED_ENV_FILE" COMPOSE_PROJECT_NAME="$PROJECT" GATEWAY_PORT
}

compose() {
  docker compose -p "$PROJECT" "${COMPOSE_ARGS[@]}" --env-file "$ENV_PATH" "$@"
}

# gs_lock <option flock> : un seul déploiement / une seule restauration (et la
# phase d'export d'une sauvegarde) à la fois par environnement. Même fichier de
# verrou pour les trois scripts. -n : échoue tout de suite ; -w <s> : attend.
gs_lock() {
  if command -v flock >/dev/null 2>&1; then
    exec 9>"$BASE_DIR/.deploy-$ENV_NAME.lock"
    flock "$@" 9 || die "un déploiement, une restauration ou une sauvegarde $ENV_NAME est déjà en cours (verrou $BASE_DIR/.deploy-$ENV_NAME.lock)"
  else
    echo "[${LOG_TAG:-gopaas-sign}] attention : flock absent, pas de verrou $ENV_NAME" >&2 || true
  fi
}
gs_unlock() {
  if command -v flock >/dev/null 2>&1; then
    exec 9>&-
  fi
}

# Attend GET http://127.0.0.1:$GATEWAY_PORT/api/v1/health = 200.
wait_healthy() {
  local deadline=$((SECONDS + ${HEALTH_TIMEOUT:-90})) code
  while ((SECONDS < deadline)); do
    code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 \
      "http://127.0.0.1:$GATEWAY_PORT/api/v1/health" || true)"
    [[ "$code" == "200" ]] && return 0
    sleep 3
  done
  return 1
}

# ── Sauvegardes (backup.sh, restore.sh) ───────────────────────────────────────
# Les paramètres de sauvegarde sont dans un fichier SÉPARÉ du fichier
# d'environnement de la pile (celui-ci est injecté dans api/worker : les
# identifiants de sauvegarde ne doivent pas y être). Modèle : backup.env.example.

# gs_load_backup_env : lit BACKUP_ENV_FILE (défaut $BASE_DIR/backup.env) et
# définit les variables BACKUP_* (non exportées). AGE_BIN et AWS_BIN (défaut
# « age » et « aws ») permettent de substituer les binaires (test local).
gs_load_backup_env() {
  BACKUP_ENV_PATH="${BACKUP_ENV_FILE:-$BASE_DIR/backup.env}"
  [[ -f "$BACKUP_ENV_PATH" ]] || die "fichier de sauvegarde introuvable : $BACKUP_ENV_PATH (modèle : backup.env.example)"
  chmod 600 "$BACKUP_ENV_PATH"
  local name
  for name in BACKUP_BUCKET BACKUP_S3_ENDPOINT BACKUP_S3_REGION BACKUP_S3_ACCESS_KEY_ID BACKUP_S3_SECRET_ACCESS_KEY BACKUP_AGE_RECIPIENT; do
    printf -v "$name" '%s' "$(file_value "$BACKUP_ENV_PATH" "$name")"
  done
  for name in BACKUP_BUCKET BACKUP_S3_ENDPOINT BACKUP_S3_REGION BACKUP_S3_ACCESS_KEY_ID BACKUP_S3_SECRET_ACCESS_KEY; do
    [[ -n "${!name}" ]] || die "$BACKUP_ENV_PATH : $name vide"
  done
  # Identifiants et bucket distincts de l'applicatif : une API compromise ne
  # doit pas pouvoir effacer les sauvegardes.
  [[ "$BACKUP_S3_ACCESS_KEY_ID" != "$(env_value S3_ACCESS_KEY_ID)" ]] ||
    die "BACKUP_S3_ACCESS_KEY_ID identique à S3_ACCESS_KEY_ID de $ENV_PATH : utiliser des identifiants dédiés aux sauvegardes"
  [[ "$BACKUP_BUCKET" != "$(env_value S3_BUCKET)" ]] ||
    die "BACKUP_BUCKET identique à S3_BUCKET de $ENV_PATH : utiliser un bucket dédié aux sauvegardes"
  AGE_BIN="${AGE_BIN:-age}"
  AWS_BIN="${AWS_BIN:-aws}"
  command -v "$AWS_BIN" >/dev/null 2>&1 || die "« $AWS_BIN » introuvable (AWS CLI requis sur l'hôte)"
  command -v "$AGE_BIN" >/dev/null 2>&1 || die "« $AGE_BIN » introuvable (age requis sur l'hôte)"
}

# gs_s3_init <répertoire temporaire> : configuration AWS CLI isolée (aucun
# profil ni fichier ~/.aws de l'hôte), adressage « path » pour OVH/S3 compatibles.
gs_s3_init() {
  GS_AWS_CONFIG="$1/aws-config"
  printf '[default]\nregion = %s\ns3 =\n    addressing_style = path\n' "$BACKUP_S3_REGION" >"$GS_AWS_CONFIG"
}

# s3 <arguments aws…> : identifiants passés par l'environnement du seul
# processus aws (jamais en argument : « ps » les montrerait, « env VAR=… » aussi).
# Les sommes de contrôle « when_required » évitent les en-têtes CRC récents
# de l'AWS CLI v2 que certains S3 compatibles refusent.
s3() {
  (
    unset AWS_PROFILE AWS_DEFAULT_PROFILE AWS_SESSION_TOKEN
    AWS_ACCESS_KEY_ID="$BACKUP_S3_ACCESS_KEY_ID" \
      AWS_SECRET_ACCESS_KEY="$BACKUP_S3_SECRET_ACCESS_KEY" \
      AWS_DEFAULT_REGION="$BACKUP_S3_REGION" \
      AWS_CONFIG_FILE="$GS_AWS_CONFIG" \
      AWS_SHARED_CREDENTIALS_FILE="$GS_AWS_CONFIG.none" \
      AWS_EC2_METADATA_DISABLED=true \
      AWS_REQUEST_CHECKSUM_CALCULATION=when_required \
      AWS_RESPONSE_CHECKSUM_VALIDATION=when_required \
      "$AWS_BIN" --endpoint-url "$BACKUP_S3_ENDPOINT" --no-cli-pager "$@"
  )
}
