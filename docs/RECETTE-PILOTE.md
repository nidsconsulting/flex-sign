# Recette du pilote — GoPaaS Sign

> Mise en production pour un client pilote (serveur OVH partagé, Docker Compose).
> Références : `plan/sign/PLAN.md` §16 (critères de recette bloquants), `docs/superpowers/specs/2026-12-07-mise-en-production-pilote-design.md` §7.2 livrable 15 et §9, [`RUNBOOK.md`](RUNBOOK.md) §§8–19, [`infra/prod/README.md`](../infra/prod/README.md), [`GATE-G5.md`](GATE-G5.md).
> Dernière mise à jour : 2026-12-08 (recette locale sur la pile local-check ; démo SDK de bout en bout après les corrections des tâches 17 à 19 et 21).

## Mode d'emploi

- **Environnements** : `local-check` (poste de développement, pile de production construite localement, `infra/prod/docker-compose.local-check.yml`) ; `préproduction` (serveur, projet `gopaas-sign-preprod`, port 8481) ; `production` (projet `gopaas-sign`, port 8480). Un point se coche quand il est validé **dans l'environnement indiqué** ; un succès en local-check ne coche pas la ligne de préproduction.
- **Préfixe des commandes serveur** : `DC="docker compose -p <projet> -f docker-compose.yml --env-file /opt/gopaas-sign/<env>.env"`, depuis `/opt/gopaas-sign` (RUNBOOK, « Production et préproduction »).
- **Preuves** : sorties brutes et captures dans `docs/recette/<env>-<AAAA-MM-JJ>/` (un fichier par ligne, nommé par son identifiant, ex. `R07-evidence-verify.txt`), **sans secret** : masquer les clés `gsk_…`, secrets `whsec_…`, jetons de portail, liens d'activation. La colonne « Preuve » donne le fichier attendu ou la preuve existante.
- **Organisation de test** : en préproduction, créer « Org recette » (`bootstrap-org.js`) et une clé dédiée (`api-key.js create --org "Org recette" --name recette`). Jamais l'organisation ni la clé du pilote pour les tests.
- **Statuts** : ✅ validé · ⏳ à faire · ❌ échec constaté (bloquant tant qu'il n'est pas corrigé).

## 1. Préalables du porteur (hors code)

| | Action | Responsable | Statut |
|---|---|---|---|
| P1 | Créer le dépôt GitHub **privé**, y pousser la branche, activer GitHub Actions (le workflow `release.yml` publie sur GHCR) | porteur | ⏳ |
| P2 | Buckets OVH Object Storage par environnement : **documents** (privé, **versioning activé**) et **sauvegardes** (dédié, règle d'abandon des envois multipart incomplets) ; identifiants S3 distincts (application / sauvegardes), sans accès croisé prod ↔ préprod | porteur | ⏳ |
| P3 | Identifiants SMTP OVH (boîte dédiée à l'envoi) | porteur | ⏳ |
| P4 | DNS : `sign.gopaas.net`, sous-domaine de préproduction (nom à fixer), SPF / DKIM / DMARC du domaine d'envoi (RUNBOOK §11) | gestionnaire de `gopaas.net` | ⏳ |
| P5 | Ajout du vhost dans le proxy existant du serveur (`infra/prod/proxy/*.conf.example`), certificats Let's Encrypt | exploitation du serveur | ⏳ |
| P6 | Désignation des **gardiens** de la clé de scellement (une par environnement) et de l'identité `age` des sauvegardes ; emplacement des copies (RUNBOOK §§10, 14) | porteur | ⏳ |
| P7 | Choix de l'outil de sonde externe et des destinataires des alertes ; alerte sur échec de sauvegarde (RUNBOOK §§14, 17) | porteur | ⏳ |
| P8 | Exécution de cette recette sur la **préproduction**, puis sur la **production** | porteur + équipe | ⏳ |
| P9 | Parcours sur **mobile réel** (iOS et Android) et au clavier | porteur | ⏳ |
| P10 | Revue juridique et politique de preuve, **DPA** RGPD avec le pilote | porteur | ⏳ |
| P11 | Pentest externe (à décider pour le pilote) | porteur | ⏳ |
| P12 | Audit WCAG 2.2 AA complet (ou décision de démarrer sur smoke a11y + clavier) | porteur | ⏳ |
| P13 | Décision sur l'OTP du portail : obligatoire avant signature ou non. Depuis la tâche 19, **exigé par défaut** (A4 levée) ; désactivable par organisation (`settings.otp_required = false`, RUNBOOK §19) | porteur | ⏳ (confirmer le défaut) |
| P14 | Signature du go / no-go `GATE-G5.md` | porteur | ⏳ |

## 2. Critères bloquants — `PLAN.md` §16

| | Critère | Commande / manipulation | Environnement | Preuve | Statut |
|---|---|---|---|---|---|
| R01 | Aucun accès inter-tenant (API, stockage, webhooks, exports) | `RUN_SECURITY_DB_TESTS=1 pnpm test:pentest` (RLS `gopaas_sign_app`, IDOR) | dev (base de dev, API sous `gopaas_sign_app`) | 2026-12-08 : 17 tests passés (§5) | ✅ dev |
| | | Deux organisations de test : avec la clé de B, `GET /signature-requests/{id}`, `GET /documents/{id}/content`, `POST /signature-requests/{id}/evidence/export` sur des ressources de A → 404 | préproduction | `R01-cross-tenant.txt` | ⏳ |
| R02 | Aucun jeton expiré / révoqué ne permet de signer ; OTP limité en tentatives | Demande expirée (`expires_at` proche) ou annulée (`POST …/cancel`) puis `POST /public/sessions {token}` → refus ; 5 OTP faux → `OTP_LOCKED` au 5ᵉ, puis le bon code refusé jusqu'à un nouvel `otp/request` (`apps/api/test/otp-lock.spec.ts`) ; sans code vérifié, `complete` → `403 OTP_REQUIRED` (`apps/api/test/otp-required.spec.ts`) ; journal d'accès du proxy et du gateway après ouverture d'un lien : `/sign/<masque>`, aucun jeton | local-check → préproduction | local-check : §4.2 (`complete` sans code → `403 OTP_REQUIRED`, journal du gateway masqué) ; `R02-jetons.txt` | ⏳ préprod |
| R03 | Champs PDF exacts sur documents multipages, redimensionnés et tournés | Designer : modèle sur un PDF de 3 pages dont une en paysage tournée (`/Rotate 90`) et une au format A3 ; signer ; contrôler la position des champs dans `final.pdf` | préproduction | `R03-champs/` (PDF + captures) | ⏳ (aucun test automatisé des pages tournées) |
| R04 | Ordre des signataires respecté, consentement enregistré | `pnpm test:simulation` (`sequential-signers`) ; en préproduction, deux signataires séquentiels, le second refusé avant le premier (`SIGNER_OUT_OF_ORDER`), consentement de chaque destinataire dans `manifest.json` du dossier de preuve (`recipients[].consent_version`, `consented_at`, `consent_text_sha256`) | dev → préproduction | dev : 6/6 (§5) ; `R04-ordre.txt` | ✅ dev · ⏳ préprod |
| R05 | Une demande ne peut être finalisée deux fois, même en concurrence | `pnpm test:simulation` (`pdf-signing-flow`, double complete concurrent) | dev | 6/6 (§5) | ✅ dev |
| R06 | PDF source / final et dossier de preuve vérifiables hors plateforme | `POST /signature-requests/{id}/evidence/export` → fichiers `verify_bundle`, PDF signé archivé par `GET …/signed-document` (`final.pdf`), devis d'origine (`source.pdf`), empreintes déclarées par le manifeste (`*.sha256`) ; `node packages/evidence-verify/dist/cli.js <dossier> --public-key <PEM de GET /api/v1/evidence/public-key>` → `"ok": true` | local-check → préproduction | local-check : §4.3 ; `R06-evidence-verify.txt` | ✅ local-check · ⏳ préprod |
| R07 | Aucun PDF finalisé ne peut être altéré par l'API | Sur une demande `completed` : `POST /documents` de remplacement, `POST …/send`, `POST …/cancel`, `POST /public/sessions/{id}/complete` → refus ou idempotent ; empreinte de `final.pdf` inchangée (`final.sha256`) | préproduction | `R07-immuabilite.txt` | ⏳ |
| R08 | Webhooks signés, rejouables, dédupliqués, résistants aux SSRF | SSRF : `pnpm test:pentest` (« blocks private / metadata webhook targets ») + `apps/api/test/webhooks-ssrf.spec.ts`. Livraison : endpoint vers le récepteur, signature HMAC vérifiée (`X-Gopaas-Sign-Signature`), rejeu, `X-Gopaas-Sign-Event-Id` unique | local-check → préproduction | SSRF : §5 ; livraison + HMAC : §4.2 ; réessai et `X-Gopaas-Sign-Event-Id` : `apps/worker/test/webhook-job.spec.ts` (non 2xx → `pending` puis réessai, `failed` à la dernière tentative), `apps/api/test/webhook-delivery.spec.ts` (un `event_id` par événement, porté par l'en-tête) ; `R08-webhooks.txt` | ✅ SSRF · ✅ livraison + HMAC local-check · rejeu / déduplication : couverts par tests automatisés, aucun réessai observé en local-check (toutes les livraisons à la 1ʳᵉ tentative) · ⏳ préprod |
| R09 | Sept langues complètes (Web, portail, emails, messages) | `pnpm --filter @gopaas-sign/i18n test` (parité des clés) ; en préproduction, portail et invitation reçue dans chacune des 7 langues (`locale` du destinataire) | dev → préproduction | `R09-langues/` (captures) | ⏳ |
| R10 | Parcours complet sur mobile et navigation clavier | Signature depuis un vrai téléphone (lien reçu par email) ; console et portail au clavier seul | préproduction puis production | `R10-mobile-clavier/` (captures, modèles de téléphones) | ⏳ (P9) |
| R11 | Restauration de sauvegarde et procédures d'incident testées | (a) `bash infra/prod/scripts/test-restore.sh` jusqu'à **`RESTORE OK`** ; (b) `backup.sh preprod` puis `restore.sh preprod preprod/daily/<date>.tar.age <identité> --confirm=preprod` dans `tmux`, comptes identiques, santé 200, `DROP` de `gopaas_sign_pre_restore_*` ; (c) exercice de la procédure MFA (RUNBOOK §18) | préproduction | `R11-test-restore.txt`, `R11-restore-preprod.log`, `R11-mfa.txt` | ⏳ — voir note R11 |
| R12 | Démonstration GoPaaS : devis → signature → webhook → archivage | `GOPAAS_SIGN_BASE_URL=<url> php integrations/gopaas-php-sdk/examples/quote-to-archive.php devis.pdf`, signature réelle, webhook reçu par l'application GoPaaS interne, PDF et preuve archivés | local-check → préproduction → production | local-check : §4.2 ; `R12-demo-gopaas.txt` | ✅ local-check · ⏳ préprod · ⏳ prod |
| R13 | Revue juridique, politique de preuve et RGPD approuvées avant production | hors code (P10) | — | compte rendu de revue, DPA signé | ⏳ |
| R14 | Le signataire voit le document avant de signer | Après le code OTP, le portail affiche les pages du PDF (pdf.js) et propose « Télécharger le PDF » ; sans code vérifié, `GET /api/v1/public/sessions/{id}/document` → `403 OTP_REQUIRED` ; en préproduction, PDF de plusieurs pages ouvert depuis le lien reçu par email, sur ordinateur et mobile | dev → préproduction | dev : `apps/api/test/public-document.spec.ts` (403 sans accès, 200 `application/pdf` avec), `tests/e2e/portal-otp.spec.ts` (page 1 affichée, lien de téléchargement) ; `R14-document.txt` (captures) | ✅ dev · ⏳ préprod |

**Note R11.** `test-restore.sh` n'a pas pu aller au bout sur le poste de développement : processus tués faute de mémoire, après validation des étapes 3 (restauration normale, ancienne base gardée) et 3b (échec forcé de `pg_restore` → retour automatique à la base d'origine). Il construit les images et monte la pile local-check sur le **port 8480**, celui de la production : l'exécuter sur le serveur **avant** la mise en service de la production (dépôt cloné au tag, `infra/prod/.env.local-check`, Docker, `node`), ou sur une autre machine disposant d'au moins 8 Go libres.

## 3. Livrables 15 du spec et exploitation

| | Point | Commande / manipulation | Environnement | Preuve | Statut |
|---|---|---|---|---|---|
| L01 | Démo SDK PHP contre l'instance, webhook reçu par l'application GoPaaS interne | voir R12 ; hôte de l'application dans `WEBHOOK_ALLOWED_INTERNAL_HOSTS` (RUNBOOK §15) | local-check → préproduction puis production | local-check : §4.2 ; `L01-sdk-demo.txt` | ✅ local-check · ⏳ préprod |
| L02 | Parcours portail sur mobile réel et au clavier | voir R10 | préproduction | `R10-mobile-clavier/` | ⏳ |
| L03 | Test k6 léger : 30 demandes en 3 utilisateurs virtuels, `http_req_failed < 1 %`, `p(95) < 2000 ms` | `k6 run -e BASE_URL=<url> -e API_KEY=<clé Org recette> -e PDF_PATH=devis.pdf tests/load/pilot.k6.js` (sans k6 : image `grafana/k6`, voir l'en-tête du script) | local-check → **préproduction** | local-check : §4.1 ; `L03-k6.txt` | ✅ local-check · ⏳ préprod |
| L04 | Smoke E2E Playwright sur l'instance déployée | `BASE_URL=https://<préprod> pnpm --filter @gopaas-sign/e2e test:e2e smoke.spec.ts a11y-smoke.spec.ts` | préproduction puis production | `L04-e2e.txt` | ⏳ |
| E01 | Première release GHCR | `git tag v0.1.0-rc1 && git push origin v0.1.0-rc1` ; workflow `release.yml` vert ; images `ghcr.io/<propriétaire>/gopaas-sign-{api,worker,gateway}:v0.1.0-rc1` et `:sha-<7>` présentes | GitHub → préproduction | `E01-release.txt` (URL du run, `docker compose pull`) | ⏳ (P1) |
| E02 | Déploiement et retour arrière | `deploy.sh preprod v0.1.0-rc1` ; puis un second tag et `deploy.sh preprod "$(cat preprod.previous-tag)"` ; santé 200 à chaque étape | préproduction | `E02-deploy.txt` | ⏳ |
| E03 | Envoi SMTP OVH réel | invitation + OTP vers Gmail et Outlook : reçus hors spam, `spf=pass dkim=pass dmarc=pass` (RUNBOOK §11) | préproduction puis production | `E03-smtp/` (en-têtes) | ⏳ (P3, P4) |
| E04 | Durcissement en place | `GET /api/v1/auth/options` (inscription fermée) ; `curl -I` : HSTS, `X-Content-Type-Options`, `frame-ancestors` ; `ss -ltnp` : 8480/8481 sur 127.0.0.1 seulement ; démarrage refusé avec une valeur de dev (`dev-value:` dans les journaux) | préproduction | `E04-durcissement.txt` | ⏳ |
| E05 | Clé de scellement publiée et gardée | `GET /api/v1/evidence/public-key` = `kid` attendu ; copie de secours chez les gardiens (P6) | préproduction puis production | `E05-seal.txt` (kid, empreinte ; jamais la clé privée) | ⏳ |
| E06 | Sauvegarde quotidienne | timer actif, première sauvegarde manuelle, objet `prod/daily/<date>.tar.age` présent dans le bucket de sauvegarde | production | `E06-backup.txt` | ⏳ |
| E07 | Supervision | sondes externes sur `/api/v1/health` et `/`, alerte email reçue lors d'un arrêt volontaire du gateway de préproduction | préproduction puis production | `E07-supervision/` | ⏳ (P7) |
| E08 | Amorçage du pilote | `bootstrap-org.js` (organisation du pilote), activation, enrôlement MFA du propriétaire, clé API de l'application GoPaaS | production | `E08-amorcage.txt` (identifiants, sans lien ni clé) | ⏳ |

## 4. Résultats local-check du 2026-12-08

Pile `gopaas-sign-localcheck` (`NODE_ENV=production`, s3mock, Mailpit), organisation créée par `bootstrap-org.js`, clé émise par `api-key.js`. Pile et volumes détruits après chaque série d'essais. Deux séries :

- charge k6 (§4.1) et procédure MFA (§4.4) : images du commit `7f8e16f`, organisation « Org recette » ;
- démo SDK de bout en bout (§4.2) et vérification de la preuve (§4.3) : images du commit `e067df7` (après les tâches 17 à 19 et 21), organisation « Org demo SDK » (politique OTP par défaut : exigé), `DATA_ENCRYPTION_KEY` générée par `scripts/generate-data-key.mjs`, `WEBHOOK_ALLOWED_INTERNAL_HOSTS=host.docker.internal` le temps de l'essai (remis à vide ensuite).

### 4.1 Charge k6 (L03)

```
docker run --rm -v <dépôt>/tests/load:/scripts:ro -v <dossier du PDF>:/data:ro grafana/k6 run \
  -e BASE_URL=http://host.docker.internal:8480 -e API_KEY=gsk_… -e PDF_PATH=/data/devis.pdf /scripts/pilot.k6.js

  █ THRESHOLDS
    checks             ✓ 'rate==1'     rate=100.00%
    http_req_duration  ✓ 'p(95)<2000'  p(95)=171.8ms
    http_req_failed    ✓ 'rate<0.01'   rate=0.00%
  checks_succeeded...: 100.00% 120 out of 120
  http_req_duration..: avg=134.17ms min=101.46ms med=125.54ms max=312.77ms p(90)=148.36ms p(95)=171.8ms
  http_reqs..........: 90     22.259193/s
  iterations.........: 30     7.419731/s
pilot ✓ [ 100% ] 3 VUs  0m04.0s/5m0s  30/30 shared iters
```

30 demandes au statut `sent` en base.

### 4.2 Démo SDK PHP (R12, L01)

Mise en place :

- **Application GoPaaS simulée** : récepteur PHP local (`php -S 127.0.0.1:8091`, joint par le worker via `host.docker.internal`). Il vérifie la signature avec le SDK (`Webhook::verify()` sur le corps brut, en-têtes `X-Gopaas-Sign-*`), déduplique par `X-Gopaas-Sign-Event-Id`, et sur `request.completed` archive le PDF signé et la preuve par `Client::downloadSignedPdf()` / `Client::downloadEvidence()`. Requête non signée (sonde depuis le conteneur worker) : `401`.
- **Endpoint** (clé API de l'organisation) :
  ```
  POST /webhook-endpoints {"url":"http://host.docker.internal:8091/hook"} → 201 {"id":"62713617-…","secret":"whsec_<masqué>","enabled":true}
  POST /webhook-endpoints {"url":"http://example.com/hook"}               → 400 WEBHOOK_HTTPS_REQUIRED
  POST /webhook-endpoints {"url":"http://127.0.0.1:8091/hook"}            → 400 WEBHOOK_HTTPS_REQUIRED
  ```
  En base, le secret est stocké chiffré (`v1:…`).
- **Signataire** : script qui joue le destinataire par les routes publiques du portail, avec la politique OTP par défaut (**aucune désactivation de l'OTP**). Mailpit refusant le courrier de la pile local-check (A5), l'invitation et le code sont lus dans les jobs `email` de la file Redis (`invite_<destinataire>`, `otp_<destinataire>_<horodatage>`), c'est-à-dire le contenu exact du courriel que le worker aurait envoyé (possible à ce commit parce que ces jobs gardaient le jeton et le code en clair : A7, levée depuis ; la méthode ne fonctionne plus). En préproduction, ils arrivent par email (E03). Le parcours OTP par email lui-même est couvert par `portal-otp.spec.ts` (Playwright, Mailpit) et les simulations (§5).

`GOPAAS_SIGN_BASE_URL=http://127.0.0.1:8480 GOPAAS_SIGN_API_KEY=gsk_… php examples/quote-to-archive.php devis.pdf`, script du SDK inchangé, avec le signataire qui signe pendant l'attente du script :

```
== 1. Upload devis ==
document_id=308c4389-aae1-496f-b984-778fee82a8f6
== 2. Création demande de signature ==
request_id=661117de-88f5-4bc8-9735-fe2b73a89e3f
== 3. Envoi ==
status=sent
== 4. Polling statut (max 30 s, démo) ==
  poll status=sent
  poll status=completed
== 5. Simulation vérification webhook ==
webhook HMAC OK (sha256=<hmac>)
== 6. Archivage PDF + preuves ==
Archivé dans …/gopaas-sign-archive-20261208-012251
Terminé.                                                              (code de sortie 0)
```

L'étape 5 du script reste une simulation (il signe lui-même un corps) ; la réception réelle est celle du récepteur, ci-dessous.

Signataire (jetons, code, session et secret d'accès masqués) :

```
invitation reçue : request_id=661117de-… destinataire=client.demo@demo-sdk.localhost lien=<instance>/sign/<masque>
POST /public/sessions -> HTTP 201 otp_required=true
complete sans OTP -> HTTP 403 code=OTP_REQUIRED
POST otp/request -> HTTP 201
code OTP lu dans le job email « otp » (6 chiffres)
POST otp/verify -> HTTP 201 verified=true signing_access=<43 car.>
GET request (X-Signing-Access) -> HTTP 200
POST complete (X-Signing-Access) -> HTTP 201 {"completed":true}
second complete -> HTTP 201 {"completed":true,"idempotent":true}
```

Webhooks reçus par le récepteur (journal du récepteur ; `hmac_valid` = résultat de `Webhook::verify()`) :

```
request.sent        request=661117de-… status=sent        hmac_valid=true → 204
recipient.completed request=661117de-… status=in_progress hmac_valid=true → 204
request.completed   request=661117de-… status=completed   hmac_valid=true → 204
                    archivé : signed.pdf 1483 octets, sha256 a84595e991faf082878bd5615a138b470484a9d779f5032b86a642cdcd37a38d ; evidence.json 6408 octets
request.cancelled   request=e22b9a2e-… status=cancelled   hmac_valid=true → 204
```

`e22b9a2e-…` est un premier essai, resté `sent` (le signataire avait été lancé après l'envoi et ne l'a pas vu), dont le `request.sent` a aussi été reçu et vérifié ; il a ensuite été annulé par `Client::cancel()`. Côté Sign avant cette annulation : `webhook_delivery` = 4 lignes `delivered`, `attempts = 1`, `response_status = 204` ; worker : `[webhook] delivery=… event=request.completed endpoint=62713617-… delivered status=204 attempts=1`.

Archivage par l'API :

- `GET …/signed-document` : `200 application/pdf`, `X-Content-SHA256: a84595e9…a38d` ; PDF archivé par le script et par le récepteur identiques (même SHA-256) ;
- `GET …/evidence` : `200`, `status=completed`, `manifest.final_sha256 = a84595e9…a38d` (= SHA-256 du PDF archivé), `manifest.source_sha256 = 0f365fd6…26d0` (= SHA-256 du devis importé) ;
- sur une demande encore `sent` : `GET …/signed-document` → `409 REQUEST_NOT_COMPLETED`.

Journal du gateway : `POST /api/v1/public/sessions/<masque>/complete`, `…/<masque>/otp/verify`, etc. ; aucune ligne avec un identifiant de session en clair.

### 4.3 Vérification du dossier de preuve (R06)

Dossier construit **uniquement** avec ce qu'obtient l'intégration par l'API : `verify_bundle` de `POST …/evidence/export` (`kid seal-20261207`, `Ed25519`), PDF signé archivé (`final.pdf`), devis importé (`source.pdf`), `final.sha256` et `source.sha256` = empreintes **déclarées** par le manifeste. Clé publique de `GET /api/v1/evidence/public-key`, identique à `certs/platform-ed25519.pub.pem` du paquet.

```
node packages/evidence-verify/dist/cli.js <dossier> --public-key platform-ed25519.pub.pem
{ "ok": true, "errors": [], "warnings": [],
  "checks": { "sha256_source": true, "sha256_final": true, "sha256_manifest": true,
              "event_chain": true, "ed25519_seal": true } }          (code de sortie 0)
```

Contre-épreuve : un octet ajouté à `final.pdf` → `"ok": false`, `final sha256 mismatch: expected=a84595e9… actual=18e65d8d…`, code de sortie 1. (Première série, images `7f8e16f` : même résultat avec les PDF lus dans le préfixe de preuve du bucket.)

### 4.4 Procédure MFA (RUNBOOK §18)

SQL du RUNBOOK exécuté sur un propriétaire au MFA activé avec une session ouverte : `UPDATE 1`, `UPDATE 1`, puis `mfa_enabled = f`, secret vide, 0 session active.

## 5. Tests automatisés (2026-12-08, après la revue finale)

`RUN_E2E=1 pnpm test:all` au commit `a5c79a5`, sur la base de développement (`infra/docker` : PostgreSQL, Redis, s3mock, Mailpit), API et worker lancés depuis `dist` sous `gopaas_sign_app` avec la même `DATA_ENCRYPTION_KEY` de développement, `THROTTLE_DISABLED=true` pour l'API (hors production), console Vite sur 127.0.0.1:5173 : **succès** (code 0).

| Suite | Résultat |
|---|---|
| vitest racine (`test:unit`) | 16 fichiers + 1 ignoré ; 62 passés, 6 ignorés (68) |
| `@gopaas-sign/api` | 27 fichiers ; 201 passés (dont rôles, idempotence sans secret, reprise de finalisation, preuve scellée une fois, remise en file webhook) ; aussi 200/200 avec `DATABASE_URL` = `gopaas_sign_app` et amorçage par `DATABASE_URL_OWNER` (mode CI) |
| `@gopaas-sign/web` | 4 fichiers ; 17 passés |
| `@gopaas-sign/api-client` | 4 passés |
| `test:simulation` | 4 fichiers ; 6 passés (codes OTP réels lus dans Mailpit) |
| `test:pentest` | 11 passés, 6 ignorés ; avec `RUN_SECURITY_DB_TESTS=1` et `DATABASE_URL` propriétaire : 17 passés |
| `test:e2e` (Playwright) | 6 passés, dont `portal-otp.spec.ts` (lien → OTP par email → **document affiché** → consentement → signature) |
| hors `test:all` | worker 31, `server-runtime` 31, `i18n` 2, `evidence-verify` 2 : tous passés |

CI (`.github/workflows/ci.yml`) : tests API sous `gopaas_sign_app` et job « live » (simulation + pentest contre API et worker sous `gopaas_sign_app`) ajoutés ; ⏳ première exécution sur GitHub.

## 6. Anomalies constatées

| | Anomalie | Impact | Lignes |
|---|---|---|---|
| A1 | ~~**Livraison des webhooks non branchée** : jobs mis en file sans URL ni secret, `WebhooksService.enqueueDelivery` jamais appelé, worker `skipped: no_url_in_job` ; secret stocké seulement en hash ; pas d'événement `request.completed` ; URL `http` refusée à l'enregistrement même pour un hôte autorisé~~ — **levée** (tâche 18) : livraisons `webhook_delivery`, secret chiffré (`DATA_ENCRYPTION_KEY`), `request.completed` émis, `http` accepté pour un hôte de `WEBHOOK_ALLOWED_INTERNAL_HOSTS` seulement. Preuve : §4.2 (4 événements reçus, HMAC vérifié par le SDK, `delivered` en une tentative). Réessai et identifiant d'événement stable : tests automatisés seulement (R08) | À revérifier en préproduction avec l'application GoPaaS réelle, dont un réessai (récepteur arrêté puis relancé) | R08, R12, L01 |
| A2 | ~~`GET /signature-requests/{id}/signed-document` absent (404)~~ — **levée** (tâche 17) : `200 application/pdf` + `X-Content-SHA256`, `409 REQUEST_NOT_COMPLETED` avant la fin. Preuve : §4.2 (`Client::downloadSignedPdf()`, SHA-256 = `manifest.final_sha256`) | — | R12, L01 |
| A3 | ~~`GET /signature-requests/{id}/evidence` répond 500 (sérialisation BigInt)~~ — **levée** (tâche 17). Preuve : §4.2 (`Client::downloadEvidence()` → 200, `status=completed`) et §4.3 (dossier vérifié à partir des seules sorties de l'API) | — | R06, R12, L01 |
| A4 | ~~Le portail accepte la signature sans OTP vérifié ; les jetons `/sign/<jeton>` figurent dans les journaux d'accès du proxy et du gateway~~ — **levée** (tâche 19) : OTP exigé (`403 OTP_REQUIRED`, saisie du code dans le portail), `/sign/<masque>` et `/api/v1/public/sessions/<masque>/…` dans les journaux du gateway et des vhosts d'exemple (vhost du serveur à mettre à jour, RUNBOOK §19) ; secret TOTP chiffré au repos (`DATA_ENCRYPTION_KEY`) | À revérifier en préproduction | R02 |
| A5 | Pile local-check : emails refusés par Mailpit (STARTTLS exigé en production) | Local-check seulement : pour la démo §4.2, invitation et code OTP lus dans les jobs `email` de Redis, OTP laissé exigé ; envoi réel à vérifier (E03) | E03 |
| A6 | ~~`Webhook::HEADER_SIGNATURE` / `HEADER_TIMESTAMP` du SDK PHP valent `X-Gopaas-Signature` / `X-Gopaas-Timestamp`~~ — **levée** (tâche 18) : constantes `X-Gopaas-Sign-Signature`, `X-Gopaas-Sign-Timestamp`, `X-Gopaas-Sign-Event-Id`, utilisées par le récepteur de la démo (§4.2) | — | R08 |
| A7 | ~~**Secrets en clair dans Redis** : les jobs BullMQ de la file `email` gardaient dans `data` le jeton brut du lien de signature, le code OTP et les liens d'activation de compte et de réinitialisation du mot de passe, y compris après l'envoi (`removeOnComplete: 1000`, `removeOnFail: 5000`, sans limite d'âge). C'est ce qui a permis à la démo §4.2 de signer sans Mailpit~~ — **levée** (revue finale) : (1) l'API scelle `otp`, `link` et `token` (AES-256-GCM, `DATA_ENCRYPTION_KEY`, champ `sealed`) avant la mise en file, seul le worker les rouvre ; (2) jobs `email` supprimés dès l'envoi (`removeOnComplete: true`), conservés au plus 1 h en échec (`removeOnFail: { age: 3600 }`). Preuve : `apps/api/test/queue-retention.spec.ts` (job réel dans Redis : ni code ni jeton dans `data`, `sealed` = `v1:…`, `removeOnComplete: true`), `apps/worker/test/email-job.spec.ts` (le worker rouvre et envoie le code), `packages/server-runtime/src/email-job-secrets.test.ts` (production sans clé : refus). La méthode de lecture dans Redis de la démo §4.2 ne fonctionne plus | Instances ayant tourné avant le correctif : purger Redis (RUNBOOK §19.8). Contrôle sur l'instance : E04 | R02 |

## 7. Verdict

**Recette locale terminée, recette sur l'instance réelle à faire.** Les critères vérifiables sur poste passent : isolation, concurrence, ordre, preuve vérifiable hors plateforme, charge, et la chaîne GoPaaS devis → signature (OTP exigé) → webhook signé reçu et vérifié → archivage du PDF signé et de la preuve par le SDK (A1–A3 levées, §4.2). A7 (secrets en clair dans Redis) levée par la revue finale (tests automatisés, §6). Revue finale (2026-12-08) corrigée et retestée sur poste (§5) : autorisation par rôle, document affiché au signataire (R14), invitation du signataire suivant et relances avec un lien valable, emails signataire traduits, preuve scellée une seule fois et complète, finalisation reprenable (`finalize-request`), réessais webhook sur ≈ 8 h 30 et `webhook-redeliver`, aucun secret dans le cache d'idempotence ni dans Redis. Restent la recette sur préproduction puis production (§§1–3 : envoi SMTP réel, application GoPaaS réelle sur le réseau interne, mobile, restauration complète, release GHCR) et les points du porteur. Le go / no-go se signe dans [`GATE-G5.md`](GATE-G5.md).
