#!/usr/bin/env bash
# Test local uniquement (test-restore.sh) : AWS CLI v2 officielle exécutée dans
# un conteneur, sur le réseau de la pile local-check (joint le s3mock en
# http://s3:9090). En production, backup.sh / restore.sh appellent le binaire
# « aws » de l'hôte.
#
# LOCALCHECK_AWS_IMAGE  image AWS CLI (défaut amazon/aws-cli:latest). Pas le
#                       paquet aws-cli d'Alpine : avec l'urllib3 du système,
#                       ses envois « Expect: 100-continue » échouent.
# LOCALCHECK_NETWORK    réseau Docker de la pile local-check
# LOCALCHECK_MOUNT      répertoire de travail du test, monté au même chemin
#                       (les chemins passés à aws doivent s'y trouver)
# Les identifiants AWS_* sont transmis par l'environnement (-e NOM, sans valeur).
set -euo pipefail
: "${LOCALCHECK_NETWORK:?}" "${LOCALCHECK_MOUNT:?}"

host_dir="$LOCALCHECK_MOUNT"
if command -v cygpath >/dev/null 2>&1; then
  host_dir="$(cygpath -w -l "$LOCALCHECK_MOUNT")"
fi

# MSYS_NO_PATHCONV : Git Bash ne doit pas réécrire les chemins POSIX des arguments.
MSYS_NO_PATHCONV=1 exec docker run --rm --network "$LOCALCHECK_NETWORK" \
  -v "$host_dir:$LOCALCHECK_MOUNT" \
  -e AWS_ACCESS_KEY_ID -e AWS_SECRET_ACCESS_KEY -e AWS_DEFAULT_REGION \
  -e AWS_EC2_METADATA_DISABLED \
  -e AWS_REQUEST_CHECKSUM_CALCULATION -e AWS_RESPONSE_CHECKSUM_VALIDATION \
  -e "AWS_CONFIG_FILE=${AWS_CONFIG_FILE:-}" \
  -e "AWS_SHARED_CREDENTIALS_FILE=${AWS_SHARED_CREDENTIALS_FILE:-}" \
  "${LOCALCHECK_AWS_IMAGE:-amazon/aws-cli:latest}" "$@"
