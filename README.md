# GoPaaS Sign

Signature électronique multi-tenant, API-first — console Web, portail signataire et API REST.

## Documentation

Toute la conception (architecture, modèle de données, API, sécurité, i18n, ADR) se trouve dans [`docs/`](./docs/).

- [Architecture](./docs/ARCHITECTURE.md)
- [Base de données](./docs/DATABASE.md)
- [API](./docs/API.md)
- [Sécurité](./docs/SECURITY.md)
- [Internationalisation](./docs/I18N.md)

## Démarrage rapide

```powershell
pnpm install
cp .env.example .env
docker compose -f infra/docker/docker-compose.yml up -d
pnpm db:generate
pnpm dev
```

Prérequis : Node 20+ (voir `.nvmrc`), pnpm 9+.

## Monorepo

| Chemin | Rôle |
|---|---|
| `apps/web` | Console, designer PDF, portail signataire |
| `apps/api` | NestJS REST `/api/v1` |
| `apps/worker` | Jobs BullMQ (email, PDF, evidence, webhooks) |
| `packages/*` | contracts, i18n, ui, api-client, evidence-verify |
| `prisma/` | Schéma Prisma + migrations + RLS |
| `infra/docker/` | Postgres, Redis, MinIO, Mailpit, images |
| `integrations/gopaas-php-sdk` | SDK PHP GoPaaS |
| `services/pdf-signing` | POC PAdES / EU DSS (hors MVP) |
| `docs/` | Conception, ADR, gates, runbook |

Statut détaillé : [`docs/STATUS.md`](./docs/STATUS.md).
