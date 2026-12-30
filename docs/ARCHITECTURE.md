# GoPaaS Sign — Architecture

> Version 1.0 — 2026-11-01  
> Statut : Phase 0 (Gate G0)  
> Référence : [`PLAN.md`](../PLAN.md)

## 1. Objectif

Application SaaS mutualisée, API-first, multi-tenant, pour la préparation et la signature électronique simple de documents PDF. Un seul backend métier sert la console Web, le portail signataire public et l’API REST (intégrations dont GoPaaS).

## 2. Vue d’ensemble

```text
GoPaaS / apps tierces ── SDK PHP / REST ──┐
Console Web (React) ──────────────────────┤
Portail signataire public ────────────────┼──> NestJS API (apps/api)
                                          │      ├── Identity / RBAC / Tenancy / OIDC
                                          │      ├── Documents / Templates / Fields
                                          │      ├── Requests / Recipients / Sessions
                                          │      ├── Evidence / Audit / Verification
                                          │      ├── API Credentials / Webhooks / Usage
                                          │      ├── PostgreSQL + RLS
                                          │      ├── S3 privé (PDF, preuves)
                                          │      └── Redis / BullMQ → apps/worker
                                          │             ├── Email / OTP
                                          │             ├── PDF finalization (PdfSigningProvider)
                                          │             ├── Evidence sealing
                                          │             └── Webhook delivery
                                          └── [services/pdf-signing DSS — POC, hors chemin MVP]
```

## 3. Monorepo

| Chemin | Rôle |
|---|---|
| `apps/web` | Console authentifiée + designer + portail public (React, Vite, TypeScript) |
| `apps/api` | NestJS REST `/api/v1`, OpenAPI, auth session/OIDC/API key |
| `apps/worker` | Consommateurs BullMQ |
| `packages/contracts` | DTO Zod/OpenAPI partagés, enums d’état, types |
| `packages/api-client` | SDK TypeScript |
| `packages/i18n` | Catalogues JSON fr/en/de/pt/it/es/el |
| `packages/ui` | Composants partagés (design system léger) |
| `integrations/gopaas-php-sdk` | Client REST PHP autonome |
| `prisma/` | Schéma, migrations, scripts RLS |
| `services/pdf-signing/` | POC Java + EU DSS (non requis MVP) |
| `infra/docker/` | Compose local / images |
| `tests/` | integration, security, e2e, fixtures |
| `docs/` | Conception, ADR, backlog |

Gestionnaire de paquets : **pnpm** + **Turborepo** (pipelines `build`, `test`, `lint`, `typecheck`).

## 4. Modules NestJS (apps/api)

Monolithe modulaire, frontières strictes :

- `IdentityModule` — users, sessions, MFA, OIDC, password reset
- `TenancyModule` — organisation, membership, contexte tenant
- `DocumentsModule` — import PDF, métadonnées, accès S3 signé court
- `TemplatesModule` — modèles, versions immuables, champs
- `RequestsModule` — signature_request, machine à états, recipients
- `PublicSigningModule` — sessions publiques, OTP, consentement, complete
- `EvidenceModule` — événements, manifeste, scellement, export
- `WebhooksModule` — endpoints, delivery, anti-SSRF
- `UsageModule` — compteurs idempotents
- `AdminModule` — métriques SaaS (ops)

Chaque module expose des use-cases applicatifs ; l’accès DB passe par Prisma avec `SET LOCAL app.organization_id` (ou équivalent) dans la transaction.

## 5. Authentification

### 5.1 Utilisateurs console (comptes)

- Email + mot de passe (argon2id), reset par token à usage unique.
- MFA TOTP **obligatoire** pour rôles `owner` et `admin`.
- Sessions serveur : cookie `HttpOnly`, `Secure`, `SameSite=Lax` (ou `Strict` si same-site), CSRF double-submit ou token synchronizer.
- Sessions révocables (table `session`), rotation à privilege elevation.

### 5.2 OIDC (post-Hub — ADR-007)

- MVP Sign : auth locale uniquement ; stubs OIDC et table `oidc_identity` prêts.
- Après Hub : issuer primaire = IdP Hub ; Authorization Code + PKCE ; liaison `sub` + `issuer`.
- Multi-issuer possible (Entra ID via Hub) ; pas de partage de session cookie cross-domaine ad hoc.
- Un seul login utilisateur pour tous les produits = shell Hub (ADR-008).

### 5.3 API machine

- Clés API par organisation : préfixe visible + secret affiché une fois ; stocké en hash (argon2/blake3).
- Scopes : `documents:read|write`, `templates:*`, `requests:*`, `webhooks:*`, `usage:read`.
- Header `Authorization: Bearer gsk_…` ou `X-Api-Key`.

### 5.4 Signataires externes

- **Aucun compte utilisateur**.
- Invitation : jeton aléatoire ≥ 256 bits, stocké hashé (`recipient_session.token_hash`).
- OTP email exigé avant toute action du signataire, sauf politique d'organisation contraire (`settings.otp_required = false`).
- Session publique courte durée, scopes limités à la demande/destinataire.

## 6. PdfSigningProvider

Abstraction injectable :

```ts
interface PdfSigningProvider {
  composeVisual(input: VisualComposeInput): Promise<ComposedPdf>;
  sealPades?(input: PadesSealInput): Promise<SealedPdf>; // hors MVP
  verify?(input: VerifyInput): Promise<VerifyResult>;     // hors MVP
}
```

- MVP : `VisualPdfSigningProvider` (pdf-lib) — overlay signatures/initiales/texte + hash SHA-256.
- Futur : `DssPdfSigningProvider` appelant `services/pdf-signing`.
- Les workers ne dépendent jamais directement de DSS.

## 7. Jobs (apps/worker)

Files BullMQ (Redis) :

| Queue | Jobs | Idempotence |
|---|---|---|
| `email` | invitation, OTP, relance, comptes (activation, réinitialisation, invitation de membre) | `jobId` = événement/destinataire ; secrets scellés (`DATA_ENCRYPTION_KEY`), job supprimé après envoi |
| `webhook` | deliver | `delivery_<deliveryId>` + dédup par `id` d'événement ; 10 tentatives sur ≈ 8 h 30 |

La finalisation (PDF signé, passage à `completed`, scellement de la preuve) n'est pas un job : l'API l'exécute de façon synchrone à la dernière signature, idempotente et rejouable (verrou de ligne sur la demande ; rejeu de `complete` ou CLI `finalize-request`, RUNBOOK §20). Les anciennes files `pdf` / `evidence` ont été supprimées (2026-12-08).

## 8. Stockage fichiers

- S3 compatible (OVH prod, MinIO local).
- Clés : `org/{organizationId}/documents/{documentId}/{sha256}.pdf`
- Bucket privé ; pas d’ACL public ; URLs présignées TTL court (minutes).
- Chiffrement côté serveur (SSE-S3/SSE-KMS selon offre) ; versioning activé.
- Antivirus / validation MIME + magic bytes + limites taille (ex. 25 Mo MVP).

## 9. i18n

Package `packages/i18n` partagé Web + emails (templates) + messages d’erreur API (`code` stable, `message` localisé côté client). Voir [`I18N.md`](I18N.md).

## 10. Déploiement

- Docker Compose : `web`, `api`, `worker`, `postgres`, `redis`, `minio`, `mailpit` (dev).
- Reverse proxy TLS (Caddy/Traefik) en staging/prod.
- Réseaux privés : DB/Redis/S3 non exposés.
- Objectif prod MVP : `https://sign.gopaas.net` (console + API + portail `/s/*`).
- Cible écosystème : console authentifiée sous shell unique `https://hub.gopaas.net/sign` ; API et portail public restent sur `sign.gopaas.net`. Voir [`architecture/HUB_INTEGRATION.md`](architecture/HUB_INTEGRATION.md), ADR-007, ADR-008.

## 11. Hypothèses Phase 0 (défauts)

| Sujet | Défaut proposé |
|---|---|
| Volume | ~1k demandes/jour, PDF ≤ 25 Mo, 100 signataires concurrents |
| Email | SMTP générique (Mailgun/SES/OVH) via worker ; pas de white-label HTML avancé MVP |
| Rétention | 24 mois preuves/PDF final ; configurable org plus tard |
| Localisation data | UE (OVH) |
| Accessibilité | WCAG 2.2 AA visée |

## 12. Hors MVP

PAdES/DSS production, signature qualifiée, archivage certifié, facturation Hub, shell multi-produits Hub, white-label complet, microservices additionnels.
