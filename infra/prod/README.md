# GoPaaS Sign — pile de production (Docker Compose)

Pile complète derrière le reverse proxy existant du serveur :

```
Internet ──TLS──> proxy du serveur (nginx/Apache, 80/443, Let's Encrypt)
                     │  http://127.0.0.1:8480 (prod) / :8481 (préprod)
                     ▼
                  gateway (nginx : SPA + /api/ -> api:3000, limite 20 Mo en JSON)
                     │
          ┌──────────┴──────────┐
         api                  worker ──> SMTP, S3 (OVH)
          │                     │
     postgres 16 (pgdata)    redis 7 (AOF)
          ▲
       migrate (à chaque déploiement, avant api/worker)
```

| Fichier | Rôle |
|---|---|
| `docker-compose.yml` | pile de production/préproduction (images `${IMAGE_REGISTRY}/gopaas-sign-{api,worker,gateway}:${IMAGE_TAG}`) |
| `.env.example` | modèle du fichier d'environnement (`/opt/gopaas-sign/<env>.env`) |
| `docker-compose.local-check.yml` | surcharge pour valider la pile sur un poste (build local, s3mock, Mailpit) |
| `scripts/migrate.sh` | service `migrate` (embarqué dans l'image API) : `prisma migrate deploy` → `rls.sql` → `auth-lookups.sql` → mot de passe de `gopaas_sign_app` |
| `scripts/deploy.sh` | `deploy.sh <prod\|preprod> <tag>` avec retour arrière automatique |
| `scripts/backup.sh`, `scripts/restore.sh` | sauvegarde chiffrée (age) de PostgreSQL vers S3, restauration (voir « Sauvegardes et restauration ») |
| `scripts/lib.sh` | fonctions communes (projet/port par environnement, contrôle du fichier d'env, verrou, santé) — à copier avec les scripts |
| `scripts/test-restore.sh`, `scripts/localcheck/` | test de bout en bout sauvegarde → restauration sur la pile local-check (poste uniquement) |
| `backup.env.example` | modèle de `/opt/gopaas-sign/backup.env` (bucket, identifiants S3 et destinataire `age` des sauvegardes) |
| `systemd/gopaas-sign-backup.{service,timer}` | sauvegarde de la production tous les jours à 02:30 |
| `systemd/gopaas-sign-backup-failure@.service` | alerte d'échec de la sauvegarde (`OnFailure=`) : journal, email facultatif |
| `proxy/*.conf.example` | vhosts nginx / Apache pour le proxy existant |

## Principes

- Seul le gateway publie un port, et uniquement sur `127.0.0.1`. PostgreSQL et Redis ne publient rien.
- `NODE_ENV=production` : l'API et le worker refusent de démarrer si une variable obligatoire manque ou garde une valeur de développement (`dev-value:…`, `missing:…`, `not-https:…` dans les journaux).
- API et worker se connectent avec le rôle `gopaas_sign_app` (RLS). Le rôle propriétaire `gopaas_sign` ne sert qu'à `migrate`, à l'amorçage et aux sauvegardes ; son mot de passe est masqué dans les conteneurs api/worker.
- Le gateway et PostgreSQL ne reçoivent pas le fichier d'environnement (aucun secret applicatif).
- `migrate` passe à chaque `up`, mais l'ancienne version n'est protégée d'une migration en échec **que par `scripts/deploy.sh`**, qui exécute `migrate` seul avant toute bascule. Un simple `docker compose up -d` coupe le service dans ce cas (voir « Déployer, revenir en arrière ») : ne jamais l'utiliser pour une mise à jour.
- Journaux `json-file` (10 Mo × 5 par conteneur), limites mémoire : api 768M, worker 768M, postgres 1G, redis 256M, gateway 128M.
- Limites CPU (plafonds, en cœurs, pour protéger les services GoPaaS existants du serveur partagé) : api 1.0 (composition du PDF signé et scellement à la dernière signature), postgres 1.0, worker 0.5 (emails, webhooks), redis 0.5, gateway 0.5, migrate 0.5 (ponctuel). Soit au plus 3,5 cœurs par projet en régime établi, 7 pour production + préproduction : à confronter à `nproc` du serveur avant l'installation, et à réduire pour la préproduction si besoin (modifier `cpus:` dans le fichier Compose, puis redéployer).

## Installation initiale du serveur

Prérequis : Docker Engine + Compose v2, `curl`, `flock` (util-linux), un utilisateur de déploiement membre du groupe `docker`, le proxy existant **sur l'hôte** (s'il tourne dans un conteneur, il ne peut pas joindre `127.0.0.1:8480` de l'hôte). Pour les sauvegardes : `age` et l'AWS CLI v2 (voir « Sauvegardes et restauration »).

```sh
sudo mkdir -p /opt/gopaas-sign && sudo chown deploy: /opt/gopaas-sign
# Copier infra/prod/ du dépôt (tag déployé) :
#   /opt/gopaas-sign/docker-compose.yml
#   /opt/gopaas-sign/scripts/{lib,deploy,backup,restore}.sh   (chmod 755)
cp .env.example /opt/gopaas-sign/prod.env      # depuis le modèle, pas depuis l'autre fichier
cp .env.example /opt/gopaas-sign/preprod.env
chmod 600 /opt/gopaas-sign/*.env
docker login ghcr.io                            # jeton en lecture seule (read:packages)
```

Remplir **chaque** fichier avec ses propres valeurs (le modèle laisse `COMPOSE_PROJECT_NAME`, `GATEWAY_PORT` et `ENV_FILE` vides exprès). `deploy.sh` refuse, avant toute commande Docker, un fichier dont ces trois valeurs ne correspondent pas exactement à l'environnement visé : un `preprod.env` copié de `prod.env` ne peut pas viser la pile de production.

| | `prod.env` | `preprod.env` |
|---|---|---|
| `COMPOSE_PROJECT_NAME` | `gopaas-sign` | `gopaas-sign-preprod` |
| `GATEWAY_PORT` | `8480` | `8481` |
| `ENV_FILE` | `/opt/gopaas-sign/prod.env` | `/opt/gopaas-sign/preprod.env` |
| URLs publiques | `https://sign.gopaas.net` | sous-domaine de préproduction |
| Clé de scellement, mots de passe, bucket S3 | propres à la production | **différents** de la production |

- Mots de passe (`POSTGRES_PASSWORD`, `APP_DB_PASSWORD`) : `openssl rand -hex 32` (ils sont insérés dans des URL de connexion).
- Clé de scellement : `node scripts/generate-seal-key.mjs` (depuis le dépôt, sur un poste de confiance), coller les deux lignes `PLATFORM_ED25519_PRIVATE_KEY=…` et `PLATFORM_SEAL_KID=…`, conserver une copie de secours chiffrée hors serveur.
- Clé de chiffrement des données : `node scripts/generate-data-key.mjs`, coller `DATA_ENCRYPTION_KEY=…` (une par environnement, **obligatoire** pour l'API et le worker en production), copie de secours chiffrée hors serveur avec la clé de scellement. Elle chiffre les secrets de webhook et les secrets TOTP (MFA). Perdue : les secrets de webhook deviennent indéchiffrables (réémettre par `rotate-secret`) et la MFA des utilisateurs enrôlés doit être réinitialisée (`docs/RUNBOOK.md` §§16, 18).
- `POSTGRES_PASSWORD` n'est lu qu'à la création du volume `pgdata` : le changer ensuite demande un `ALTER ROLE gopaas_sign PASSWORD …` manuel.

Vhost : partir de `proxy/nginx-vhost.conf.example` ou `proxy/apache-vhost.conf.example` (HSTS, `X-Forwarded-For`, `X-Forwarded-Proto https`, journal sans chaîne de requête et jetons du portail masqués, 413 en JSON).

## Déployer, revenir en arrière

```sh
/opt/gopaas-sign/scripts/deploy.sh preprod v0.1.0-rc1
/opt/gopaas-sign/scripts/deploy.sh prod    v0.1.0-rc1
```

`deploy.sh` écrit `IMAGE_TAG`, fait `docker compose pull`, exécute **seul** le service `migrate` de la nouvelle image (`docker compose run --rm migrate`), puis seulement s'il réussit `up -d`, et attend `200` sur `http://127.0.0.1:${GATEWAY_PORT}/api/v1/health` pendant 90 s.

- Migration en échec : le tag précédent est remis, api/worker/gateway ne sont pas touchés, l'ancienne version continue de répondre.
- Échec après la bascule (conteneur `unhealthy`, santé ≠ 200) : le tag précédent est remis, la pile relancée, sortie en erreur.

Ne pas déployer par un simple `docker compose up -d` : Compose recrée api, worker et gateway **avant** d'attendre la fin de `migrate` et les laisse arrêtés si elle échoue (vérifié sur la pile local-check).

Le tag remplacé par un déploiement réussi est gardé dans `/opt/gopaas-sign/<env>.previous-tag` :

```sh
/opt/gopaas-sign/scripts/deploy.sh prod "$(cat /opt/gopaas-sign/prod.previous-tag)"
```

Le retour arrière ne défait pas les migrations déjà appliquées : une migration doit rester compatible avec la version précédente (ajouter d'abord, supprimer dans une version ultérieure). Une image plus ancienne accepte une base qui a des migrations en plus (vérifié).

### Après une migration en échec

Prisma enregistre l'échec dans `_prisma_migrations` : tout déploiement suivant (même de l'ancienne version) s'arrête sur `P3009` tant qu'il n'est pas résolu. La migration peut avoir été partiellement appliquée : vérifier d'abord l'état de la base (`docker compose … exec postgres psql -U gopaas_sign gopaas_sign`), puis, une fois la base remise dans l'état d'avant la migration :

```sh
docker compose -p gopaas-sign -f docker-compose.yml --env-file "$ENV_FILE" run --rm --no-deps migrate \
  sh -c 'DATABASE_URL="$DATABASE_URL_OWNER" node_modules/.bin/prisma migrate resolve --rolled-back <migration> --schema prisma/schema.prisma'
```

(fonctionne aussi avec une image qui ne contient pas la migration), puis redéployer une version corrigée.

Commandes manuelles (même forme que le script) :

```sh
cd /opt/gopaas-sign
export ENV_FILE=/opt/gopaas-sign/prod.env
docker compose -p gopaas-sign -f docker-compose.yml --env-file "$ENV_FILE" ps
docker compose -p gopaas-sign -f docker-compose.yml --env-file "$ENV_FILE" logs --tail 100 migrate api worker
```

## Amorçage de l'organisation pilote

Dans l'image API, avec le rôle propriétaire (service `migrate`, qui porte `DATABASE_URL_OWNER`) :

```sh
docker compose -p gopaas-sign -f docker-compose.yml --env-file "$ENV_FILE" \
  run --rm migrate node dist/cli/bootstrap-org.js --name "Client pilote" --admin-email admin@client.example
```

Le lien d'activation (valable 7 jours, `PUBLIC_BASE_URL/activate?token=…`) n'est affiché qu'une fois : le transmettre au propriétaire. Relancer la commande tant que le compte n'est pas activé émet un nouveau lien et invalide les précédents.

Ne pas l'exécuter dans le conteneur `api` (`docker compose exec api …`) : il y tourne sous `gopaas_sign_app`, soumis à la RLS, qui lui masque l'organisation existante — la première création passe, mais une relance ne retrouve plus le propriétaire et échoue (« l'email existe déjà »).

## Clés API de l'intégration GoPaaS

L'application cliente appelle l'API REST avec une clé `gsk_…`. Il n'existe pas d'écran pour les gérer : le script `dist/cli/api-key.js` les émet et les révoque, avec le rôle propriétaire (même forme que l'amorçage, et même interdiction de le lancer dans le conteneur `api`). `--org` désigne l'organisation par son nom exact (celui de l'amorçage) ou son identifiant.

```sh
API_KEY="docker compose -p gopaas-sign -f docker-compose.yml --env-file $ENV_FILE run --rm migrate node dist/cli/api-key.js"

# émission (--expires-days optionnel, entier >= 1 ; sans lui la clé n'expire pas)
$API_KEY create --org "Client pilote" --name "GoPaaS production" --expires-days 365

# inventaire (id, nom, préfixe, création, expiration, révocation ; jamais le hash)
$API_KEY list --org "Client pilote"

# révocation immédiate, idempotente
$API_KEY revoke --id <uuid>
```

La clé complète n'est affichée qu'une seule fois, à la création : la transmettre tout de suite par un canal sûr (seul son hash est conservé, elle n'est pas récupérable). Elle s'utilise en `Authorization: Bearer gsk_…` ou en en-tête `x-api-key`. Pour une rotation : créer la nouvelle clé, la déployer côté client, puis révoquer l'ancienne. Les erreurs vont sur stderr avec le code de sortie 1.

## Sauvegardes et restauration

`scripts/backup.sh` sauvegarde la base PostgreSQL (données + rôles, sans mots de passe), chiffrée par `age`, dans un bucket S3 dédié. **Les objets S3 de l'application (documents, PDF signés, paquets de preuve) ne sont PAS couverts** : leur protection (versioning, réplication ou verrouillage d'objets OVH Object Storage) reste **à décider par le porteur**.

(`scripts/backup-postgres.ps1` à la racine du dépôt ne sert qu'au poste de développement Windows, pas à la production.)

### Mise en place (une fois)

1. Sur l'hôte : `sudo apt install age` et l'**AWS CLI v2 officielle** (installateur `awscli-exe-linux-x86_64.zip` d'AWS). Éviter les paquets de distribution reconstruits avec l'urllib3 du système : celui d'Alpine échoue sur tout envoi vers un S3 compatible (« Connection was closed before we received a valid response », constaté sur le s3mock).
2. Sur un poste de confiance : `age-keygen -o gopaas-sign-backup.age`. La ligne `# public key: age1…` va dans `BACKUP_AGE_RECIPIENT` ; le fichier (clé privée) **ne va jamais sur le serveur** : deux copies hors ligne chez les gardiens **désignés par le porteur**. Sans elle, aucune sauvegarde n'est restaurable.
3. OVH Object Storage : un bucket **dédié** aux sauvegardes et un utilisateur S3 **dédié** limité à ce bucket (lecture, écriture, liste, suppression pour la purge). `backup.sh` refuse le bucket ou l'identifiant de l'application (`S3_BUCKET`, `S3_ACCESS_KEY_ID`).
4. `cp backup.env.example /opt/gopaas-sign/backup.env`, remplir, `chmod 600`. Fichier séparé de `prod.env` exprès : celui-ci est injecté dans api/worker.
5. Timer : copier `systemd/gopaas-sign-backup.{service,timer}` et `systemd/gopaas-sign-backup-failure@.service` dans `/etc/systemd/system/` (adapter `User=` si l'utilisateur de déploiement ne s'appelle pas `deploy` ; pour l'alerte par email, renseigner `ALERT_EMAIL=` dans la copie de `gopaas-sign-backup-failure@.service`, la commande `mail` du serveur devant être configurée), puis
   ```sh
   sudo systemctl daemon-reload && sudo systemctl enable --now gopaas-sign-backup.timer
   sudo systemctl start gopaas-sign-backup.service && journalctl -u gopaas-sign-backup.service -n 20
   sudo systemctl start gopaas-sign-backup-failure@gopaas-sign-backup.service   # essai de l'alerte
   journalctl -t gopaas-sign-backup -p err -n 5
   ```
   Le service sauvegarde `prod` tous les jours à 02:30 (`Persistent=true` : rattrapage au démarrage si le serveur était éteint). Un échec laisse l'unité en `failed` (`systemctl --failed`) et déclenche `gopaas-sign-backup-failure@` (`OnFailure=`) : ligne `err` dans le journal (étiquette `gopaas-sign-backup`) et email si configuré.

### Contenu et rétention

`s3://$BACKUP_BUCKET/<env>/daily/YYYY-MM-DD.tar.age` chaque jour (gardés 30 jours) et, à la première sauvegarde réussie du mois (normalement le 1ᵉʳ ; plus tard si celle du 1ᵉʳ a manqué), `<env>/monthly/YYYY-MM.tar.age` (gardés 12 mois). La purge se fait à chaque sauvegarde, d'après la date du nom d'objet ; les autres objets du bucket ne sont pas touchés. L'archive contient `db.dump` (`pg_dump -Fc`), `globals.sql` (`pg_dumpall --globals-only --no-role-passwords`) et `manifest.txt` (environnement, date, `IMAGE_TAG`, version de `pg_dump`, empreinte SHA-256 du dump). Le clair n'existe que dans un répertoire temporaire privé (`umask 077`, `PrivateTmp`), effacé à la sortie ; toute erreur donne un code non nul, et une erreur avant l'envoi ne dépose aucun objet.

```sh
/opt/gopaas-sign/scripts/backup.sh prod        # à la main (même chose que le timer)
```

`deploy.sh`, `backup.sh` et `restore.sh` partagent le verrou `/opt/gopaas-sign/.deploy-<env>.lock` : pas de restauration pendant un déploiement ni l'inverse ; la sauvegarde attend (30 min au plus) la fin d'une opération en cours.

### Restaurer

```sh
tmux new -s restore      # ou screen : la restauration survit à une coupure SSH
# Identité age copiée le temps de l'opération (puis effacée : shred -u)
/opt/gopaas-sign/scripts/restore.sh prod prod/daily/2026-12-07.tar.age ~/gopaas-sign-backup.age --confirm=prod
```

Chaque exécution écrit un journal `/opt/gopaas-sign/restore-<env>-<horodatage UTC>.log` (droits 600, chemin affiché au début) : étapes, sorties du retour arrière, commandes à exécuter si celui-ci échoue. Après une session perdue, c'est là qu'on voit ce qui s'est passé (`ls -t /opt/gopaas-sign/restore-*.log | head -1`).

La base de l'environnement est remplacée. Sans `--confirm=<env>` (ou la saisie du nom de l'environnement dans un terminal), le script refuse ; il refuse aussi une sauvegarde d'un autre environnement (`preprod/…` vers `prod`). Il télécharge, déchiffre et contrôle l'archive (manifeste, empreinte, `pg_restore --list`) avant toute modification, applique les rôles, arrête `api`/`worker`, **renomme** la base actuelle en `gopaas_sign_pre_restore_<horodatage UTC>`, crée une base `gopaas_sign` vide, `pg_restore`, relance `migrate` (migrations manquantes, RLS, fonctions `auth_*`, mot de passe de `gopaas_sign_app` depuis `<env>.env`), redémarre et attend `200` sur `/api/v1/health`. Il fonctionne aussi sur un serveur neuf (fichiers d'environnement et `backup.env` en place, aucun conteneur ni volume).

- **Échec, Ctrl-C, `kill` ou session SSH perdue (SIGHUP) pendant `pg_restore` ou `migrate`** : la base incomplète est supprimée, l'ancienne reprend le nom `gopaas_sign`, api/worker redémarrent dessus (« restauration NON effectuée ») ; si ce retour automatique échoue, les commandes exactes sont affichées. Vérifié par `test-restore.sh` (dump tronqué).
- **Échec au redémarrage seulement** : les données restaurées restent en place ; le message donne les journaux à consulter et les commandes pour revenir à l'ancienne base.
- **Après un succès**, l'ancienne base reste sur le disque (sa taille est affichée), ce qui permet de revenir en arrière si la mauvaise sauvegarde a été choisie. Une fois la restauration validée, la supprimer avec la commande affichée :
  ```sh
  docker compose -p gopaas-sign -f docker-compose.yml --env-file "$ENV_FILE" exec -T postgres \
    psql -U gopaas_sign -d postgres -c 'DROP DATABASE "gopaas_sign_pre_restore_20261207143000"'
  ```
  Chaque restauration en ajoute une : prévoir l'espace disque (taille de la base) et ne pas les laisser s'accumuler.

Non restaurés : les files Redis (emails et webhooks en attente au moment de la sauvegarde) et les objets S3. Les lignes créées après la sauvegarde sont perdues ; leurs documents restent orphelins dans le bucket applicatif. `<env>.env` doit porter la clé de scellement de l'environnement d'origine (vérification des preuves) et sa `DATA_ENCRYPTION_KEY` (secrets de webhook et secrets TOTP de la MFA).

Test de bout en bout sur la pile local-check (poste, Docker requis, `age`/`aws` non requis) : `bash infra/prod/scripts/test-restore.sh` → `RESTORE OK`. Il crée des données par l'API (organisation, clé API, demandes, signature, preuve), sauvegarde vers le s3mock, vérifie la rétention et les échecs, détruit les volumes, restaure sur une pile vierge, vérifie le retour à la base d'origine quand `pg_restore` échoue, restaure sur un « serveur neuf », et compare les comptes. Il détruit la pile local-check à la fin.

## Contrôle local de la pile (poste de développement)

Créer `infra/prod/.env.local-check` (non versionné) :

```sh
COMPOSE_PROJECT_NAME=gopaas-sign-localcheck
GATEWAY_PORT=8480
ENV_FILE=.env.local-check
IMAGE_REGISTRY=localcheck
IMAGE_TAG=local
POSTGRES_PASSWORD=<openssl rand -hex 32>
APP_DB_PASSWORD=<openssl rand -hex 32>
S3_ENDPOINT=http://s3:9090
S3_REGION=eu-west-1
S3_BUCKET=gopaas-sign
S3_ACCESS_KEY_ID=localcheck-access
S3_SECRET_ACCESS_KEY=localcheck-secret
S3_FORCE_PATH_STYLE=true
# node scripts/generate-seal-key.mjs
PLATFORM_ED25519_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\n…\n-----END PRIVATE KEY-----"
PLATFORM_SEAL_KID=seal-…
# node scripts/generate-data-key.mjs
DATA_ENCRYPTION_KEY=…
CORS_ORIGIN=https://sign.localhost
PUBLIC_BASE_URL=https://sign.localhost
PUBLIC_PORTAL_BASE_URL=https://sign.localhost/sign
TRUST_PROXY_HOPS=1
SIGNUP_ENABLED=false
SMTP_HOST=mailpit
SMTP_PORT=1025
SMTP_SECURE=false
SMTP_USER=localcheck
SMTP_PASSWORD=localcheck
SMTP_FROM=noreply@sign.localhost
```

`TRUST_PROXY_HOPS=1` : pas de proxy devant le gateway sur le poste. Les URLs `https://sign.localhost` sont factices (exigées par la validation de production).

```sh
docker compose -f infra/prod/docker-compose.yml -f infra/prod/docker-compose.local-check.yml \
  --env-file infra/prod/.env.local-check up -d --build
curl -s 127.0.0.1:8480/api/v1/health        # {"status":"ok","db":"ok","redis":"ok"}
BASE_URL=http://127.0.0.1:8480 pnpm --filter @gopaas-sign/e2e test:e2e smoke.spec.ts a11y-smoke.spec.ts
docker compose -f infra/prod/docker-compose.yml -f infra/prod/docker-compose.local-check.yml \
  --env-file infra/prod/.env.local-check down -v
```
