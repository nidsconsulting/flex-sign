# GoPaaS Sign ↔ Hub — intégration

> Version 1.0 — 2026-11-01  
> Statut : décisions actées pour Sign MVP + trajectoire Hub multi-produits  
> Références : [`PLAN - GoPaaS Hub.md`](../../PLAN%20-%20GoPaaS%20Hub.md), [ADR-007](../ADR/ADR-007-identity-hub-oidc.md), [ADR-008](../ADR/ADR-008-hub-shell-multi-product.md)

## 1. Vision actée

GoPaaS Hub est le **socle commercial et d’identité** d’un portefeuille de produits (Sign, Docs, Forms, Flow, Insight, Agents…).  
Les utilisateurs se connectent à **un seul site Web** (shell Hub) qui expose toutes les applications activées.  
Chaque produit reste une **API autonome**, avec base métier, déploiement et preuves isolés.

| Couche | Rôle | Propriétaire |
|---|---|---|
| Shell Web unique | Login, org switcher, catalogue, billing, navigation produits | Hub |
| API produit | Métier, RBAC produit, webhooks métier, preuves | Chaque app (Sign, …) |
| IdP OIDC | Identité fédérée, MFA entreprise | Hub (Keycloak ou équivalent) |
| Portail public Sign | Signature sans compte Hub | Sign (hors shell) |

**Règle absolue :** Sign se livre et se vend **sans Hub**. Hub s’accroche ensuite sans casser l’API Sign ni le SDK PHP.

## 2. Décisions verrouillées

### D1 — Un site, plusieurs produits
- Domaine console cible : `https://hub.gopaas.net` (alias marketing possible `app.gopaas.net`).
- Navigation : `/sign`, `/docs`, `/forms`, … sous le même shell React Hub.
- Pendant le MVP Sign : console autonome sur `https://sign.gopaas.net` ; modules UI conçus pour être **remontés** dans le shell Hub sans réécriture métier.
- APIs produits restent sur des hosts dédiés (`sign.gopaas.net/api/v1`, futurs `docs.gopaas.net/api/v1`, …) pour isolation et cycles de vie indépendants.

### D2 — Portail signataire hors Hub
- Les destinataires externes n’ont **pas** de compte Hub.
- URLs publiques : `https://sign.gopaas.net/s/...` (ou équivalent).
- Aucune dépendance OIDC Hub sur ce parcours.

### D3 — Identité Sign MVP
- Production Sign : **comptes locaux** + MFA obligatoire `owner`/`admin`.
- Table `oidc_identity` déjà présente : couture pour Hub, **pas** prérequis go-live.
- Après Hub : Hub IdP = issuer primaire ; comptes locaux migrés ou liés ; pas de partage de mot de passe entre produits.

### D4 — Trois identifiants, mapping stable
| Identifiant | Signification | Quand |
|---|---|---|
| `user.id` (Sign) | Identité applicative Sign | Dès MVP |
| `organization.id` (Sign) | **Tenant de données Sign** = futur `app_tenant.external_tenant_id` | Dès MVP — **ne pas renommer** |
| `organization.id` (Hub) | Tenant commercial Hub | Hub only |
| `sub` OIDC Hub | Subject IdP | Post-Hub |

Jamais utiliser un ID Hub comme clé S3, RLS ou preuve Sign.

### D5 — RBAC produit ≠ entitlements facturés
- Sign autorise via rôles `owner|admin|member|viewer`.
- Hub facture via plans / entitlements / quotas.
- Une panne Hub ne doit pas bloquer la lecture des demandes déjà créées ; le rejet « quota dépassé » n’apparaît qu’après branchement entitlements (post-Hub).

### D6 — Clés API Sign conservées
- M2M GoPaaS / intégrateurs : clés `gsk_…` par organisation Sign.
- OAuth2 client credentials Hub s’**ajoute** plus tard ; il ne remplace pas les clés Sign au go-live.

### D7 — Usage mesurable dès Sign
Métriques stables (noms figés) :
- `signature_requests`
- `documents_uploaded`
- `emails_sent`
- (plus tard) `storage_bytes`, `api_calls`, `recipients_invited`

Comptage local dans `usage_record`. Push vers Hub (`POST /v1/internal/usage-events`) uniquement quand Hub existe.

## 3. Architecture cible (post-Hub)

```text
Navigateur
   │
   ▼
hub.gopaas.net  (shell React unique)
   ├── /           home org, catalogue, billing
   ├── /sign/*     UI Sign (module monté)
   ├── /docs/*     …
   └── auth        OIDC → IdP Hub
          │
          │ JWT / session Hub
          ▼
   ┌──────────────────────────────────────┐
   │ sign.gopaas.net/api/v1               │
   │ docs.… /api/v1  (futurs)             │
   │ Bases PostgreSQL séparées            │
   └──────────────────────────────────────┘

sign.gopaas.net/s/*   portail public (sans Hub)
```

Provisionnement (Hub → Sign), service-to-service :
1. Hub crée `subscription` + `app_tenant`.
2. Hub appelle Sign `POST /internal/v1/tenants` (idempotent) → reçoit `external_tenant_id` = `organization.id` Sign.
3. Hub synchronise entitlements / statut.
4. Sign remonte usage (push) ou Hub lit `GET /usage` (pull) — pull d’abord, push ensuite.

## 4. Contrat d’intégration Sign (interfaces futures)

À implémenter **après** stabilisation API métier Sign (fin Phase 4), pas avant go-live MVP.

| Endpoint Sign (interne) | Rôle |
|---|---|
| `POST /internal/v1/tenants` | Provisionnement / reprise idempotente |
| `PATCH /internal/v1/tenants/{id}` | Statut abonnement, entitlements miroir optionnelle |
| `POST /internal/v1/tenants/{id}/members:sync` | Sync memberships depuis Hub (option) |
| `GET /internal/v1/health` | Healthcheck |
| `POST /internal/v1/tenants/{id}/export` | Export / suppression RGPD |

Auth : mTLS ou Bearer service Hub (HMAC + audience), jamais exposé public.

Manifest produit (statique jusqu’à Hub) : voir [`docs/contracts/sign.product-manifest.json`](../contracts/sign.product-manifest.json).  
OpenAPI contrat : [`docs/contracts/hub-integration.openapi.yaml`](../contracts/hub-integration.openapi.yaml).

## 5. Ce que Sign fait maintenant (coutures uniquement)

| Action | Statut |
|---|---|
| Consolider auth locale + MFA | P0 |
| Garder `oidc_identity` + `password_hash` nullable | Fait (schéma) |
| Traiter `organization.id` comme `sign_tenant_id` stable | Décision actée |
| Séparer permission métier et quota dans le code | À respecter (pas de `if (plan)`) |
| Noms de métriques stables | Actés §2 D7 |
| Stabiliser `/api/v1` + SDK PHP | P0 Sign |
| Documenter migration auth locale → Hub OIDC | ADR-007 |
| UI console en modules réutilisables (pas de shell Hub) | Contrainte design Phase 2–5 |

## 6. Ce que Sign ne fait pas avant Hub

- Keycloak / IdP Hub en production Sign
- Endpoints internes de provisionnement (sauf stub documenté)
- Facturation, PSP, TVA, rôle `billing`
- Remplacement des clés API par OAuth Hub
- Routage des preuves / audit Sign via Hub
- Attendre Docs/Forms pour figer l’API Sign

## 7. Plan de migration (Sign live → Hub)

1. **T0** — Sign en prod autonome (`sign.gopaas.net`).
2. **T1** — Hub MVP : IdP + orgs + catalogue ; Sign toujours login local.
3. **T2** — Activer OIDC Sign vers issuer Hub ; lier `oidc_identity` ; dual-login temporaire.
4. **T3** — Provisionnement automatique à l’activation catalogue ; `app_tenant` → `organization.id`.
5. **T4** — Monter UI Sign sous `hub.gopaas.net/sign` ; `sign.gopaas.net` console redirige vers Hub ; API + `/s/*` restent.
6. **T5** — Entitlements + usage push ; désactiver création d’org « sauvage » côté Sign (sauf admin).
7. **T6** — MFA/local password optionnels selon politique Hub ; grands comptes SSO entreprise via Hub.

Fenêtre de révocation d’accès Hub → Sign : cible ≤ 5 minutes (job + cache entitlements court) — à calibrer au branchement.

## 8. Tests de sécurité multi-tenant (contrat)

Obligatoires Sign dès maintenant (déjà amorcés) :
- Lecture cross-tenant → 0 rows / HTTP 404
- Worker avec mauvais `organizationId` → échec
- Clé API org A n’atteint pas org B

À ajouter au branchement Hub :
- JWT Hub audience Sign refusée sur autre produit
- Provisionnement répété sans doublon d’`organization`
- Révocation subscription → refus écritures métier (lectures selon politique)

## 9. Décisions bloquantes restantes (Hub, pas Sign)

- Keycloak auto-hébergé vs managé
- PSP / devise / TVA
- Priorité 2ᵉ produit (Forms vs Docs)
- Régions de données par tenant

Pour Sign, les questions d’identité V1 et de tenant sont **closes** (voir ADR-007 / ADR-008).
