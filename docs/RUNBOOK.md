# Runbook exploitation — GoPaaS Sign

> Procédures opérationnelles Phase 5 (GS-017), complétées pour la mise en production du pilote (serveur OVH partagé, Docker Compose).
> §§1–3 et 7 : pile de **développement** (`infra/docker`). §§4–6 : incident et rotations, tous environnements. §§8–19 : **production et préproduction** (`infra/prod`).
> Le détail des commandes de la pile de production est dans [`infra/prod/README.md`](../infra/prod/README.md) ; ce runbook donne l'ordre des opérations, les responsabilités et les points de contrôle. En cas d'écart, le README fait foi.
> Recette associée : [`docs/RECETTE-PILOTE.md`](RECETTE-PILOTE.md).

| § | Production / préproduction |
|---|---|
| 8 | Prérequis serveur |
| 9 | Installation initiale |
| 10 | Clé de scellement : génération et garde |
| 11 | DNS et envoi d'emails |
| 12 | Amorçage du pilote (organisation, clé API) |
| 13 | Déploiement et retour arrière |
| 14 | Sauvegarde et restauration |
| 15 | Ajout d'un hôte webhook interne |
| 16 | Rotation des secrets |
| 17 | Supervision |
| 18 | MFA : débloquer un propriétaire ou un administrateur |
| 19 | Points connus avant go-live |
| 20 | Demande bloquée en finalisation |

## 1. Sauvegarde PostgreSQL

> **Production / préproduction (pile `infra/prod`)** : `infra/prod/scripts/backup.sh` et `restore.sh` (archives chiffrées `age` sur S3, timer systemd), voir `infra/prod/README.md`, « Sauvegardes et restauration ». Les commandes ci-dessous concernent la pile de développement (`infra/docker`).

### Backup logique (quotidien recommandé)

```bash
# Depuis un hôte ayant accès au réseau Docker / VPC
docker compose -f infra/docker/docker-compose.yml exec -T postgres \
  pg_dump -U gopaas_sign -d gopaas_sign -Fc -f /tmp/gopaas_sign.dump

docker compose -f infra/docker/docker-compose.yml cp \
  postgres:/tmp/gopaas_sign.dump ./backups/gopaas_sign_$(date +%Y%m%d).dump
```

Hors Docker :

```bash
pg_dump "$DATABASE_URL" -Fc -f "gopaas_sign_$(date +%Y%m%d).dump"
```

### Points de contrôle

- Rétention backups : alignée politique org (min. 30 jours + hebdo 12 semaines).
- Chiffrer les dumps au repos (KMS / age / S3 SSE).
- Vérifier qu’aucune clé API en clair n’est loguée (seuls `key_hash` / hints).

## 2. Restauration PostgreSQL

```bash
# ATTENTION : écrase la base cible — fenêtre de maintenance
docker compose -f infra/docker/docker-compose.yml exec -T postgres \
  pg_restore -U gopaas_sign -d gopaas_sign --clean --if-exists /tmp/gopaas_sign.dump
```

Post-restore :

1. `prisma migrate deploy`
2. Smoke : login admin, lecture d’une demande, `GET /usage`
3. Vérifier RLS : `SET LOCAL app.current_organization_id` + requête cross-tenant → 0 lignes

## 3. Sauvegarde / restauration S3 (MinIO / OVH)

### Backup

- Activer **versioning** + **lifecycle** sur le bucket privé (`gopaas-sign`).
- Réplication cross-région ou snapshot quotidien des préfixes :
  - `org/*/documents/`
  - `org/*/evidence/`
  - `org/*/signed/`

Exemple MinIO :

```bash
mc mirror local/gopaas-sign s3backup/gopaas-sign-daily/
```

### Restore objet

```bash
mc cp s3backup/gopaas-sign-daily/org/<orgId>/evidence/<requestId>/manifest.json \
  local/gopaas-sign/org/<orgId>/evidence/<requestId>/manifest.json
```

Après restore S3, recalculer / comparer `sha256` avec les métadonnées Postgres (`document.sha256`, `evidence_package.manifest_sha256`).

## 4. Réponse à incident

| Sévérité | Exemples | Actions immédiates |
|---|---|---|
| P1 | Fuite clé API, accès cross-tenant suspect | Révoquer credentials, rotate secrets, geler org si besoin, conserver logs |
| P2 | File webhook DLQ saturée, finalisation en échec massif | Inspecter Redis/BullMQ, retry contrôlé, comms clients |
| P3 | Dégradation perf, emails retardés | Scale worker, vérifier SMTP / Mailpit staging |

Checklist P1 :

1. Isoler (révoquer sessions / API keys concernées).
2. Préserver preuves (logs, dumps DB, objets S3 versionnés).
3. Notifier DPO / sécurité selon contrat client.
4. Documenter timeline dans ticket incident.
5. Post-mortem sous 5 jours ouvrés.

## 5. Rotation des clés API

Il n'existe pas d'écran de gestion des clés : en production elles sont émises et révoquées par le script `dist/cli/api-key.js` (rôle propriétaire, service `migrate`), voir [`infra/prod/README.md`](../infra/prod/README.md), « Clés API de l'intégration GoPaaS ».

1. Créer une **nouvelle** clé (`gsk_…`) : `… run --rm migrate node dist/cli/api-key.js create --org "<organisation>" --name "<usage>" [--expires-days N]`.
2. La transmettre par un canal sûr et la déployer côté intégrateur (application GoPaaS / SDK PHP).
3. Vérifier que l'intégration fonctionne avec la nouvelle clé.
4. Révoquer l'ancienne : `… api-key.js list --org "<organisation>"` puis `… api-key.js revoke --id <uuid>` (immédiat, idempotent).
5. La clé n'est affichée qu'à la création ; seul son hash est stocké.

## 6. Rotation de la clé de scellement evidence (Ed25519)

Variables :

- `PLATFORM_ED25519_PRIVATE_KEY` (PEM PKCS8)
- `PLATFORM_ED25519_PUBLIC_KEY` (PEM SPKI ou hex) — publiée / `.well-known`
- `PLATFORM_SEAL_KID` — identifiant de clé (ex. `seal-2026-11`)

En production, seules `PLATFORM_ED25519_PRIVATE_KEY` et `PLATFORM_SEAL_KID` sont lues (la clé publique en est dérivée) ; l'instance publie la clé **courante** sur `GET /api/v1/evidence/public-key` (`kid`, `alg`, `public_key_pem`). Les anciennes clés publiques ne sont plus servies après une rotation : les archiver avant.

Procédure (production, voir aussi §10) :

1. Archiver la clé publique courante : `curl -s https://sign.gopaas.net/api/v1/evidence/public-key > seal-<kid>.pub.json`, à ranger avec les précédentes (trust store versionné, coffre).
2. Générer un nouveau couple sur un poste de confiance : `node scripts/generate-seal-key.mjs` (nouveau `kid`).
3. Mettre la copie de secours de la nouvelle clé privée chez ses gardiens (§10) **avant** de la mettre en service.
4. Remplacer les deux lignes dans `/opt/gopaas-sign/<env>.env`, puis redéployer le tag courant (§16) : API et worker redémarrent avec la nouvelle clé.
5. Vérifier que `GET /api/v1/evidence/public-key` renvoie le nouveau `kid`, puis qu'un nouveau paquet de preuve se vérifie avec `packages/evidence-verify` :

```bash
pnpm --filter @gopaas-sign/evidence-verify build
node packages/evidence-verify/dist/cli.js ./evidence-export \
  --public-key ./platform-ed25519-new.pub.pem
```

6. Les paquets déjà scellés se vérifient avec l'ancienne clé publique archivée à l'étape 1 (`evidence_package.seal_ref` porte `kid:signature`).

## 7. Services Docker locaux

```bash
docker compose -f infra/docker/docker-compose.yml up -d
# api :3000  web :5173  worker (background)  postgres :5432  redis :6379  minio :9000
```

Health : Postgres / Redis healthchecks ; API `GET /api/v1/openapi.json`.

---

# Production et préproduction (pile `infra/prod`)

Conventions des sections suivantes :

```sh
cd /opt/gopaas-sign
export ENV_FILE=/opt/gopaas-sign/prod.env          # ou preprod.env
DC="docker compose -p gopaas-sign -f docker-compose.yml --env-file $ENV_FILE"   # -p gopaas-sign-preprod en préproduction
```

| | Production | Préproduction |
|---|---|---|
| Projet Compose | `gopaas-sign` | `gopaas-sign-preprod` |
| Port du gateway (127.0.0.1 uniquement) | `8480` | `8481` |
| Fichier d'environnement | `/opt/gopaas-sign/prod.env` | `/opt/gopaas-sign/preprod.env` |
| URL publique | `https://sign.gopaas.net` | sous-domaine de préproduction (nom **à fixer par le porteur**) |

Toute mise à jour passe par `scripts/deploy.sh` (§13), jamais par un simple `docker compose up -d`. Les éléments marqués ⏳ attendent une décision ou une action du porteur ; ils sont repris dans [`RECETTE-PILOTE.md`](RECETTE-PILOTE.md).

## 8. Prérequis serveur

Serveur OVH partagé avec d'autres services GoPaaS : Sign ne prend ni le 80 ni le 443 et ne touche à la configuration existante que par l'ajout d'un vhost.

- **Docker Engine + Compose v2** (`docker compose version`), utilisateur de déploiement (ex. `deploy`) membre du groupe `docker`.
- `curl`, **`flock`** (paquet util-linux : verrou commun à `deploy.sh`, `backup.sh`, `restore.sh`), **`tmux`** (ou `screen`) pour les restaurations.
- Sauvegardes : **`age`** et l'**AWS CLI v2 officielle** (installateur `awscli-exe-linux-x86_64.zip` d'AWS). Ne pas utiliser l'aws-cli d'Alpine ni un paquet de distribution reconstruit avec l'urllib3 du système : les envois vers un S3 compatible échouent (« Connection was closed before we received a valid response »).
- **Accès SSH par clé uniquement** (`PasswordAuthentication no`), pas de connexion root directe.
- **Ports 8480/8481 non exposés** : Compose les publie sur `127.0.0.1` ; PostgreSQL et Redis ne publient rien. Contrôle : `ss -ltnp | grep -E ':848[01]'` ne doit montrer que `127.0.0.1`. Le pare-feu de l'hôte reste celui de l'exploitation actuelle.
- **Reverse proxy existant sur l'hôte** (nginx ou Apache), seul maillon devant le gateway : `TRUST_PROXY_HOPS=2` suppose exactement *un* proxy + le gateway. Un proxy qui tourne lui-même dans un conteneur ne joint pas `127.0.0.1:8480` de l'hôte ; un étage supplémentaire (CDN, répartiteur) impose de revoir `TRUST_PROXY_HOPS`, sinon l'IP vue par les limites de débit est fausse.
- **Fuseau horaire** : le timer de sauvegarde se déclenche à 02:30 *heure locale* (`timedatectl`). Sur un serveur en heure de Paris, le passage à l'heure d'été (02:00 → 03:00) saute 02:30 ce jour-là (`Persistent=true` ne rattrape qu'un arrêt du serveur). Recommandé : UTC. Le serveur étant partagé, plutôt que changer son fuseau, écrire `OnCalendar=*-*-* 02:30:00 UTC` dans la copie installée du timer (systemd ≥ 235).
- **Mémoire** : limites par environnement api 768M + worker 768M + postgres 1G + redis 256M + gateway 128M (+ migrate 512M le temps d'un déploiement), soit ~3 Go au plus par environnement, ~6 Go avec la préproduction.
- **Disque** : volumes `pgdata`/`redisdata` de chaque environnement, journaux Docker (10 Mo × 5 par conteneur), images, et une copie de la base par restauration (`gopaas_sign_pre_restore_<horodatage>`, §14).

## 9. Installation initiale

Détail et tableau des valeurs par environnement : [`infra/prod/README.md`, « Installation initiale du serveur »](../infra/prod/README.md#installation-initiale-du-serveur). Commencer par la **préproduction**.

1. `sudo mkdir -p /opt/gopaas-sign && sudo chown deploy: /opt/gopaas-sign`.
2. Copier depuis le dépôt, **au tag déployé** : `infra/prod/docker-compose.yml` → `/opt/gopaas-sign/docker-compose.yml` ; `infra/prod/scripts/{lib,deploy,backup,restore}.sh` → `/opt/gopaas-sign/scripts/` (`chmod 755`). **`lib.sh` est indispensable** : les trois autres scripts le chargent.
3. Fichiers d'environnement, chacun depuis le modèle (jamais l'un depuis l'autre) : `cp .env.example prod.env`, `cp .env.example preprod.env`, `cp backup.env.example backup.env`, puis `chmod 600 /opt/gopaas-sign/*.env`. Secrets distincts par environnement (mots de passe `openssl rand -hex 32`, buckets, clé de scellement §10). `deploy.sh` refuse un fichier dont `COMPOSE_PROJECT_NAME`, `GATEWAY_PORT` et `ENV_FILE` ne correspondent pas à l'environnement visé.
4. Registre : `docker login ghcr.io -u <compte>` avec un **jeton en lecture seule** (`read:packages`), dédié à ce serveur. Il est stocké dans `~deploy/.docker/config.json` (encodé, non chiffré) : pas de jeton avec droits d'écriture ou d'administration.
5. Vhost : partir de `infra/prod/proxy/nginx-vhost.conf.example` ou `apache-vhost.conf.example` (TLS Let's Encrypt, HSTS, `X-Forwarded-For` réécrit, `X-Forwarded-Proto https`, journal sans chaîne de requête et jetons du portail masqués, 413 en JSON), `proxy_pass` vers `127.0.0.1:8480` (prod) ou `:8481` (préprod). Tester la configuration (`nginx -t` / `apachectl configtest`) avant de recharger le proxy partagé.
6. DNS et email : §11. Clé de scellement : §10.
7. Premier déploiement : §13 (`deploy.sh preprod <tag>`), puis amorçage : §12.
8. Sauvegardes et timer : §14 (production uniquement sur le timer).
9. Supervision : §17.

## 10. Clé de scellement : génération et garde

La clé privée Ed25519 signe chaque dossier de preuve. C'est la donnée la plus critique de l'instance : volée, elle permet de fabriquer des preuves ; perdue, l'instance ne peut plus sceller avec le même `kid` (rotation obligatoire, §6).

1. Sur un **poste de confiance** (pas sur le serveur, pas dans un ticket ni une messagerie), depuis le dépôt : `node scripts/generate-seal-key.mjs`. Le script affiche `PLATFORM_ED25519_PRIVATE_KEY="…"`, `PLATFORM_SEAL_KID=seal-AAAAMMJJ` et l'empreinte SHA-256 de la clé publique.
2. **Une clé par environnement** : la préproduction n'utilise jamais la clé de production.
3. Coller les deux lignes dans `<env>.env` (droits 600). Jamais dans le dépôt ni dans une image.
4. **Copie de secours** chiffrée hors serveur avant la mise en service. Gardiens et emplacement : ⏳ **à désigner par le porteur** (recommandation du spec : coffre du gestionnaire de mots de passe de l'entreprise + une copie hors ligne, deux personnes habilitées). Consigner `kid`, empreinte, date et gardiens dans le registre des secrets.
5. Après le déploiement, vérifier que l'instance publie la bonne clé : `curl -s https://sign.gopaas.net/api/v1/evidence/public-key` (`kid` attendu, `alg: "Ed25519"`) et archiver cette clé publique (elle sert à vérifier les dossiers hors plateforme, y compris après une rotation).
6. Le fichier d'environnement d'une restauration doit porter la clé de l'environnement d'origine (§14).

## 11. DNS et envoi d'emails

À faire par la personne qui gère `gopaas.net` (⏳ porteur) :

| Enregistrement | Valeur | Contrôle |
|---|---|---|
| `sign.gopaas.net` | A/AAAA vers le serveur | `dig +short sign.gopaas.net` ; certificat Let's Encrypt émis sur le proxy |
| sous-domaine de préproduction | A/AAAA vers le même serveur | idem |
| SPF du domaine de `SMTP_FROM` | TXT `v=spf1 include:mx.ovh.com … ~all` (fusionner avec l'enregistrement existant : un seul SPF par domaine) | en-tête `Authentication-Results: spf=pass` |
| DKIM | clé activée dans l'espace client OVH (offre email du domaine), enregistrements publiés tels que fournis par OVH | `dkim=pass` |
| DMARC | TXT `_dmarc.<domaine>` : `v=DMARC1; p=none; rua=mailto:<adresse de rapports>` au démarrage, puis `p=quarantine` une fois les rapports propres | `dmarc=pass` |

SMTP OVH : `SMTP_HOST=ssl0.ovh.net`, `SMTP_PORT=465`, `SMTP_SECURE=true`, identifiants d'une boîte dédiée à l'envoi, `SMTP_FROM` sur le domaine authentifié. En production, un port non TLS impose STARTTLS (le worker refuse d'envoyer en clair).

Vérification (préproduction, puis production) : une invitation et un OTP envoyés vers une boîte Gmail et une boîte Outlook arrivent **hors spam**, en-têtes `spf=pass`, `dkim=pass`, `dmarc=pass`. Échecs d'envoi : `$DC logs --tail 100 worker | grep '\[email\]'`.

## 12. Amorçage du pilote

Inscription publique fermée (`SIGNUP_ENABLED=false`) : l'organisation et son premier administrateur sont créés par script, avec le **rôle propriétaire** (service `migrate`). Ne pas utiliser `pnpm bootstrap:org` (pas de pnpm dans les images) ni `docker compose exec api …` (rôle `gopaas_sign_app`, sous RLS : une relance échoue). Voir [`infra/prod/README.md`, « Amorçage de l'organisation pilote »](../infra/prod/README.md#amorçage-de-lorganisation-pilote).

```sh
$DC run --rm migrate node dist/cli/bootstrap-org.js --name "Client pilote" --admin-email admin@client.example
```

1. Le lien d'activation (7 jours, affiché une seule fois) est transmis au propriétaire par un canal sûr. Relancer la commande tant que le compte n'est pas activé émet un nouveau lien et invalide les précédents.
2. À la première connexion, le propriétaire choisit son mot de passe et **enrôle son MFA** (obligatoire en production pour `owner` et `admin`). Il invite ensuite ses collègues depuis la console.
3. Clé API de l'application GoPaaS (aucun écran : script, rôle propriétaire) :
   ```sh
   $DC run --rm migrate node dist/cli/api-key.js create --org "Client pilote" --name "GoPaaS production" --expires-days 365
   ```
   Affichée une seule fois : la transmettre immédiatement par un canal sûr. Inventaire et révocation : §5.
4. Webhook de l'application GoPaaS : §15.
5. Recette et test de charge : uniquement sur une **organisation de test** de la préproduction (ex. « Org recette », même commande), **jamais** avec l'organisation ni la clé du pilote.

## 13. Déploiement et retour arrière

Publication (poste développeur, dépôt GitHub privé) :

```sh
git tag v0.1.0-rc1 && git push origin v0.1.0-rc1
```

Le workflow `.github/workflows/release.yml` construit et pousse `ghcr.io/<propriétaire en minuscules>/gopaas-sign-{api,worker,gateway}:v0.1.0-rc1` et `:sha-<7>`. Vérifier que le workflow est vert et que les trois images existent avant de déployer. Le déploiement reste manuel.

Sur le serveur :

```sh
/opt/gopaas-sign/scripts/deploy.sh preprod v0.1.0-rc1     # recette (RECETTE-PILOTE.md)
/opt/gopaas-sign/scripts/deploy.sh prod    v0.1.0-rc1     # après go
```

`deploy.sh` exécute la migration **seule** avant toute bascule ; une migration en échec laisse l'ancienne version en service ; une bascule en échec (santé ≠ 200 en 90 s) remet le tag précédent.

Contrôles après déploiement : `curl -s https://sign.gopaas.net/api/v1/health` → `{"status":"ok","db":"ok","redis":"ok"}` ; la console répond sur `/` ; `GET /api/v1/evidence/public-key` donne le `kid` attendu ; `$DC ps` sans conteneur `unhealthy` ; `$DC logs --tail 100 api worker` sans erreur.

Retour arrière :

```sh
/opt/gopaas-sign/scripts/deploy.sh prod "$(cat /opt/gopaas-sign/prod.previous-tag)"
```

Il ne défait pas les migrations déjà appliquées (migrations compatibles avec la version précédente : ajouter d'abord, supprimer plus tard).

**Migration en échec** : Prisma l'enregistre (`P3009`) et **bloque tout déploiement suivant**, même de l'ancienne version, jusqu'à `prisma migrate resolve`. Contrôler d'abord l'état de la base, puis suivre [`infra/prod/README.md`, « Après une migration en échec »](../infra/prod/README.md#après-une-migration-en-échec).

Ne jamais faire `docker compose up -d` pour une mise à jour : Compose recrée api/worker/gateway avant la fin de `migrate` et les laisse arrêtés si elle échoue.

## 14. Sauvegarde et restauration

Mise en place, contenu, rétention et restauration détaillés : [`infra/prod/README.md`, « Sauvegardes et restauration »](../infra/prod/README.md#sauvegardes-et-restauration).

Mise en place (une fois) :

1. OVH Object Storage : un **bucket dédié aux sauvegardes** et un **utilisateur S3 distinct** de celui de l'application, limité à ce bucket (lecture, écriture, liste, suppression). `backup.sh` refuse le bucket ou l'identifiant de l'application.
2. Sur ce bucket, une **règle de cycle de vie qui abandonne les envois multipart incomplets** (ex. après 7 jours) : un envoi interrompu laisse sinon des parts facturées et invisibles.
3. Identité `age` : `age-keygen -o gopaas-sign-backup.age` sur un poste de confiance ; la clé publique (`age1…`) va dans `BACKUP_AGE_RECIPIENT` de `backup.env` ; la clé privée **ne va jamais sur le serveur**. Gardiens (deux copies hors ligne) : ⏳ **à désigner par le porteur**. Sans elle, aucune sauvegarde n'est restaurable.
4. Timer : copier `infra/prod/systemd/gopaas-sign-backup.{service,timer}` et `gopaas-sign-backup-failure@.service` dans `/etc/systemd/system/` (adapter `User=` ; `ALERT_EMAIL=` pour l'alerte par email ; fuseau horaire : §8), `systemctl daemon-reload && systemctl enable --now gopaas-sign-backup.timer`, puis une première exécution à la main (`systemctl start gopaas-sign-backup.service`). Le timer ne sauvegarde que la **production** ; la préproduction se sauvegarde à la main (`backup.sh preprod`).

**Non couvert par ces sauvegardes** : les objets du bucket applicatif (documents, PDF signés, dossiers de preuve). Décision du porteur : ⏳ **versioning OVH Object Storage activé sur le bucket des documents** (et éventuellement réplication ou verrouillage d'objets). Sans lui, un objet supprimé ou écrasé est perdu.

**Alerte d'échec** : `OnFailure=gopaas-sign-backup-failure@%n.service` — à chaque échec de la sauvegarde (code non nul, délai dépassé), une ligne de priorité `err` dans le journal (étiquette `gopaas-sign-backup`) et, si `ALERT_EMAIL` est renseigné et `mail` configuré sur le serveur, un email avec les 50 dernières lignes de sortie. Essai : `systemctl start gopaas-sign-backup-failure@gopaas-sign-backup.service`. Destinataire de l'email et relève du journal par la supervision : ⏳ porteur.

Contrôle quotidien :

```sh
systemctl list-timers gopaas-sign-backup.timer              # prochaine et dernière exécution
systemctl status gopaas-sign-backup.service                  # dernier résultat (failed = échec)
journalctl -u gopaas-sign-backup.service --since yesterday   # sortie de backup.sh
journalctl -t gopaas-sign-backup -p err --since "-7 days"   # alertes d'échec émises
systemctl --failed
```

Limite : `OnFailure=` ne signale pas une sauvegarde qui **ne s'exécute pas** (timer désactivé, serveur arrêté). À compléter par la supervision (§17) : une sonde « heartbeat » externe appelée en fin de sauvegarde réussie (`ExecStartPost=` dans une surcharge de l'unité) qui alerte si elle n'est pas appelée en 26 h.

Restauration (dans `tmux`, la restauration survit à une coupure SSH ; identité `age` copiée le temps de l'opération puis `shred -u`) :

```sh
tmux new -s restore
/opt/gopaas-sign/scripts/restore.sh prod prod/daily/AAAA-MM-JJ.tar.age ~/gopaas-sign-backup.age --confirm=prod
```

- Journal : `/opt/gopaas-sign/restore-<env>-<horodatage UTC>.log` (le dernier : `ls -t /opt/gopaas-sign/restore-*.log | head -1`).
- L'ancienne base est **gardée** sous `gopaas_sign_pre_restore_<horodatage>` ; la supprimer **à la main** une fois la restauration validée (commande `DROP DATABASE` affichée en fin de restauration et dans le README). Chacune occupe la taille de la base : ne pas les laisser s'accumuler.
- Échec ou coupure pendant `pg_restore`/`migrate` : retour automatique à l'ancienne base.
- Non restaurés : files Redis en attente, objets S3.

Test de bout en bout : `bash infra/prod/scripts/test-restore.sh` → `RESTORE OK`. Il n'a **pas pu aller au bout sur le poste de développement** (processus tués faute de mémoire, étapes 3 et 3b validées) : l'exécution complète est un point de recette (RECETTE-PILOTE.md). Il construit les images et utilise la pile local-check sur le **port 8480, celui de la production** : à lancer sur le serveur avant la mise en service de la production, ou sur une autre machine (dépôt cloné, Docker, `node`). Une restauration réelle de la préproduction (`backup.sh preprod` puis `restore.sh preprod … --confirm=preprod`) est aussi au programme de la recette.

## 15. Ajout d'un hôte webhook interne

L'application GoPaaS du pilote est sur le réseau interne : par défaut, la politique anti-SSRF refuse les hôtes et IP privés. Seuls les hôtes listés dans `WEBHOOK_ALLOWED_INTERNAL_HOSTS` (liste d'instance, séparée par des virgules, **correspondance exacte** du nom d'hôte ou de l'IP, sans schéma ni port) y échappent, et seulement pour une adresse privée : loopback (`127.0.0.0/8`, `::1`), `0.0.0.0` et lien local / métadonnées (`169.254.0.0/16`) restent **toujours** refusés, y compris après résolution DNS.

1. Déterminer l'adresse de l'application GoPaaS **vue depuis le conteneur worker** : un nom résolu par le DNS du conteneur (le `/etc/hosts` de l'hôte n'est pas hérité) ou une IP privée du serveur/réseau interne. Une application sur le même hôte ne peut pas être jointe par `127.0.0.1` / `localhost` (interdits) : utiliser l'IP privée de l'hôte ou de son interface Docker, l'application devant écouter dessus.
2. Ajouter l'hôte exact dans `<env>.env` : `WEBHOOK_ALLOWED_INTERNAL_HOSTS=gopaas-app.interne` (ou `10.0.0.12`). Garder une copie du fichier avant modification.
3. Appliquer : redéployer le tag courant (§16, « Appliquer un changement du fichier d'environnement »).
4. Vérifier la joignabilité depuis le worker :
   ```sh
   $DC exec worker node -e "fetch('https://gopaas-app.interne/').then(r=>console.log(r.status)).catch(e=>console.log(e.message))"
   ```
5. Déclarer l'endpoint avec la clé API de l'organisation (une fois par organisation) :
   ```sh
   curl -sS -X POST https://sign.gopaas.net/api/v1/webhook-endpoints \
     -H "Authorization: Bearer $GSK" -H 'Content-Type: application/json' \
     -H "Idempotency-Key: $(uuidgen)" -d '{"url":"https://gopaas-app.interne/webhooks/gopaas-sign"}'
   ```
   La réponse contient le secret `whsec_…`, affiché une seule fois : le reporter dans la configuration de l'application GoPaaS (il est stocké chiffré par `DATA_ENCRYPTION_KEY` pour que le worker signe). URL en **`https`** (certificat reconnu par le magasin par défaut de Node) ; **`http` n'est accepté que pour un hôte listé** dans `WEBHOOK_ALLOWED_INTERNAL_HOSTS` (réseau interne de confiance uniquement : le corps et sa signature circulent en clair).
6. Événements livrés : `request.sent`, `recipient.completed`, `request.completed` (dernière signature, PDF signé disponible), `request.declined`, `request.cancelled` ; un POST par point d'accès actif ; sur erreur réseau ou réponse non 2xx, 10 tentatives au total, espacées de 1, 2, 4, 8, 16, 32, 64, 128 puis 256 min (≈ 8 h 30), puis `failed`. Suivi :
   ```sh
   $DC exec -T postgres psql -U gopaas_sign -d gopaas_sign -c \
     "SELECT created_at, event_type, status, attempts, response_status, last_error FROM webhook_delivery ORDER BY created_at DESC LIMIT 20"
   $DC logs --since 1h worker | grep '\[webhook\]'
   ```
   `last_error = secret_unavailable` : point d'accès enregistré avant le chiffrement des secrets (aucun secret exploitable) → `POST /api/v1/webhook-endpoints/{id}/rotate-secret` et reporter le nouveau secret ; les livraisons suivantes partent.

   **Remise en file** (rôle propriétaire, service `migrate`) : livraisons restées `pending` (Redis indisponible au moment de l'événement — l'API journalise alors `webhook enqueue failed delivery=…` — ou purge de Redis, §19.8) ou `failed` (récepteur revenu après l'épuisement des réessais) :
   ```sh
   $DC run --rm migrate node dist/cli/webhook-redeliver.js --pending                 # toutes les « pending »
   $DC run --rm migrate node dist/cli/webhook-redeliver.js --request <id demande>    # pending + failed d'une demande
   $DC run --rm migrate node dist/cli/webhook-redeliver.js --delivery <id livraison> # une livraison
   ```
   Une livraison `failed` repasse `pending` et repart pour un cycle complet de réessais ; `delivered` n'est jamais renvoyée ; un job encore en attente dans Redis n'est pas doublé (`déjà en file`). Le récepteur doit dédupliquer sur l'`id` d'événement (en-tête et corps) : un renvoi reste possible si le premier POST a abouti sans que le résultat soit enregistré.
7. Retirer un hôte : l'enlever de la liste et redéployer ; supprimer l'endpoint (`DELETE /api/v1/webhook-endpoints/{id}`).

## 16. Rotation des secrets

**Appliquer un changement du fichier d'environnement** : copier le fichier (`cp -p prod.env prod.env.$(date +%F)`), le modifier, puis redéployer le tag courant ; `up -d` recrée les conteneurs dont la configuration a changé et `migrate` réapplique le mot de passe de `gopaas_sign_app` :

```sh
/opt/gopaas-sign/scripts/deploy.sh prod "$(grep '^IMAGE_TAG=' /opt/gopaas-sign/prod.env | cut -d= -f2)"
```

Avec le même tag, il n'y a pas de retour arrière automatique : en cas d'échec, remettre la copie du fichier et relancer la même commande. `prod.previous-tag` n'est pas modifié.

| Secret | Procédure | Contrôle |
|---|---|---|
| `APP_DB_PASSWORD` (rôle `gopaas_sign_app`) | nouvelle valeur `openssl rand -hex 32`, redéploiement du tag courant | santé 200 |
| `POSTGRES_PASSWORD` (rôle propriétaire) | lu seulement à la création du volume : `$DC exec postgres psql -U gopaas_sign -d gopaas_sign` puis `\password gopaas_sign` (le mot de passe n'apparaît pas dans `ps`), puis même valeur dans `<env>.env` et redéploiement | `migrate` passe |
| `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY` (application) | nouvel identifiant OVH limité au bucket applicatif, redéploiement, puis suppression de l'ancien | import d'un document de test (organisation de test) |
| identifiants S3 des sauvegardes (`backup.env`) | nouvel identifiant dédié, `backup.env` mis à jour (pas de redéploiement) | `backup.sh prod` à la main |
| `SMTP_PASSWORD` | changement dans l'espace OVH, `<env>.env`, redéploiement | invitation reçue (§11) |
| Clé de scellement | §6 et §10 | `GET /api/v1/evidence/public-key` |
| `DATA_ENCRYPTION_KEY` (chiffrement au repos des secrets de webhook et des secrets TOTP) | `node scripts/generate-data-key.mjs`, une par environnement, copie de secours chiffrée hors serveur avec les mêmes gardiens que la clé de scellement (§10). **Pas de rotation à chaud** : la changer ou la perdre rend les secrets stockés indéchiffrables → nouvelle clé, redéploiement, puis `rotate-secret` de chaque point d'accès (§15) et réinitialisation MFA de chaque utilisateur enrôlé (§18) | livraison `delivered` (§15), connexion MFA d'un administrateur |
| Identité `age` des sauvegardes | nouvelle paire, nouveau `BACKUP_AGE_RECIPIENT` ; **garder l'ancienne clé privée** tant que des sauvegardes chiffrées avec elle sont dans la rétention (12 mois) | sauvegarde puis restauration de test en préproduction |
| Clés API `gsk_…` | §5 (`api-key.js create` / `revoke`) | appel de l'intégration |
| Secret de webhook `whsec_…` | `POST /api/v1/webhook-endpoints/{id}/rotate-secret` (nouveau secret affiché une fois, l'ancien cesse immédiatement) puis mise à jour de l'application GoPaaS | réception vérifiée |
| Jeton GHCR | nouveau jeton `read:packages`, `docker login ghcr.io`, révocation de l'ancien | `docker compose pull` |

Toute fuite avérée suit la checklist P1 du §4.

## 17. Supervision

Minimum avant la production (outil et destinataires des alertes : ⏳ **porteur**) :

- **Sonde externe** (hors du serveur) toutes les 1 à 5 min sur `https://sign.gopaas.net/api/v1/health` : HTTP 200 **et** corps contenant `"status":"ok"` (la réponse détaille `db` et `redis`). Seconde sonde sur `https://sign.gopaas.net/` (console, HTTP 200). Même chose, facultatif, pour la préproduction.
- **Alerte email** sur échec de sonde (après 2 échecs consécutifs) et sur expiration proche du certificat TLS.
- **Sauvegardes** : contrôle du §14 jusqu'à ce qu'une alerte automatique existe.
- **Disque** : `df -h /var/lib/docker /opt/gopaas-sign`, `docker system df` ; bases `gopaas_sign_pre_restore_*` restantes.
- **Journaux** : `$DC logs --since 1h api worker` ; rotation assurée par Docker (`json-file`, 10 Mo × 5 par conteneur). Échecs d'emails : lignes `[email] … failed` du worker.

## 18. MFA : débloquer un propriétaire ou un administrateur

En production, le MFA (TOTP) est obligatoire pour `owner` et `admin`. Un utilisateur qui a perdu son second facteur ne peut pas se débloquer seul. Même procédure si son secret TOTP (chiffré avec `DATA_ENCRYPTION_KEY`) est devenu illisible après une perte ou un changement de clé : la connexion répond `503 MFA_SECRET_STORAGE_UNAVAILABLE`.

1. Vérifier l'identité du demandeur **hors du canal de la demande** (rappel à un numéro connu, confirmation par un autre administrateur de l'organisation) ; consigner la demande dans un ticket.
2. Réinitialiser son MFA et révoquer ses sessions, avec le rôle propriétaire :
   ```sh
   $DC exec -T postgres psql -X -v ON_ERROR_STOP=1 -v email='alice@client.example' \
     -U gopaas_sign -d gopaas_sign <<'SQL'
   BEGIN;
   SELECT u.id, u.email, u.mfa_enabled, m.role, o.name AS organisation
     FROM "user" u JOIN membership m ON m.user_id = u.id JOIN organization o ON o.id = m.organization_id
    WHERE u.email = :'email';
   UPDATE "user" SET mfa_enabled = false, mfa_secret_encrypted = NULL, updated_at = now()
    WHERE email = :'email';
   UPDATE session SET revoked_at = now()
    WHERE user_id = (SELECT id FROM "user" WHERE email = :'email') AND revoked_at IS NULL;
   COMMIT;
   SQL
   ```
   Attendu : la ligne de l'utilisateur, `UPDATE 1`, puis le nombre de sessions révoquées. `UPDATE 0` à la première mise à jour : adresse inconnue, rien n'a changé (vérifié sur la pile local-check).
3. À la connexion suivante, l'utilisateur saisit son mot de passe puis doit **enrôler un nouveau TOTP** avant toute action sensible (`mfa_enrollment_required`). S'il a aussi perdu son mot de passe, il utilise « mot de passe oublié » (lien par email).

## 19. Points connus avant go-live

Constatés pendant la recette locale du 2026-12-08 (détail et preuves : [`RECETTE-PILOTE.md`](RECETTE-PILOTE.md)).

1. ~~Webhooks non livrés~~ — **corrigé** (tâche 18) : livraisons enregistrées dans la transaction de l'événement, worker qui signe avec le secret chiffré (`DATA_ENCRYPTION_KEY`), `request.completed` émis, `http` accepté pour un hôte interne autorisé (§15). Points d'accès enregistrés avant la correction : `rotate-secret` obligatoire (`secret_unavailable`). À revérifier en recette (préproduction).
2. ~~Archivage par le SDK PHP en échec~~ — **corrigé** (tâche 17) : `GET /signature-requests/{id}/signed-document` (PDF signé, `X-Content-SHA256`, `409 REQUEST_NOT_COMPLETED` avant la fin) et `GET /signature-requests/{id}/evidence` répondent ; démo SDK de bout en bout validée sur la pile local-check (`RECETTE-PILOTE.md` §4.2–4.3). À revérifier en préproduction.
3. ~~Signature sans OTP, jetons du portail dans les journaux~~ — **corrigé** (tâche 19) :
   - toute action du signataire (consultation, champs, signature, refus) exige le code reçu par email : sans lui, `403 OTP_REQUIRED` et le portail affiche la saisie du code. La vérification n'est acquise qu'au navigateur qui a saisi le code (secret d'accès rendu par `otp/verify`, en-tête `X-Signing-Access`, `docs/API.md` §4) : un autre porteur du lien ne peut pas en profiter, et chaque ouverture du lien (`POST /public/sessions`) redemande un code. Politique par organisation : `organization.settings.otp_required` (exigé par défaut ; `false` le désactive, réservé aux organisations de test comme celle de `test-restore.sh`) ;
   - le gateway et les vhosts d'exemple (`infra/prod/proxy/`) journalisent `/sign/<masque>` et `/api/v1/public/sessions/<masque>/…` au lieu du jeton et de l'identifiant de session ; les erreurs amont de ces chemins ne sont écrites dans le journal d'erreurs qu'au niveau `crit` (nginx et Apache y recopient l'URL). **Vhost déjà en place sur le serveur** : reprendre le `map` (nginx) ou les `SetEnvIf` et le `LocationMatch` (Apache) des exemples, `nginx -t` / `apachectl configtest`, recharger ;
   - les journaux écrits avant la correction contiennent encore des jetons : les purger, ou attendre leur rotation (Docker : 10 Mo × 5 par conteneur, §17) en gardant l'accès restreint.
4. ~~Secret TOTP stocké en clair~~ — **corrigé** (tâche 19) : `mfa_secret_encrypted` est chiffré avec `DATA_ENCRYPTION_KEY` (valeur `v1:…`). Une valeur antérieure en clair est acceptée puis rechiffrée à la première vérification MFA réussie de l'utilisateur. Clé absente ou changée : enrôlement refusé (`503 MFA_SECRET_STORAGE_UNAVAILABLE`) et secrets existants illisibles → réinitialiser la MFA des utilisateurs concernés (§18).
5. **Alerte sur échec de sauvegarde : journal seulement par défaut** (`gopaas-sign-backup-failure@`, §14) — destinataire de l'email (`ALERT_EMAIL`, `mail` du serveur) et sonde « heartbeat » (sauvegarde qui ne s'exécute pas) ⏳ porteur ; **bucket applicatif non sauvegardé** tant que le versioning n'est pas activé (§14).
6. **Pile local-check : emails non envoyés.** En `NODE_ENV=production`, le worker exige STARTTLS sur un port non TLS ; Mailpit, sans certificat, ne le propose pas (`Error upgrading connection with STARTTLS: 502`). Sans effet en production (SMTPS 465) ; l'envoi réel se vérifie en préproduction (§11). La démo SDK de la recette (2026-12-08, commit `e067df7`) lisait l'invitation et le code dans les jobs de la file `email` de Redis (`HGET bull:email:invite_<id> data`) : **cette méthode ne fonctionne plus** depuis le correctif A7 (point 8 : secrets scellés, jobs supprimés après l'envoi). Pour un parcours de signature avec OTP sur poste, utiliser la pile de développement (`infra/docker`, Mailpit sans TLS : `portal-otp.spec.ts`) ; sur l'instance, la réception réelle (E03).
7. **Limite globale de 300 requêtes / 60 s par IP** : toute l'application GoPaaS sort par une seule IP. Large pour ~10 demandes par jour (le test k6 de 30 demandes fait 90 requêtes), à surveiller en cas d'import en masse (réponses 429).
8. ~~Secrets en clair dans Redis~~ (RECETTE A7) — **corrigé** (revue finale). Les jobs de la file `email` portaient en clair le jeton du lien de signature, le code OTP et les liens d'activation / de réinitialisation, gardés après l'envoi. Désormais (`apps/api/src/queue/queue.service.ts`, `packages/server-runtime/src/email-job-secrets.ts`) :
   - `otp`, `link` et `token` sont scellés par l'API (AES-256-GCM, `DATA_ENCRYPTION_KEY`, champ `sealed` = `v1:…`) et rouverts par le worker au moment de l'envoi ; en production, sans clé, la mise en file échoue (pas de repli en clair) ;
   - jobs `email` supprimés dès l'envoi (`removeOnComplete: true`) et conservés au plus 1 h en échec (`removeOnFail: { age: 3600 }`) ;
   - Redis reste non publié hors du réseau Compose (E04) et non sauvegardé (§14).

   **Instance ayant tourné avant ce correctif** (préproduction, pile local-check) : d'anciens jobs en clair peuvent rester dans Redis et dans son AOF. Après le déploiement, API et worker arrêtés : `$DC stop api worker && $DC exec -T redis redis-cli FLUSHALL && $DC exec -T redis redis-cli BGREWRITEAOF && $DC up -d`. Les livraisons webhook encore `pending` restent en base : les remettre en file avec `webhook-redeliver --pending` (§15).

## 20. Demande bloquée en finalisation

À la dernière signature, l'API finalise de façon synchrone : PDF signé écrit dans S3, demande `completed`, webhook `request.completed`, scellement de la preuve. Si une étape échoue (S3 indisponible, redémarrage…), le signataire reçoit une erreur et la demande reste `finalizing` (ou `completed` sans preuve). La finalisation est **idempotente** : un seul `pdf.finalized`, un seul `request.completed`, même en cas d'appels concurrents.

- **Reprise automatique** : le signataire qui réessaie (`complete` rejoué, bouton « Terminer » du portail) relance la finalisation.
- **Reprise manuelle** (rôle propriétaire, service `migrate`) :
  ```sh
  $DC exec -T postgres psql -U gopaas_sign -d gopaas_sign -c \
    "SELECT id, organization_id, status, updated_at FROM signature_request WHERE status IN ('finalizing','finalization_failed') ORDER BY updated_at"
  $DC run --rm migrate node dist/cli/finalize-request.js <id de la demande>
  ```
  Sortie : `Statut : completed  preuve : <id>  final_sha256 : <empreinte>` (code 0) ; relancée sur une demande déjà terminée, elle ne réécrit rien (`déjà finalisée`) et scelle la preuve si elle manque. Code 1 : message d'erreur (S3, base) → corriger la cause puis relancer. **Garde-fou** : la finalisation (CLI comme API) refuse toute demande dont un destinataire n'a pas signé (`REQUEST_NOT_FULLY_SIGNED`, code de sortie 1, aucune écriture) ; vérifier l'identifiant si ce message apparaît.
- Anciennes files : les files Redis `pdf` et `evidence` n'ont plus de consommateur (finalisation faite par l'API). Leurs clés restantes sur une instance existante (`bull:pdf:*`, `bull:evidence:*`) sont inertes ; la purge de Redis du §19.8 les supprime.
- Contrôle : `GET /api/v1/signature-requests/<id>` → `completed` ; livraison `request.completed` en base (`webhook_delivery`) ; si elle est restée `pending` (Redis indisponible pendant la reprise), `webhook-redeliver --request <id>` (§15).
