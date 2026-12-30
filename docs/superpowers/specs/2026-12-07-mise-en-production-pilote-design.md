# Mise en production de GoPaaS Sign pour un client pilote — conception

> Date : 2026-12-07 · Statut : à valider
> Références : `docs/STATUS.md`, `docs/GATE-G5.md`, `plan/sign/PLAN.md` §16 et §18, `docs/architecture/HUB_INTEGRATION.md`, `docs/RUNBOOK.md`

## 1. Intention

GoPaaS Sign est fonctionnellement complet (phases 0→5) mais n'a jamais tourné ailleurs qu'en local. L'objectif est de le **mettre en production sur un serveur OVH existant avec Docker Compose** pour qu'un **client pilote** l'utilise réellement.

Le client pilote utilise Sign de deux façons :

1. **Son application GoPaaS** (hébergée sur le même réseau que Sign) appelle l'API REST `/api/v1` (clé `gsk_…`, SDK PHP `integrations/gopaas-php-sdk`) et reçoit les webhooks HMAC de fin de signature : devis → signature → webhook → archivage.
2. **Ses utilisateurs** se connectent à la console web Sign (`apps/web` : documents, templates, designer, demandes, admin).

Les signataires externes signent sur le portail public, sans compte.

Réussite = le pilote signe de vrais documents en production, les preuves restent vérifiables hors plateforme, et on sait restaurer après incident.

## 2. Objectifs, non-objectifs, anti-objectifs

**Objectifs**
- Une instance de production joignable en HTTPS sur un domaine dédié (cible documentée : `sign.gopaas.net`), servant console, API et portail signataire.
- Des données durables : PDF et dossiers de preuve sur OVH Object Storage, sauvegardes PostgreSQL quotidiennes hors serveur, restauration testée.
- Un déploiement reproductible : images construites en CI GitHub, déployées par `docker compose pull && up`.
- Les critères bloquants techniques de `PLAN.md` §16 prouvés sur l'instance réelle (préproduction puis production).
- La démo GoPaaS devis → signature → webhook → archivage exécutée contre l'instance réelle, webhook reçu par l'application GoPaaS sur le réseau interne.

**Non-objectifs (après le pilote)**
- GoPaaS Hub, OIDC Hub, montage sous `hub.gopaas.net/sign` (GS-023/024/025). Règle actée : *Sign se livre sans Hub*.
- PAdES / EU DSS (GS-019).
- Haute disponibilité, Kubernetes, PostgreSQL managé (migration possible plus tard sans changement de code).
- Facturation, quotas avancés, inscription en libre-service.

**Anti-objectifs (échec même si « ça marche »)**
- Une preuve scellée avec une clé éphémère ou perdue → preuves invérifiables.
- PDF signés ou preuves stockés uniquement sur le disque du serveur.
- API connectée en superuser PostgreSQL en production (RLS contournée).
- Secrets de développement (clé de scellement de `.env.example`, `change_me_in_prod`, `SESSION_SECRET` par défaut) présents en production.
- Un déploiement qui « réussit » alors que le build a échoué.
- Sign qui dégrade ou casse les services GoPaaS déjà présents sur le serveur.
- N'importe qui sur Internet peut créer une organisation sur l'instance.

## 3. Contraintes

- **Serveur OVH partagé** : il fait déjà tourner d'autres services GoPaaS. Sign ne doit pas prendre les ports 80/443 ni modifier la configuration existante au-delà d'un vhost pour son domaine.
- **Docker Compose**, projet Compose propre à Sign (réseaux, volumes et noms de conteneurs distincts).
- **OVH Object Storage** (S3-compatible) pour documents, preuves et sauvegardes ; le code S3 actuel est réutilisé tel quel.
- **SMTP OVH** pour les emails (OTP, invitations, notifications).
- **Code sur un dépôt GitHub privé** ; images sur GHCR.
- **Volume pilote : ~10 demandes/jour.** Pas d'enjeu de performance ; dimensionnement minimal.
- Données en UE (OVH, région France de préférence).
- Pas de changement cassant de l'API `/api/v1` ni du SDK PHP.
- Sept langues, sécurité multi-tenant et preuves restent des conditions de sortie (règle de pilotage `PLAN.md`).
- Hors portée de l'implémentation : revue juridique, politique de preuve, RGPD/DPA, pentest externe, accord du pilote. Le travail technique fournit la documentation et les preuves de tests pour les instruire.

## 4. Approches considérées

| | Approche | Compromis | Décision |
|---|---|---|---|
| **A** | Applicatif + PostgreSQL + Redis sur le serveur (Compose), documents/preuves/sauvegardes sur OVH Object Storage, SMTP réel | Simple, peu coûteux, proche de l'exploitation GoPaaS actuelle. La base vit sur le disque du serveur → sauvegardes + restauration testée obligatoires | **Retenue** |
| B | Comme A mais PostgreSQL managé OVH | Sauvegardes/PITR gérés ; surcoût, réseau privé, vérifier RLS + rôle `gopaas_sign_app` sur base managée | Écartée pour le pilote ; migration possible ensuite |
| — | Tout sur le serveur, S3 local (MinIO) | Documents signés et preuves sur le même disque que tout le reste : une panne = perte | Écartée |

## 5. Décisions du porteur

- Approche **A**.
- Pilote = API REST depuis GoPaaS + console web Sign ; pas de Hub.
- Comptes locaux + MFA pour la console (ADR-007) ; OIDC non requis.
- Serveur OVH **partagé** avec d'autres services GoPaaS.
- **Inscription publique fermée** : l'organisation et le premier admin du pilote sont créés par script ; l'admin invite ensuite ses collègues.
- Code sur **GitHub privé**.
- L'application GoPaaS qui reçoit les webhooks est **sur le même réseau** que Sign.
- Emails via **SMTP OVH**.
- Volume : **~10 demandes/jour**.

## 6. Constats sur l'existant (à corriger)

Relevés dans le dépôt, tous bloquants pour la production :

1. **`infra/docker/Dockerfile.web` est un bouchon** : il sert `infra/docker/web-static/index.html`, pas `apps/web`. Il faut construire l'application Vite (`VITE_API_BASE_URL`) et la servir.
2. **Les Dockerfiles API et worker avalent les erreurs** (`|| true` sur install, build contracts, `prisma generate`).
3. **Clé de scellement éphémère silencieuse** : sans `PLATFORM_ED25519_PRIVATE_KEY`, `apps/api/src/evidence/evidence.service.ts` et `apps/worker/src/processors/evidence.processor.ts` génèrent une clé jetable. En production, l'absence de clé, la clé de `.env.example` ou le `kid` `dev-local` doivent empêcher le démarrage. API et worker doivent utiliser la même clé ; la clé publique et son `kid` doivent être publiés pour `@gopaas-sign/evidence-verify`.
4. **Mot de passe du rôle `gopaas_sign_app` en dur** dans `prisma/sql/rls.sql` (`change_me_in_prod`).
5. **L'API se connecte avec le rôle propriétaire** (`gopaas_sign`). Le runtime doit passer sur `gopaas_sign_app` ; les migrations restent sur le propriétaire.
6. **Aucune étape de migration** dans le flux de déploiement (`prisma migrate deploy` + `rls.sql`).
7. **CORS ouvert par défaut** (`origin: true` si `CORS_ORIGIN` absent) avec `credentials: true`.
8. **Pas d'endpoint de santé API.**
9. **Pas de `trust proxy`** : derrière un reverse proxy, IP client et protocole doivent être correctement interprétés.
10. **`scripts/backup-postgres.ps1` est PowerShell** ; le serveur est Linux.
11. **Inscription publique ouverte** : `POST /api/v1/auth/register` (`identity.controller.ts`) permet à quiconque de créer un compte et une organisation.
12. **Webhooks vers le réseau interne bloqués** : `webhooks.service.ts` rejette les hôtes privés (`WEBHOOK_PRIVATE_HOST`). C'est voulu (anti-SSRF), mais l'application GoPaaS du pilote est justement sur le réseau interne.

## 7. Conception cible

### 7.1 Topologie

```text
Internet ──HTTPS──► reverse proxy existant du serveur (TLS pour sign.gopaas.net)
                         │  http://127.0.0.1:<port Sign>
                         ▼
                    gateway Sign (nginx, conteneur)
                     ├── /api/*            → api:3000   (NestJS)
                     └── /*  (console, portail) → fichiers statiques du build Vite

réseau Docker interne Sign : gateway, api, worker, postgres, redis
  → seul le gateway publie un port, lié à 127.0.0.1
api/worker ──► OVH Object Storage (bucket documents+preuves, versioning activé)
api/worker ──► SMTP OVH
worker     ──► application GoPaaS (webhooks, hôte interne autorisé explicitement)
cron hôte  ──► pg_dump chiffré → OVH Object Storage (bucket sauvegardes distinct)
```

Un seul domaine pour console et API (même origine) : pas de CORS cross-origin, cookie de session `sameSite=lax` simple.

Préproduction : même serveur, **projet Compose séparé** (`gopaas-sign-preprod`), sous-domaine dédié, port local distinct, buckets distincts, clé de scellement distincte, base distincte. Limites mémoire/CPU sur les deux projets pour protéger les services GoPaaS existants.

### 7.2 Livrables

1. **`infra/prod/docker-compose.yml`** (distinct du compose local) : gateway, api, worker, postgres, redis ; volumes nommés ; healthchecks ; `restart: unless-stopped` ; limites de ressources ; images tirées de GHCR (pas de `build:`) ; un service `migrate` à exécution unique lancé à chaque déploiement avant `api`/`worker`. Paramétré pour servir aussi la préproduction (nom de projet, port, fichier d'environnement).
2. **Gateway** : image nginx contenant le build Vite de `apps/web` (remplace le bouchon), routant `/api/` vers l'API ; en-têtes de sécurité (nosniff, frame-ancestors, referrer-policy) ; limite d'upload alignée sur l'API (20 Mo par défaut).
3. **Vhost du reverse proxy existant** : extrait de configuration fourni pour le proxy du serveur (TLS, HSTS, transfert vers `127.0.0.1:<port>`, en-têtes `X-Forwarded-*`). Le type de proxy (Apache, nginx…) est relevé sur le serveur au moment du déploiement.
4. **Dockerfiles corrigés** : suppression des `|| true`, images minimales, utilisateur non-root.
5. **Configuration de production** : `infra/prod/.env.example` listant toutes les variables (sans valeurs) ; validation au démarrage de l'API et du worker (échec explicite si une variable obligatoire manque ou garde une valeur de dev).
6. **Scellement** : refus de démarrer en `NODE_ENV=production` sans clé valide ; script de génération ; clé publique + `kid` publiés (endpoint public ou fichier versionné) ; procédure de conservation hors serveur (voir §9).
7. **Base de données** : rôle `gopaas_sign_app` avec mot de passe issu de l'environnement ; API et worker sur ce rôle ; migrations et `rls.sql` sur le rôle propriétaire. Vérifier que le worker fonctionne sous RLS, ou documenter pourquoi il garde un rôle distinct.
8. **Fermeture de l'inscription** : `POST /auth/register` (et toute création d'organisation hors invitation) désactivé par configuration (`SIGNUP_ENABLED=false` par défaut en production) ; les invitations restent fonctionnelles. **Script d'amorçage** (`bootstrap-org`) créant une organisation et son premier admin (MFA à activer à la première connexion), idempotent.
9. **Webhooks vers le réseau interne** : liste d'hôtes autorisés par configuration d'instance (`WEBHOOK_ALLOWED_INTERNAL_HOSTS`, correspondance exacte du nom d'hôte ou de l'IP). Seuls ces hôtes échappent au blocage « hôte privé » ; adresses de métadonnées cloud et loopback restent toujours interdites ; la vérification s'applique aussi après résolution DNS. Signature HMAC inchangée. Tests unitaires couvrant autorisé / non autorisé / métadonnées.
10. **Durcissement API** : CORS restreint à l'origine de production, `trust proxy`, endpoint `/api/v1/health` (liveness + readiness DB/Redis), limitation de débit sur login, MFA, OTP et endpoints publics de signature si elle n'existe pas déjà.
11. **CI/CD GitHub** : workflow qui, sur tag de release, construit et pousse les images sur GHCR ; script de déploiement sur le serveur (`pull`, `migrate`, `up -d`, contrôle santé) ; retour arrière = redéployer le tag précédent. Le CI existant (`ci.yml`) reste la condition de passage.
12. **Sauvegardes** : script bash `pg_dump` + chiffrement + envoi vers le bucket de sauvegarde, rétention 30 quotidiennes + 12 mensuelles ; versioning sur le bucket documents ; **test de restauration exécuté et consigné** dans le RUNBOOK.
13. **Supervision minimale** : sonde externe sur `/api/v1/health` et sur la console, alertes email ; rotation des logs Docker.
14. **Email** : SMTP OVH ; SPF, DKIM et DMARC configurés pour le domaine d'envoi ; vérification que OTP et invitations arrivent hors spam (Gmail, Outlook).
15. **Recette sur l'instance réelle** :
    - démo SDK PHP `examples/quote-to-archive.php` contre la préproduction puis la production, webhook reçu par l'application GoPaaS interne ;
    - parcours portail sur mobile réel et au clavier ;
    - test k6 léger (quelques dizaines de demandes en rafale, très au-dessus des ~10/jour) sur la préproduction ;
    - smoke E2E Playwright pointé sur l'instance déployée.
16. **Documentation** : RUNBOOK mis à jour (déploiement, retour arrière, amorçage d'organisation, restauration, rotation des secrets, ajout d'un hôte webhook interne) ; `GATE-G5.md` et `STATUS.md` mis à jour avec les preuves.

### 7.3 Données et sécurité

- Buckets privés ; clés d'accès Object Storage distinctes pour l'applicatif et pour les sauvegardes, droits minimaux ; production et préproduction n'ont aucun accès croisé.
- Secrets uniquement dans les fichiers d'environnement du serveur (droits 600) ; jamais dans le dépôt ni dans les images.
- La clé privée de scellement est la donnée la plus critique : copie de secours hors serveur, rotation selon `RUNBOOK.md` §6.
- Durcissement de l'hôte (SSH, pare-feu, mises à jour) : relève de l'exploitation actuelle du serveur partagé ; le RUNBOOK liste les prérequis attendus (ports Sign non exposés publiquement, accès SSH par clé).

## 8. Laissé au constructeur (et choix faits par défaut)

Choix faits lors de la conception, à corriger si besoin :
- Préproduction sur le même serveur, isolée (voir §7.1).
- Gateway nginx interne derrière le proxy existant plutôt que Caddy sur 80/443 (le serveur est partagé).
- Limite d'upload 20 Mo ; rétention des sauvegardes 30 quotidiennes + 12 mensuelles.
- Liste d'hôtes webhook internes au niveau de l'instance (pas par organisation) : suffisant pour un pilote unique.

Laissé au constructeur :
- Images de base, structure des scripts et noms de fichiers sous `infra/prod/`.
- Mécanisme exact de déploiement (SSH depuis GitHub Actions ou script lancé à la main), s'il est reproductible et documenté.
- Outil de chiffrement des sauvegardes (age ou gpg) et outil de sonde externe.
- Découpage en tâches et ordre, sous réserve que les corrections bloquantes du §6 précèdent tout déploiement exposé.

## 9. À régler par le porteur avant le go-live (hors code)

- **Garde des clés** : désigner où est conservée la copie de secours de la clé privée de scellement et de la clé de déchiffrement des sauvegardes, et qui y a accès. Recommandation : coffre du gestionnaire de mots de passe de l'entreprise + une copie hors ligne, deux personnes habilitées. Bloquant pour la mise en production, pas pour le développement.
- **DNS** : la personne qui gère `gopaas.net` crée `sign.gopaas.net`, le sous-domaine de préproduction et les enregistrements SPF/DKIM/DMARC du domaine d'envoi.
- **Création du dépôt GitHub privé** et des secrets de déploiement.
- **Bucket OVH Object Storage** et identifiants SMTP OVH.
- Revue juridique et politique de preuve, DPA RGPD avec le pilote.
- Pentest externe (à décider pour le pilote).
- Audit WCAG 2.2 AA complet (le pilote peut démarrer sur la base du smoke a11y + parcours clavier, à confirmer).
- Signature du go/no-go `GATE-G5.md`.
