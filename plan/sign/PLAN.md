# GoPaaS Sign — PLAN.md

> Version 1.0 — 2026-11-01  
> Produit : `https://sign.gopaas.net`  
> Statut : plan initial à valider après audit et prototypes techniques  
> Propriétaire : NiDS Consulting

## 1. Mission

Construire **GoPaaS Sign**, une application SaaS autonome, API-first, de préparation et de signature électronique de documents. Elle sert directement des utilisateurs via une interface Web et des applications tierces, dont GoPaaS, via une API REST. Le produit est développé indépendamment de DocuSeal et de son code source.

**Principes non négociables** : application utilisable sans GoPaaS ; même logique métier pour Web et API ; multi-tenant strict ; preuves vérifiables ; sécurité et RGPD dès la conception ; sept langues dès la V1 ; indépendance des fournisseurs ; déploiement Docker ; absence de promesse de signature qualifiée sans infrastructure et prestataire conformes.

## 2. Périmètre MVP

### Inclus
- Création d'organisations, invitations et rôles (owner, admin, member, viewer), gestion des membres.
- Authentification sécurisée des utilisateurs, réinitialisation de mot de passe, MFA administrateurs ; SSO / shell Hub multi-produits ultérieur (Sign livrable sans Hub).
- Import PDF, prévisualisation, validation des fichiers et stockage privé.
- Modèles PDF versionnés et designer drag-and-drop multipage.
- Champs : signature, initiales, texte, nom, date, case à cocher ; requis/facultatif ; affectation au signataire.
- Demandes de signature à un ou plusieurs destinataires, ordre parallèle ou séquentiel.
- Invitations email, lien sécurisé, OTP email configurable, consentement explicite, signature mobile.
- États, relances, refus, annulation, expiration, historique et console de suivi.
- PDF final, journal d'audit, manifeste de preuves exportable et vérifiable.
- API REST versionnée, clés API par organisation, webhooks signés, idempotence, SDK PHP minimal pour GoPaaS.
- Sept langues : `fr`, `en`, `de`, `pt`, `it`, `es`, `el` (alias d'entrée `gr` → `el`).
- Administration SaaS, métriques et comptage d'usage (facturation automatique hors MVP).

### Exclus du MVP
- Signature qualifiée eIDAS ou certification propre ; vérification d'identité vidéo.
- Archivage électronique certifié et horodatage qualifié par défaut.
- Paiements, marketplace, facturation avancée, white-label complet, signature massive.
- Éditeur de documents bureautiques ; prise en charge de formats autres que PDF.

## 3. Stack cible et décisions à confirmer

| Couche | Choix initial | Notes |
|---|---|---|
| Web | React, TypeScript, Vite | Interface responsive, accessibilité WCAG 2.2 AA visée |
| API | NestJS, TypeScript | Monolithe modulaire, OpenAPI |
| Données | PostgreSQL (version supportée au déploiement) | RLS défense en profondeur, tests obligatoires |
| Accès données | Prisma, à valider avec RLS | Transactions et contexte tenant explicites |
| Jobs | Redis + BullMQ | Retries, backoff, DLQ, idempotence |
| Fichiers | S3 compatible (OVH) | Chiffrement, versioning, rétention, liens courts |
| PDF UI | PDF.js | Rendu multipage, rotations, CropBox |
| PDF composition | pdf-lib (prototype) | Ne suffit pas pour PAdES |
| Signature cryptographique | Prototype Java + EU DSS | Étudier PAdES, certificats, licence, exploitation |
| i18n | i18next/react-i18next + catalogues partagés | ICU/Intl pour dates et pluriels |
| Déploiement | Docker Compose puis orchestration si besoin | Reverse proxy, réseaux privés |
| Tests | Vitest/Jest, Playwright, tests API | Sécurité, concurrence, i18n, PDF |

**Décision d'architecture** : application centrale mutualisée, avec option future d'instance dédiée par client. Un seul backend métier pour console Web, portail public et API. Ne pas créer de microservices supplémentaires avant justification par la charge ou l'isolation.

## 4. Architecture logique

```text
GoPaaS CRM / RH ─── SDK PHP ──┐
Applications tierces ── REST ─┤
Console Web React ────────────┼──> NestJS API
Portail signataire ───────────┘      ├── Identity / RBAC / Tenancy
                                     ├── Documents / Templates / Fields
                                     ├── Requests / Recipients / Sessions
                                     ├── Evidence / Audit / Verification
                                     ├── API Credentials / Webhooks / Usage
                                     ├── PostgreSQL (métadonnées)
                                     ├── S3 privé (PDF et preuves)
                                     └── Redis / BullMQ ── Workers
                                                            ├── Email / OTP
                                                            ├── PDF finalization
                                                            ├── Evidence sealing
                                                            └── Webhook delivery
                                           [Service DSS/PAdES optionnel après POC]
```

Les signataires externes ne doivent pas disposer d'un compte GoPaaS. Les documents restent accessibles via autorisation serveur, jamais par URL S3 permanente.

## 5. Structure du monorepo

```text
gopaas-sign/
├── apps/
│   ├── web/                    # console, designer, portail signataire
│   ├── api/                    # NestJS REST et modules métier
│   └── worker/                 # jobs BullMQ
├── services/
│   └── pdf-signing/            # POC Java/DSS ; activable si validé
├── packages/
│   ├── contracts/              # DTO, schémas de validation, types
│   ├── api-client/             # SDK TypeScript
│   ├── i18n/                   # fr/en/de/pt/it/es/el
│   └── ui/                     # composants partagés
├── integrations/
│   └── gopaas-php-sdk/         # client REST PHP indépendant
├── prisma/
├── infra/
│   ├── docker/
│   └── migrations/
├── tests/
│   ├── integration/
│   ├── security/
│   ├── e2e/
│   └── fixtures/
└── docs/
    ├── PLAN.md
    ├── ARCHITECTURE.md
    ├── DATABASE.md
    ├── API.md
    ├── SECURITY.md
    ├── EVIDENCE.md
    ├── I18N.md
    └── ADR/
```

## 6. MCD / entités cibles

| Entité | Champs clés (indicatifs) | Règles |
|---|---|---|
| `organization` | id, name, default_locale, status | Tenant logique |
| `user` | id, email, password_hash, preferred_locale | Identité globale ; membres multi-organisations possibles |
| `membership` | organization_id, user_id, role | Permissions par organisation |
| `api_credential` | id, organization_id, key_hash, scopes, expires_at | Secret affiché une seule fois ; rotation |
| `document` | id, organization_id, object_key, sha256, mime, size | Objet privé immuable après envoi |
| `template` | id, organization_id, name, current_version | Conteneur logique |
| `template_version` | id, template_id, version, document_id | Immuable après publication |
| `template_field` | id, template_version_id, page, x, y, width, height, type, role | Coordonnées normalisées + rotation |
| `signature_request` | id, organization_id, external_ref, status, expires_at, locale | Machine à états explicite |
| `request_document` | id, request_id, source_document_id, final_document_id | Snapshot figé |
| `recipient` | id, request_id, name, email, locale, order, status | Rôles, ordre, consentement |
| `recipient_session` | id, recipient_id, token_hash, expires_at, revoked_at | Token brut jamais stocké |
| `request_field` | id, request_document_id, recipient_id, geometry, value_ref | Champs figés à l'envoi |
| `signature_event` | id, organization_id, request_id, recipient_id, type, occurred_at, metadata | Append-only, ordre et intégrité |
| `evidence_package` | id, request_id, manifest_object_key, manifest_sha256, seal_ref | Export vérifiable |
| `webhook_endpoint` | id, organization_id, url, secret_ref, enabled | URL validée ; anti-SSRF |
| `webhook_delivery` | id, event_id, endpoint_id, attempts, status | At-least-once + déduplication |
| `usage_record` | id, organization_id, metric, quantity, period | Comptage idempotent |

**Contraintes** : UUID/identifiants opaques ; index `(organization_id, id)` sur entités tenant ; unicité des références d'idempotence par organisation ; FK et politiques d'accès ; timestamps UTC ; soft-delete uniquement si compatible avec les exigences de preuve. Documenter la conservation et la suppression.

## 7. Machine à états

```text
draft -> ready -> sent -> in_progress -> finalizing -> completed
   \       \       \          \
    \       \       +-----------> declined | expired | cancelled
     +-------+-------------------> cancelled
finalizing -> finalization_failed -> finalizing (retry contrôlé)
```

Toute transition est validée côté serveur, transactionnelle, auditée et idempotente. `completed`, `declined`, `expired`, `cancelled` sont terminaux. Une demande envoyée référence une version immuable du document et des champs. Les signataires séquentiels ne peuvent agir avant leur tour.

## 8. API REST V1

Base : `https://sign.gopaas.net/api/v1`

| Méthode | Route | Fonction |
|---|---|---|
| POST | `/documents` | Import PDF |
| GET | `/documents/{id}` | Métadonnées document |
| POST | `/templates` | Créer modèle |
| POST | `/templates/{id}/versions` | Publier une version |
| GET | `/templates` | Lister modèles |
| POST | `/signature-requests` | Créer demande |
| POST | `/signature-requests/{id}/send` | Envoyer |
| GET | `/signature-requests/{id}` | Lire statut et signataires |
| POST | `/signature-requests/{id}/cancel` | Annuler |
| POST | `/signature-requests/{id}/remind` | Relancer |
| GET | `/signature-requests/{id}/signed-document` | Télécharger PDF final |
| GET | `/signature-requests/{id}/evidence` | Télécharger dossier de preuve |
| POST | `/webhook-endpoints` | Enregistrer destination vérifiée |
| GET | `/usage` | Usage et quotas |
| POST | `/public/sessions` | Échanger un jeton d'invitation contre une session restreinte |
| POST | `/public/sessions/{id}/complete` | Consentement + signature |

- Authentification API : clé serveur à scopes, hashée en base ; prévoir OAuth2 client credentials si besoin futur.
- Authentification Web : cookies `HttpOnly`, `Secure`, `SameSite` adaptés, CSRF, sessions révocables.
- `Idempotency-Key` obligatoire sur créations/envois/finalisations.
- Erreurs structurées : `code`, `message`, `request_id`, `details` ; `code` indépendant de la langue.
- Pagination, filtrage et OpenAPI ; `external_reference` pour rattachement à une affaire GoPaaS.
- Webhooks : événements `request.sent`, `recipient.viewed`, `recipient.completed`, `request.completed`, `request.declined`, `request.expired`, `request.cancelled` ; HMAC, timestamp, ID événement, retry exponentiel, replay manuel.
- Les URLs de callbacks sont pré-enregistrées et validées ; interdiction des cibles privées ou métadonnées cloud.

## 9. Interfaces utilisateur

### Console Web (utilisateur authentifié)
1. Connexion, choix d'organisation et profil/langue.
2. Dashboard : à préparer, en attente, terminés, refusés, expirés.
3. Documents : import, aperçu, recherche, téléchargement selon droits.
4. Modèles : création, versionnement, duplication, archivage.
5. Designer PDF : pages, zoom, champs drag-and-drop, rôles signataires, validation.
6. Nouvelle demande : PDF/modèle, destinataires, ordre, langue, échéance, message.
7. Fiche demande : progression, timeline, relances, annulation, PDF, preuves.
8. Administration : membres, rôles, clés API, webhooks, quotas, paramètres.

### Portail signataire public
- Invitation avec jeton aléatoire fort et durée limitée ; OTP optionnel selon politique.
- Prévisualisation PDF, navigation entre champs requis, choix langue, consentement explicite.
- Signature visuelle par dessin, saisie ou image ; conserver la distinction avec signature cryptographique.
- Finalisation explicite, confirmation, téléchargement si autorisé.
- Mobile-first, clavier et accessibilité ; éviter toute dépendance à GoPaaS.

## 10. Internationalisation — exigence V1 bloquante

Langues : français `fr`, anglais `en`, allemand `de`, portugais `pt`, italien `it`, espagnol `es`, grec `el` ; accepter `gr` comme alias d'entrée, stocker `el`.

- Catalogues JSON versionnés pour `common`, `dashboard`, `designer`, `signing`, `emails`, `errors`, `evidence`.
- Aucun libellé utilisateur codé en dur ; clés stables et tests de couverture pour les sept langues.
- Préférences distinctes : organisation, utilisateur, destinataire ; priorité : choix explicite du destinataire, préférence utilisateur si applicable, défaut organisation, `fr`.
- Chaque destinataire d'une même demande peut recevoir emails et parcours dans une langue différente.
- Contenu du PDF original non traduit automatiquement ; consentement conservé avec texte exact, langue et version.
- Dates/nombres via `Intl`, fuseaux horaires explicites, dates persistées en UTC.
- Emails, OTP, notifications, erreurs, UI, portail public et mentions de preuve localisés.
- Prévoir revue humaine des formulations juridiques traduites ; pas de traduction automatique silencieuse des clauses.

## 11. Sécurité et conformité

### Menaces prioritaires
- Accès horizontal entre tenants (IDOR/BOLA), fuite S3, clés API compromises.
- Réutilisation de liens signataires, brute force OTP, usurpation de destinataire.
- PDF malveillants, fichiers surdimensionnés, XSS, SSRF webhooks, injection.
- Altération des événements, falsification de PDF, courses concurrentes de finalisation.

### Mesures
- Autorisation par organisation et objet sur chaque requête ; RLS PostgreSQL en défense supplémentaire. Contexte tenant fixé au niveau transaction et rôle DB non privilégié ; tests contre fuite de contexte via pool.
- RBAC, scopes API, rate limits, MFA administrateur, rotation secrets, journaux sans secrets.
- Analyse et limites des PDF, isolation des traitements, stockage privé chiffré, antivirus et validation MIME/contenu.
- TLS, CSP, cookies sécurisés, protections CSRF/XSS, sauvegardes testées.
- Journal d'audit append-only avec mécanisme de scellement / chaînage, export et vérification indépendants.
- Politique RGPD : minimisation des IP et métadonnées, information, base légale, DPA, rétention, droits des personnes et sous-traitants.
- Analyse de risques et revue juridique avant commercialisation ; eIDAS : ne pas présenter une signature simple comme avancée ou qualifiée sans démonstration de conformité.

## 12. Dossier de preuve

Chaque demande terminée produit un export contenant :
1. PDF source exact et empreinte SHA-256.
2. PDF final exact et empreinte SHA-256.
3. Manifeste JSON canonique : identifiants, versions, dates UTC, signataires, méthode d'authentification, texte/version du consentement, empreintes et événements.
4. Journal chronologique des événements, avec éléments techniques proportionnés et justifiés.
5. Scellement cryptographique du manifeste, certificat/clé de vérification et instructions de vérification.
6. Résultat des contrôles d'intégrité et références des éléments externes (horodatage/certificat si disponibles).

Le PDF avec image de signature **n'est pas**, à lui seul, une signature numérique PAdES. Un prototype distinct doit vérifier l'ajout et la validation de signatures PDF cryptographiques avec DSS ou alternative appropriée. Définir la gestion des clés (KMS/HSM selon risques), la révocation et la conservation avant la production.

## 13. Intégration GoPaaS

- SDK PHP : `uploadDocument`, `createSignatureRequest`, `send`, `getStatus`, `downloadSignedPdf`, `downloadEvidence`, `cancel`.
- GoPaaS conserve une référence métier (`external_reference`, type d'objet, ID interne) sans donner accès à sa base au service Sign.
- Webhook HMAC reçu par GoPaaS, vérification de signature/timestamp, déduplication, puis automatisation métier (mise à jour affaire, archivage, notification).
- Erreurs réseau : retries contrôlés et réconciliation périodique des statuts ; aucune hypothèse de livraison exactement une fois.
- L'application Web Sign et les appels API d'une organisation voient les mêmes demandes, selon les permissions.

## 14. Backlog priorisé

| ID | Priorité | Livrable | Critère de sortie |
|---|---|---|---|
| GS-001 | P0 | Initialisation monorepo, CI, Docker | Installation reproductible, tests CI |
| GS-002 | P0 | Organisations, utilisateurs, RBAC | Isolation et invitations testées |
| GS-003 | P0 | PostgreSQL, migrations, RLS | Tests négatifs cross-tenant |
| GS-004 | P0 | S3 et import PDF | Validation, chiffrement, accès privé |
| GS-005 | P0 | Modèles et versions | Snapshot immuable |
| GS-006 | P0 | Designer PDF | Champs fiables multipages/rotations |
| GS-007 | P0 | Demandes et machine à états | Transitions et concurrence testées |
| GS-008 | P0 | Sessions publiques et OTP | Expiration, révocation, limites |
| GS-009 | P0 | Parcours de signature mobile | Consentement et champs obligatoires |
| GS-010 | P0 | Composition PDF final | Rendu correct, empreintes |
| GS-011 | P0 | Événements et preuves | Export vérifiable indépendamment |
| GS-012 | P0 | Emails et workers | Retries et absence de doublons |
| GS-013 | P0 | API REST / OpenAPI | Contrats, scopes, idempotence |
| GS-014 | P0 | Webhooks | HMAC, retries, déduplication |
| GS-015 | P0 | Console et administration | Parcours complet autonome |
| GS-016 | P0 | 7 langues | Couverture UI/email/portail/preuves |
| GS-017 | P0 | Sécurité, RGPD, E2E, charge | Recette et revue sécurité validées |
| GS-018 | P0 | SDK PHP GoPaaS | Démo devis → signature → archivage |
| GS-019 | P1 | PAdES avec DSS | POC validé + décision de production |
| GS-020 | P1 | Quotas et reporting avancé | Comptage auditable |
| GS-021 | P2 | Paiement et facturation | À cadrer |
| GS-022 | P2 | SSO, white-label, instances dédiées | À cadrer |

## 15. Phases et jalons

**Phase 0 — Cadrage et prototypes (S1–S2)**  
Architecture, ADR, licences, POC PDF multipage et PAdES, menace, modèle de preuve, choix stockage. **Gate G0 :** faisabilité et exigences de conformité acceptées.

**Phase 1 — Fondations SaaS (S3–S5)**  
Monorepo, Docker, CI, PostgreSQL, tenancy/RBAC, utilisateurs, API keys, stockage S3. **Gate G1 :** tests d'isolation réussis.

**Phase 2 — Documents et designer (S6–S9)**  
Import PDF, modèles, champs, UI, versions, internationalisation intégrée. **Gate G2 :** préparation d'un document multipage en sept langues.

**Phase 3 — Parcours de signature (S10–S13)**  
Demandes, signataires, portail, OTP, emails, machine à états, finalisation. **Gate G3 :** parcours complet mobile et multi-signataires.

**Phase 4 — Preuves, API et GoPaaS (S14–S17)**  
Audit, export de preuves, webhooks, OpenAPI, SDK PHP, démo intégrée. **Gate G4 :** PDF et preuves vérifiables ; synchronisation fiable.

**Phase 5 — Durcissement et pilote (S18–S20)**  
Tests sécurité, concurrence, charge, accessibilité, RGPD, sauvegarde/restauration, pilote clients. **Gate G5 :** validation go/no-go production.

**Estimation indicative : 20 semaines calendaires** pour une petite équipe dédiée avec parallélisation, à réviser après POC. Les signatures PAdES et qualifications réglementaires avancées peuvent nécessiter un chantier séparé.

## 16. Critères de recette bloquants

- [ ] Aucun accès inter-tenant, y compris via API, stockage, webhooks et exports.
- [ ] Aucun jeton expiré/révoqué ne permet une signature ; OTP limité en tentatives.
- [ ] Champs PDF exacts sur documents multipages, redimensionnés et tournés.
- [ ] Ordre des signataires respecté et consentement explicite enregistré.
- [ ] Une demande ne peut être finalisée deux fois, même en concurrence.
- [ ] PDF source/final et dossier de preuve vérifiables hors plateforme.
- [ ] Aucun PDF finalisé ne peut être altéré par l'API.
- [ ] Webhooks signés, rejouables, dédupliqués et résistants aux SSRF.
- [ ] Sept langues complètes pour Web, portail, emails et messages.
- [ ] Parcours complet sur mobile et navigation clavier.
- [ ] Restauration de sauvegarde et procédures d'incident testées.
- [ ] Démonstration GoPaaS : devis → signature → webhook → archivage.
- [ ] Revue juridique, politique de preuve et RGPD approuvées avant production.

## 17. Instructions à Cursor / Claude Code

**Rôle** : architecte principal TypeScript/NestJS/React/PostgreSQL spécialisé SaaS multi-tenant et signature électronique.

1. Lire entièrement ce `PLAN.md` avant de modifier le dépôt.
2. **Première exécution : phase 0 seulement.** Examiner le dépôt et produire `ARCHITECTURE.md`, `DATABASE.md`, `API.md`, `SECURITY.md`, `EVIDENCE.md`, `I18N.md`, les ADR et un backlog découpé en tâches réalisables.
3. Ne pas supposer qu'un composant existe ; inspecter réellement le code. Ne pas importer de code DocuSeal.
4. Vérifier la licence et la maintenance de chaque dépendance avant adoption ; documenter les arbitrages.
5. Soumettre les choix structurants (ORM/RLS, PDF, DSS, stockage, preuve, authentification) avant implémentation.
6. Implémenter verticalement par petits incréments, avec migrations, tests et documentation.
7. Appliquer la sécurité et les sept langues à chaque fonctionnalité, pas en fin de projet.
8. Après chaque incrément, exécuter les tests, lister les fichiers modifiés, les risques et les critères de recette atteints.
9. Mettre à jour ce plan et le backlog à chaque jalon ; ne jamais cocher un critère sans preuve de test.
10. Ne pas annoncer une conformité eIDAS avancée/qualifiée sans validation juridique et technique.

### Prompt de démarrage à coller dans Cursor

```text
Lis PLAN.md en entier. Tu es l'architecte principal du projet GoPaaS Sign.
Réalise uniquement la Phase 0 : audit du dépôt, propositions d'architecture,
MCD PostgreSQL, contrats API, modèle de sécurité multi-tenant, stratégie i18n
pour fr/en/de/pt/it/es/el, analyse des bibliothèques PDF et du service DSS,
modèle de dossier de preuve, risques et ADR. Crée les documents de conception
listés dans PLAN.md. Ne développe aucune fonctionnalité métier avant mon accord.
Signale clairement toutes les hypothèses et décisions à valider.
```

## 18. Questions ouvertes / décisions

**Décidées (2026-11-01)** — voir `docs/architecture/HUB_INTEGRATION.md`, ADR-007, ADR-008 :
1. Auth MVP Sign : comptes locaux + MFA ; OIDC = branchement Hub (pas bloquant go-live).
2. Écosystème : un shell Web Hub unique multi-produits ; Sign API + portail `/s` autonomes.
3. `organization.id` Sign = tenant de données stable pour Hub.

**Encore ouvertes**
1. Signature simple : catégories de documents et exigences probatoires cibles.
2. PAdES : scellement plateforme, signature individuelle, ou les deux ?
3. Politique de rétention et localisation des données par client/secteur.
4. Volume cible : demandes/jour, taille PDF, utilisateurs et signataires simultanés.
5. Limites de consommation org (avant entitlements Hub).
6. Politique d'envoi email, délivrabilité, OTP et personnalisation de marque.
7. Niveau d'accessibilité et exigences particulières des grands comptes.

---

**Règle de pilotage :** la sécurité multi-tenant, la fiabilité documentaire, les preuves et les sept langues sont des conditions de sortie du MVP, pas des options.
