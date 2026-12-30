# ADR-003 — Auth locale + MFA + OIDC (couture)

- **Statut** : Accepté (partiellement amendé)
- **Date** : 2026-11-01
- **Amendement** : [ADR-007](ADR-007-identity-hub-oidc.md) reporte l’OIDC productif au Hub

## Contexte

Console multi-utilisateur ; grands comptes exigeront SSO via Hub ; signataires externes sans compte.

## Décision

1. Comptes locaux email/mot de passe (argon2id) — **chemin de production MVP**.
2. MFA TOTP obligatoire pour `owner`/`admin`.
3. Table `oidc_identity` multi-issuer **conservée** ; Authorization Code + PKCE **implémenté au branchement Hub** (plus « dès V1 Sign »).
4. Sessions cookie HttpOnly révocables + CSRF.
5. API keys org pour M2M (conservées après Hub).
6. Signataires : tokens invitation + OTP email optionnel — **pas** de comptes User ni Hub.

## Conséquences

- MVP Sign sans dépendance Keycloak / Hub.
- SSO multi-produits via shell Hub (ADR-008), pas via session cookie cross-domaine ad hoc.
- Parcours signataire découplé de l’IdP entreprise.
