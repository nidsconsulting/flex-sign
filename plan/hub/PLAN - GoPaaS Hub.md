# GoPaaS Hub — PLAN.md

Version: 0.2 — 2026-11-01
Statut: décisions structurantes actées avec Sign (shell unique + auth différée) ; détail Hub à valider avant développement Hub.

## 1. Vision
Construire un Hub SaaS multi-tenant permettant à des clients GoPaaS et à des clients tiers d'activer et d'utiliser des applications indépendantes (Sign, Docs, Forms, Flow, Insight, Agents), avec identité, organisation, catalogue et facturation mutualisés.

**Expérience Web :** un **seul site** (`hub.gopaas.net`) regroupe la connexion, les organisations, le catalogue, la facturation et la navigation vers tous les produits (`/sign`, `/docs`, …). Chaque produit conserve une API et une base métier autonomes. Les parcours publics (ex. signature destinataire) restent hors shell.

## 2. Principes non négociables
- API-first et OpenAPI versionné pour chaque application.
- Chaque produit peut fonctionner sans GoPaaS CRM/ERP.
- Isolation forte par tenant, autorisations contrôlées côté serveur.
- Identité fédérée via OIDC; aucun partage de mot de passe entre produits.
- Applications autonomes: bases métier, déploiements et cycles de vie indépendants.
- Internationalisation fr/en/de/pt/it/es/el dès V1; BCP 47.
- Audit, sécurité, RGPD et observabilité dès le socle.
- Aucun couplage direct entre les bases des applications.

## 3. Architecture cible (hypothèses)
- Frontend Hub: React + TypeScript.
- API Hub: NestJS + PostgreSQL.
- Fournisseur d'identité: Keycloak, à confirmer par prototype OIDC.
- Redis/BullMQ pour jobs, retries et provisionnement asynchrone.
- API REST/OpenAPI 3.1; webhooks HMAC avec idempotence, retry et journal.
- Docker, hébergement EU, reverse proxy; déploiement indépendant des apps.
- Billing: registre interne de plans/entitlements/usage; PSP à sélectionner.
- API Gateway: évaluer besoin réel; ne pas en faire un prérequis au MVP.

## 4. Domaines fonctionnels
### Identity
SSO OIDC, MFA admin, sessions, récupération compte, politique sécurité; clients tiers via OAuth2.
### Organizations
Organisation, membership, invitations, rôles owner/admin/billing/member, changement d'organisation, audit.
### Catalog
Catalogue applications, fiches produit, plans, activation, provisionnement et désactivation.
### Subscriptions
Abonnement par organisation et application, droits (entitlements), quotas, période d'essai, statut et renouvellement.
### Billing
Relevés de consommation, factures consolidées, paiements, TVA, gestion des incidents de paiement; définir le périmètre fiscal et PSP.
### Developer
Applications clientes, OAuth scopes, clés de service, documentation, sandbox, webhooks, rotation des secrets.
### Admin
Supervision des tenants et provisionnements, logs d'audit, support contrôlé et traçable.

## 5. Modèle de données conceptuel
- user (identité externalisée; local profile lié au subject OIDC)
- organization (id, name, status, locale, billing_country)
- organization_member (organization_id, user_id, role, status)
- invitation (organization_id, email, role, expires_at, status)
- application (id, slug, name, api_base_url, provisioning_mode, status)
- plan (id, application_id, code, currency, interval, version)
- subscription (id, organization_id, application_id, plan_id, status, dates)
- entitlement (subscription_id, feature_key, limit_value)
- app_tenant (organization_id, application_id, external_tenant_id, status)
- usage_event (id, organization_id, application_id, metric, quantity, event_time, idempotency_key)
- invoice / invoice_line / payment_reference (sans stockage de carte)
- oauth_client / webhook_endpoint / webhook_delivery
- audit_event / provisioning_job
Prévoir contraintes d'unicité, soft delete raisonné, horodatage UTC et index tenant.

## 6. API V1 (proposition)
- GET /v1/me
- GET /v1/organizations; POST /v1/organizations
- GET /v1/organizations/{orgId}/members; POST /v1/organizations/{orgId}/invitations
- GET /v1/apps; GET /v1/apps/{slug}
- POST /v1/organizations/{orgId}/subscriptions
- GET /v1/organizations/{orgId}/subscriptions
- GET /v1/organizations/{orgId}/entitlements
- POST /v1/internal/provisioning/callbacks (authentification service)
- POST /v1/internal/usage-events (authentification service, idempotence)
- GET /v1/organizations/{orgId}/invoices
- CRUD /v1/organizations/{orgId}/webhooks
Tous les endpoints soumis à contrôles RBAC/tenant, pagination, validation, rate limits et traçabilité.

## 7. Contrat d'intégration applicatif
Chaque application fournit :
1. Un client OIDC et une vérification des JWT (issuer/audience/expiry).
2. Un endpoint de provisionnement tenant, idempotent.
3. Un endpoint de synchronisation des droits et du statut d'abonnement.
4. Un endpoint de remontée d'usage ou un mécanisme push vers Hub.
5. Des événements webhook signés et versionnés.
6. Un healthcheck et une politique de suppression/export des données.
7. Un manifest produit: slug, version, scopes, capabilities, plans, locales.

## 8. GoPaaS Sign — exigences immédiates (actées)
- Conserver l'application SaaS autonome et son API publique — **Sign se livre sans Hub**.
- `organization.id` Sign = `sign_tenant_id` / `app_tenant.external_tenant_id` ; ne pas fusionner avec l'org Hub.
- Auth Sign MVP : locale + MFA ; migration OIDC Hub documentée (ADR-007 dans le dépôt Sign).
- UI Sign MVP sur `sign.gopaas.net` ; montage ultérieur sous `hub.gopaas.net/sign` (ADR-008).
- Distinguer permissions métier Sign des entitlements facturés par Hub.
- Usage metering : métriques stables (`signature_requests`, `documents_uploaded`, `emails_sent`, …).
- Webhooks signés et rejouables ; journal de preuve et audit propres à Sign.
- Contrats : `docs/architecture/HUB_INTEGRATION.md`, `docs/contracts/*` dans le dépôt Sign.

## 9. Phases et livrables
### Phase 0 — Décisions / architecture (1 à 2 semaines indicatives)
- ADR identité OIDC et tenancy; threat model; schéma des contrats API.
- Prototype SSO Hub -> Sign et création d'organisation.
- Décider PSP, fiscalité, hébergement et stratégie de migration.
### Phase 1 — MVP Hub (4 à 6 semaines indicatives)
- Identity, organisations, membres, catalogue, activation Sign, provisionnement et audit.
- Console utilisateur et console administrateur minimales.
- Tests E2E et documentation OpenAPI.
### Phase 2 — Commercialisation (3 à 5 semaines indicatives)
- Plans, entitlements, metering, facturation, portail développeur initial.
- Tests incidents paiement, quota et reprise sur erreur.
### Phase 3 — Deuxième application (4 à 8 semaines indicatives)
- Intégrer Forms ou Docs via le contrat générique sans modifier le cœur Hub.
- Valider la véritable indépendance des produits.
Estimations indicatives, à ajuster selon équipe et existant.

## 10. Backlog MVP priorisé
P0: auth OIDC, tenant isolation, organization CRUD, membership/invitations, Sign manifest, tenant provisioning, subscription activation, entitlement lookup, audit events, i18n, E2E.
P1: usage metering, billing/PSP, notifications, developer portal, webhook delivery, admin support.
P2: marketplace publique, multi-org avancé, marque blanche, bundles, analytics cross-app.

## 11. Critères de recette
- Un nouvel utilisateur crée une organisation et active Sign sans CRM.
- Un utilisateur d'une autre organisation ne peut lire ni modifier aucune donnée tenant.
- Un membre invité se connecte à Hub et Sign sans nouvelle authentification.
- Les appels de provisionnement répétés ne créent pas de doublons.
- Une panne temporaire de Sign produit un job réessayable et visible.
- La révocation d'accès est propagée et appliquée selon une fenêtre documentée.
- Une application tierce utilise les API documentées avec des scopes limités.
- Le deuxième produit s'intègre sans changement structurel au Hub.

## 12. Questions ouvertes
- ~~Identité V1 de Sign~~ → **locale + MFA** ; OIDC au branchement Hub.
- ~~Un site vs multi-consoles~~ → **shell unique** Hub multi-produits.
- Keycloak auto-hébergé ou fournisseur managé ?
- PSP (Stripe, autre), devise(s), TVA et facturation B2B internationale ?
- Hébergement et régions de données par tenant ?
- Politique de rétention et export des documents Sign ?
- Modèle de prix: par siège, par usage, forfait, bundles ?
- Priorité du deuxième produit: Forms ou Docs ?

## 13. Première mission Cursor / Claude Code
1. Auditer le dépôt existant GoPaaS Sign sans modifier le code.
2. Produire `docs/architecture/HUB_INTEGRATION.md` et des ADR sur identité, tenancy, entitlements.
3. Proposer les modifications minimales à Sign pour compatibilité future Hub.
4. Générer un OpenAPI du contrat d'intégration, un schéma SQL conceptuel et une suite de tests de sécurité multi-tenant.
5. Soumettre un plan de migration et une liste de décisions bloquantes avant implémentation.
Ne pas implémenter ni remplacer l'authentification existante sans validation.
