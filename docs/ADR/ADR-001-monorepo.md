# ADR-001 — Monorepo pnpm + Turborepo

- **Statut** : Accepté
- **Date** : 2026-11-01

## Contexte

GoPaaS Sign nécessite une API NestJS, une app React, des workers, des contrats partagés, i18n et un SDK PHP.

## Décision

Monorepo unique `gopaas-sign` avec pnpm workspaces et Turborepo. Packages partagés TypeScript ; SDK PHP isolé sous `integrations/`.

## Conséquences

- Versions alignées, CI unique, refactors cross-cutting facilités.
- SDK PHP hors graphe TS (composer séparé).
- Pas de microservices avant besoin mesuré.
