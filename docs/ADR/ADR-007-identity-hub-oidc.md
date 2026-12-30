# ADR-007 — Identité Sign locale maintenant, OIDC Hub plus tard

- **Statut** : Accepté
- **Date** : 2026-11-01
- **Amende** : [ADR-003](ADR-003-auth-local-oidc.md)

## Contexte

ADR-003 prévoyait OIDC dès la V1 Sign. Le plan Hub impose une identité fédérée multi-produits (un IdP, un shell). Exiger Keycloak / OIDC Hub avant le go-live Sign retarderait Sign et couplerait deux chantiers.

## Décision

1. **MVP Sign (production)** : email + mot de passe (argon2id) + MFA TOTP obligatoire pour `owner`/`admin` ; sessions cookie révocables.
2. **OIDC** : schéma `oidc_identity` et stubs conservés ; implémentation productive **reportée** au branchement Hub (issuer Hub = primaire).
3. **Signataires** : inchangé — tokens invitation, pas de compte User / Hub.
4. **Migration** : `password_hash` reste nullable ; liaison `issuer`+`sub` Hub → `user.id` Sign sans fusion des bases ; dual-login temporaire puis bascule shell Hub.
5. **GS-003b** scindé : login/MFA = P0 ; callback OIDC opérationnel = P1 / chantier Hub.

## Conséquences

- Sign livrable sans Hub ni Keycloak.
- Compatible écosystème multi-produits : Hub devient *un* issuer, pas le runtime d’auth Sign dès le jour 1.
- Complexité SSO reportée au moment où le shell unique existe réellement.
- ADR-003 reste valide pour MFA, sessions, clés API et parcours signataire ; sa clause « OIDC dès V1 » est remplacée par le présent ADR.
