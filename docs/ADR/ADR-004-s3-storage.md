# ADR-004 — Stockage S3 compatible (OVH)

- **Statut** : Accepté
- **Date** : 2026-11-01

## Contexte

PDF et preuves doivent rester privés, versionnés, chiffrés au repos, accessibles via autorisation serveur.

## Décision

- S3 API compatible : OVH Object Storage en prod, MinIO en local.
- Objets privés ; URLs présignées TTL court.
- Clés préfixées par `organization_id` ; SHA-256 du contenu en métadonnée DB.
- Pas d’URL S3 permanente exposée aux clients.

## Conséquences

- Indépendance fournisseur (S3 API).
- Antivirus/validation avant put.
- Coût et lifecycle (rétention) à configurer Phase 5.
