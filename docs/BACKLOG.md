# GoPaaS Sign — Backlog découpé

> Issu de PLAN.md §14 — tâches réalisables

## P0 — MVP

| ID | Tâche | Phase | Critère de sortie |
|---|---|---|---|
| GS-001 | Monorepo pnpm/turbo, CI GitHub Actions, Docker Compose | 1 | `pnpm i && docker compose up` reproductible |
| GS-002 | Org, users, memberships, invitations, RBAC | 1 | Isolation + invitations testées |
| GS-003 | Prisma schema, migrations, RLS, tests cross-tenant | 1 | Tests négatifs OK |
| GS-004 | S3 client, import PDF, validation, hash | 1 | Accès privé + métadonnées |
| GS-003b | Auth locale + MFA admin (OIDC productif reporté Hub / ADR-007) | 1 | Login + MFA ; stubs OIDC OK |
| GS-005 | Templates + versions immuables | 2 | Snapshot publié |
| GS-006 | Designer PDF.js drag-and-drop | 2 | Champs multipage/rotation |
| GS-016a | packages/i18n 7 langues common/dashboard/designer | 2 | CI couverture clés |
| GS-007 | Demandes + machine à états + concurrence | 3 | Transitions idempotentes |
| GS-008 | Sessions publiques + OTP | 3 | Expiration/révocation |
| GS-009 | Portail signature mobile + consentement | 3 | Champs requis OK |
| GS-010 | Composition PDF final (VisualPdfSigningProvider) | 3 | Empreintes correctes |
| GS-012 | Workers email/OTP retries | 3 | Pas de doublons |
| GS-011 | Events chaînés + evidence package + seal | 4 | Vérif hors plateforme |
| GS-013 | OpenAPI + scopes + Idempotency-Key | 4 | Contrats stables |
| GS-014 | Webhooks HMAC + anti-SSRF + dédup | 4 | Replay manuel OK |
| GS-018 | SDK PHP + démo devis→archivage | 4 | Sync fiable |
| GS-015 | Console admin complète | 5 | Parcours autonome |
| GS-016b | i18n emails/signing/evidence/errors | 5 | 7 langues complètes |
| GS-017 | Sécu, E2E, charge, RGPD, backup | 5 | Recette §16 |

## P1

| ID | Tâche | Notes |
|---|---|---|
| GS-019 | POC PAdES EU DSS | Documenté Phase 0 ; décision prod séparée |
| GS-020 | Quotas / reporting avancé | Light en Phase 5 ; métriques stables ADR Hub |
| GS-023 | OIDC client Sign → issuer Hub | Après Hub MVP ; dual-login puis bascule |
| GS-024 | Endpoints `/internal/v1/tenants*` + auth service Hub | Contrat `docs/contracts/` |
| GS-025 | Montage UI Sign sous shell `hub.gopaas.net/sign` | ADR-008 ; API + `/s/*` inchangés |

## P2

| ID | Tâche |
|---|---|
| GS-021 | Paiement / facturation (domaine Hub, pas Sign) |
| GS-022 | White-label, instances dédiées, SSO entreprise via Hub |
