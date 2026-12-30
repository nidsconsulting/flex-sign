# GoPaaS Sign — Sécurité & conformité

> Version 1.0 — 2026-11-01

## 1. Objectifs

- Isolation multi-tenant stricte (IDOR/BOLA = P0).
- Confidentialité des PDF et secrets.
- Intégrité des événements et des preuves.
- RGPD dès la conception.
- Pas de promesse eIDAS avancée/qualifiée sans conformité démontrée.

## 2. Modèle de menaces (prioritaire)

| Menace | Mesure |
|---|---|
| Accès cross-tenant | AuthZ objet + RLS + tests négatifs |
| Fuite S3 | Bucket privé, présignés courts, pas d’URL permanente |
| Clé API volée | Hash, scopes, rotation, rate limit, audit |
| Réutilisation lien signataire | Token hashé, TTL, révocation, single-use option |
| Brute force OTP | Tentatives limitées, cooldown, invalidation |
| PDF malveillant | Magic bytes, taille max, sandbox worker, pas d’exécution |
| SSRF webhooks | Allowlist DNS, block RFC1918/metadata, HTTPS only |
| XSS / CSRF | CSP, cookies Secure, CSRF tokens, sanitization |
| Course finalisation | Transaction + statut `finalizing` + contrainte unique |
| Altération audit | Append-only + chaînage hash + scellement manifeste |

## 3. Tenancy & autorisation

1. Résoudre l’organisation depuis la session ou la clé API (jamais depuis un body client non vérifié seul).
2. Chaque requête charge l’objet **et** vérifie `organization_id`.
3. Prisma : extension qui impose `organizationId` sur modèles tenant.
4. PostgreSQL RLS : filet de sécurité ; rôle DB non privilégié.
5. Pooling : `SET LOCAL` dans la transaction uniquement (pas de fuite de GUC entre clients).

### RBAC

| Rôle | Capacités principales |
|---|---|
| owner | Tout + transfert propriété + suppression org |
| admin | Membres, clés, webhooks, paramètres, MFA requis |
| member | Documents, modèles, demandes |
| viewer | Lecture seule |

MFA TOTP obligatoire pour `owner`/`admin` avant actions sensibles.

## 4. Authentification

- Mots de passe : argon2id, politique longueur ≥ 12.
- Sessions : rotation, révocation, liste appareils.
- OIDC productif : au branchement Hub (ADR-007) — PKCE, validation `iss`/`aud`/`nonce`, liaison compte ; pas bloquant MVP.
- Signataires : tokens ≥ 256 bits CSPRNG, hash SHA-256/blake3 en base ; hors shell Hub.
- Rate limiting : login, OTP, API keys (Redis).
- Écosystème : un login utilisateur pour tous les produits via shell Hub (ADR-008) ; clés API Sign conservées pour M2M.

## 5. Données & fichiers

- Chiffrement transit TLS 1.2+.
- Chiffrement repos S3 SSE ; secrets applicatifs via env/KMS.
- Logs sans secrets, sans OTP, sans tokens bruts ; IP hashées ou tronquées.
- Validation PDF : `%PDF` magic, pages max, javascript PDF strip/reject selon config.

## 6. Webhooks anti-SSRF

- URL HTTPS uniquement.
- Résolution DNS au moment de la delivery ; refus IP privées, loopback, link-local, metadata cloud (`169.254.169.254`).
- Taille réponse limitée ; timeout court.
- Secret HMAC rotatif.

## 7. Headers applicatifs

- `Content-Security-Policy`, `X-Content-Type-Options=nosniff`, `Referrer-Policy`, `Permissions-Policy`.
- HSTS en production.

## 8. RGPD

- Minimisation : pas de stockage inutile d’IP brutes longues durées.
- Base légale : contrat / intérêt légitime documenté + consentement signataire explicite.
- DPA sous-traitants (hébergeur, email, S3).
- Droits : export, effacement/anonymisation post-rétention.
- Registre des traitements (Phase 5).

## 9. eIDAS — langage produit

- MVP = **signature électronique simple** + preuves d’intégrité.
- Interdit marketing : « signature qualifiée », « PAdES conforme » sans POC/prod validés.
- Distinction UI : signature visuelle ≠ scellement cryptographique document.

## 10. Revue

Avant production (Gate G5) : pentest ou revue externe, backup/restore testé, incident response runbook.
