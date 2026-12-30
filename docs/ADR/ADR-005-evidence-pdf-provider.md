# ADR-005 — Preuve MVP + PdfSigningProvider

- **Statut** : Accepté
- **Date** : 2026-11-01

## Contexte

Besoin commercial rapide de signature simple fiable, tout en préparant PAdES pour grands comptes.

## Décision

- MVP : signature visuelle + audit chaîné + SHA-256 + manifeste scellé (Ed25519).
- Interface `PdfSigningProvider` : `composeVisual` (MVP), `sealPades`/`verify` optionnels.
- PAdES / EU DSS hors MVP ; POC dans `services/pdf-signing/` et `docs/poc/pades-dss.md`.
- Langage produit : ne jamais présenter le MVP comme signature avancée/qualifiée.

## Conséquences

- Livraison MVP non bloquée par HSM/DSS.
- Migration future vers DSS sans réécrire le workflow demandes.
- Revue juridique requise avant claims marketing.
