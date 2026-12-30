# Gate G0 — Faisabilité et conception

**Date** : 2026-11-01  
**Statut** : Livré — exécution Phase 1+ autorisée par validation du plan d’exécution (auth OIDC + PAdES hors MVP actés).

## Livrables

- [x] [`ARCHITECTURE.md`](ARCHITECTURE.md)
- [x] [`DATABASE.md`](DATABASE.md)
- [x] [`API.md`](API.md)
- [x] [`SECURITY.md`](SECURITY.md)
- [x] [`EVIDENCE.md`](EVIDENCE.md)
- [x] [`I18N.md`](I18N.md)
- [x] ADR-001 … ADR-006
- [x] [`BACKLOG.md`](BACKLOG.md)
- [x] POC PAdES + verify-evidence documentés

## Décisions actées

- Auth MVP : locale + MFA admin ; OIDC productif reporté Hub ([ADR-007](ADR/ADR-007-identity-hub-oidc.md))
- Shell futur : un seul site Hub multi-produits ([ADR-008](ADR/ADR-008-hub-shell-multi-product.md)) ; Sign non bloqué
- Tenant : `organization.id` Sign = futur `external_tenant_id` Hub ([HUB_INTEGRATION.md](architecture/HUB_INTEGRATION.md))
- Preuve MVP : simple + manifeste scellé
- PAdES : POC only via `PdfSigningProvider`
- Prisma + RLS ; PDF.js + pdf-lib ; S3 OVH

## Suite

Phase 1 — Fondations SaaS (GS-001…004, GS-003b sans OIDC productif).
