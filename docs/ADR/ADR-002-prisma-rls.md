# ADR-002 — Prisma + RLS PostgreSQL

- **Statut** : Accepté
- **Date** : 2026-11-01

## Contexte

Multi-tenant strict ; risque IDOR. Besoin d’ORM productif et d’une défense DB.

## Décision

- Prisma pour le schéma, migrations et accès typé.
- RLS PostgreSQL activé sur toutes les tables tenant avec `app.current_organization_id`.
- Extension Prisma refusant les requêtes tenant sans `organizationId`.
- `SET LOCAL` uniquement dans les transactions.

## Conséquences

- Double contrôle app + DB.
- Migrations RLS en SQL manuel à maintenir.
- Tests négatifs cross-tenant obligatoires (Gate G1).
- Alternative écartée pour MVP : ORM raw + RLS only, ou schema-per-tenant.
