#!/usr/bin/env bash
# GoPaaS Sign — déploiement d'une version sur le serveur.
#
#   deploy.sh <prod|preprod> <tag>
#
# 0. vérifie que /opt/gopaas-sign/<env>.env déclare bien COMPOSE_PROJECT_NAME,
#    GATEWAY_PORT et ENV_FILE de l'environnement visé (prod : gopaas-sign,
#    8480, /opt/gopaas-sign/prod.env ; preprod : gopaas-sign-preprod, 8481,
#    /opt/gopaas-sign/preprod.env), sinon refuse sans rien lancer ;
# 1. écrit IMAGE_TAG=<tag> dans /opt/gopaas-sign/<env>.env (droits 600) ;
# 2. docker compose pull ;
# 3. migrations AVANT toute bascule : postgres/redis démarrés, puis le service
#    « migrate » de la nouvelle image est exécuté seul (compose run). S'il
#    échoue, le tag précédent est remis et api/worker/gateway ne sont pas
#    touchés : l'ancienne version continue de servir.
#    (Un simple « docker compose up -d » ne suffit pas : Compose recrée les
#    conteneurs api/worker/gateway avant d'attendre la fin de migrate, et les
#    laisse arrêtés si migrate échoue.)
# 4. docker compose up -d (migrate repasse, idempotent, puis api, worker, gateway) ;
# 5. attend GET http://127.0.0.1:${GATEWAY_PORT}/api/v1/health = 200 (90 s) ;
#    sinon remet le tag précédent, relance la pile et sort en erreur.
# Après un succès, le tag remplacé est gardé dans /opt/gopaas-sign/<env>.previous-tag
# (retour arrière manuel : deploy.sh <env> "$(cat /opt/gopaas-sign/<env>.previous-tag)").
#
# Le retour arrière ne revient PAS sur le schéma de base : une migration déjà
# appliquée le reste. Les migrations doivent rester compatibles avec la
# version précédente (ajouts d'abord, suppressions dans une version ultérieure).
#
# Variables facultatives : GOPAAS_SIGN_DIR (défaut /opt/gopaas-sign),
# GOPAAS_SIGN_COMPOSE_FILE (défaut ../docker-compose.yml à côté de ce script),
# HEALTH_TIMEOUT (secondes, défaut 90), DEPLOY_PULL=0 (images déjà présentes
# localement, ex. « docker load » ; pas de docker compose pull).
set -euo pipefail

LOG_TAG=deploy
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# Projet Compose, port, fichiers, verrou et contrôle du fichier d'environnement
# (communs avec backup.sh et restore.sh).
# shellcheck source=lib.sh
. "$SCRIPT_DIR/lib.sh"

usage() {
  echo "Usage : $0 <prod|preprod> <tag>" >&2
  exit 2
}

[[ $# -eq 2 ]] || usage
NEW_TAG="$2"
# Pas de déploiement de la pile local-check (images construites, pas tirées).
[[ "$1" == prod || "$1" == preprod ]] || usage
gs_resolve_env "$1"
# Le tag est écrit dans le fichier d'environnement : caractères de tag Docker uniquement.
[[ "$NEW_TAG" =~ ^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$ ]] || die "tag invalide : $NEW_TAG"

PREV_PATH="$BASE_DIR/$ENV_NAME.previous-tag"
HEALTH_TIMEOUT="${HEALTH_TIMEOUT:-90}"

# Un seul déploiement (ou restauration) à la fois par environnement.
gs_lock -n

# Vérifié avant toute commande docker ; exporte aussi ENV_FILE,
# COMPOSE_PROJECT_NAME et GATEWAY_PORT pour l'interpolation Compose.
gs_check_env_file
CURRENT_TAG="$(env_value IMAGE_TAG)"

# Remplace IMAGE_TAG de façon atomique, fichier toujours en 600.
set_tag() {
  local tmp
  tmp="$(mktemp "$ENV_PATH.XXXXXX")"
  chmod 600 "$tmp"
  { grep -v '^IMAGE_TAG=' "$ENV_PATH" || true; printf 'IMAGE_TAG=%s\n' "$1"; } >"$tmp"
  mv -f "$tmp" "$ENV_PATH"
}

# Échec avant toute bascule : on remet seulement le tag (rien n'a été recréé).
abort_before_switch() {
  [[ -n "$CURRENT_TAG" ]] && set_tag "$CURRENT_TAG"
  die "$1 ; ${CURRENT_TAG:-aucune version} reste en service (IMAGE_TAG remis à ${CURRENT_TAG:-<vide>})"
}

rollback() {
  echo "[deploy] ÉCHEC : $1" >&2
  compose ps -a >&2 || true
  echo "[deploy] journaux : docker compose -p $PROJECT logs --tail 100 migrate api worker gateway" >&2
  if [[ -z "$CURRENT_TAG" || "$CURRENT_TAG" == "$NEW_TAG" ]]; then
    echo "[deploy] aucun tag précédent différent : pas de retour arrière automatique." >&2
    exit 1
  fi
  echo "[deploy] retour arrière vers $CURRENT_TAG" >&2
  set_tag "$CURRENT_TAG"
  if compose up -d --remove-orphans && wait_healthy; then
    echo "[deploy] retour arrière effectué : $CURRENT_TAG répond 200 sur /api/v1/health" >&2
  else
    echo "[deploy] ATTENTION : $CURRENT_TAG ne répond pas non plus, intervention requise" >&2
  fi
  exit 1
}

chmod 600 "$ENV_PATH"
echo "[deploy] $ENV_NAME ($PROJECT) : ${CURRENT_TAG:-<aucun>} -> $NEW_TAG"
set_tag "$NEW_TAG"

if [[ "${DEPLOY_PULL:-1}" != "0" ]]; then
  compose pull --quiet || abort_before_switch "docker compose pull a échoué (tag $NEW_TAG publié ? docker login ghcr.io ?)"
fi

echo "[deploy] migrations ($NEW_TAG)"
compose up -d --wait postgres redis || abort_before_switch "postgres/redis non disponibles"
compose run --rm -T migrate || abort_before_switch "migration en échec (sortie ci-dessus ; reprise : infra/prod/README.md)"

echo "[deploy] bascule vers $NEW_TAG"
compose up -d --remove-orphans || rollback "docker compose up (santé des conteneurs)"
wait_healthy || rollback "/api/v1/health ne répond pas 200 après ${HEALTH_TIMEOUT} s"

if [[ -n "$CURRENT_TAG" && "$CURRENT_TAG" != "$NEW_TAG" ]]; then
  printf '%s\n' "$CURRENT_TAG" >"$PREV_PATH"
fi
echo "[deploy] OK : $ENV_NAME en $NEW_TAG (précédent : ${CURRENT_TAG:-<aucun>})"
