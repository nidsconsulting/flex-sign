# Rapport de tests — GoPaaS Sign

Date : 2026-11-02

## Suites

| Suite | Commande | Focus |
|---|---|---|
| Unitaires | `pnpm test:unit` | packages + api/web |
| Simulation API | `pnpm test:simulation` | auth, PDF, séquentiel, evidence |
| Pentest / IDOR | `pnpm test:pentest` | cross-tenant API |
| RLS Postgres | `$env:RUN_SECURITY_DB_TESTS=1; pnpm test:rls` | rôle app |
| E2E Playwright | `pnpm test:e2e` | auth + a11y smoke |

## Simulations métier

- `pdf-signing-flow` — upload→send→complete → **completed** + concurrence
- `sequential-signers` — 2e signataire **403** jusqu’au tour
- `evidence-export` — export + `verifyEvidencePackage` (seal Ed25519)

## Correctifs associés

- Finalize sync (overlay PDF + S3 signed + evidence)
- `invitation_tokens` au send ; invitations séquentielles (1er seulement)
- Bucket S3 auto ; clé `PLATFORM_ED25519_PRIVATE_KEY`
- Workers PDF/evidence/email réels

## Prod

Connecter l’API avec `gopaas_sign_app` (non-superuser) après `scripts/apply-rls.ps1`.
