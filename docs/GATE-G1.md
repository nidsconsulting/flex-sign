# Gate G1 — Fondations SaaS (Phase 1)

**Critère PLAN.md :** tests d’isolation réussis.  
**Périmètre :** monorepo, Docker, CI, PostgreSQL, tenancy/RBAC, utilisateurs, API keys, stockage S3.

## Checklist

| Critère | Statut | Notes |
|---|---|---|
| Monorepo pnpm/turbo + apps api/worker + packages | ✅ Done | Structure `apps/*`, `packages/*`, `integrations/*` ; `package.json` racine |
| CI GitHub Actions | ✅ Done | `.github/workflows/ci.yml` |
| Docker Compose Postgres/Redis/MinIO/Mailpit | ✅ Done | `infra/docker/docker-compose.yml` + services api/web/worker |
| Schéma Prisma + migrations + seed | ✅ Done | `prisma/` (RLS documentée DATABASE.md) |
| Organisations, memberships, rôles RBAC | ✅ Done | Modules `tenancy` / `identity` |
| Auth locale + MFA admin + OIDC stub | ✅ Done | `identity.service.ts` (argon2, otplib, jose) |
| API keys hashées par organisation | ✅ Done | Garde `api-key-auth.guard.ts` |
| Stockage S3 compatible (client + bucket privé) | ✅ Done | `s3-storage.service.ts` + MinIO local |
| Import PDF + hash SHA-256 | ✅ Done | Module `documents` |
| Tests d’isolation cross-tenant (DB) | ⏳ Pending | `tests/security/cross-tenant.test.ts` — contrat documenté ; skip sans `RUN_SECURITY_DB_TESTS=1` |
| Preuve RLS négative automatisée en CI | ⏳ Pending | À brancher sur Postgres de CI |

## Verdict

**Partiel** — fondations code en place ; **gate G1 non franchi** tant que les tests RLS DB ne passent pas en CI.
