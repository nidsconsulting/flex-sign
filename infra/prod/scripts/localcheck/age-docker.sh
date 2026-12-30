#!/usr/bin/env bash
# Test local uniquement (test-restore.sh) : age exécuté dans un conteneur,
# sans réseau. En production, backup.sh / restore.sh appellent le binaire
# « age » de l'hôte.
#
# LOCALCHECK_AGE_IMAGE  image contenant age (construite par test-restore.sh)
# LOCALCHECK_MOUNT      répertoire de travail du test, monté au même chemin
#                       (les chemins passés à age doivent s'y trouver)
set -euo pipefail
: "${LOCALCHECK_AGE_IMAGE:?}" "${LOCALCHECK_MOUNT:?}"

host_dir="$LOCALCHECK_MOUNT"
if command -v cygpath >/dev/null 2>&1; then
  host_dir="$(cygpath -w -l "$LOCALCHECK_MOUNT")"
fi

# MSYS_NO_PATHCONV : Git Bash ne doit pas réécrire les chemins POSIX des arguments.
MSYS_NO_PATHCONV=1 exec docker run --rm --network none \
  -v "$host_dir:$LOCALCHECK_MOUNT" \
  "$LOCALCHECK_AGE_IMAGE" age "$@"
