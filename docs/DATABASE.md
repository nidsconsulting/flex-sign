# GoPaaS Sign — Modèle de données

> Version 1.0 — 2026-11-01  
> Stack : PostgreSQL + Prisma + RLS

## 1. Principes

- UUID v7 (ou v4) opaques côté API.
- Toute entité tenant porte `organization_id` ; index composite `(organization_id, id)`.
- Timestamps UTC (`timestamptz`).
- Soft-delete **interdit** sur artefacts de preuve (`signature_event`, `evidence_package`, documents finalisés). Soft-delete possible sur `template` (archivage) et memberships.
- Unicité des clés d’idempotence : `(organization_id, idempotency_key)`.
- Append-only pour `signature_event`.

## 2. Entités

### organization
| Colonne | Type | Notes |
|---|---|---|
| id | uuid PK | **Tenant de données Sign** ; futur `app_tenant.external_tenant_id` Hub — ne pas renommer |
| name | text | |
| default_locale | text | `fr` défaut |
| status | enum | `active`, `suspended` |
| settings | jsonb | OTP requis, rétention, etc. ; pas d’entitlements Hub ici |
| created_at / updated_at | timestamptz | |

### user
| Colonne | Type | Notes |
|---|---|---|
| id | uuid PK | Identité globale |
| email | citext unique | |
| password_hash | text nullable | null si OIDC-only |
| preferred_locale | text | |
| mfa_secret_encrypted | text nullable | |
| mfa_enabled | boolean | |
| created_at / updated_at | timestamptz | |

### oidc_identity
| Colonne | Type | Notes |
|---|---|---|
| id | uuid PK | |
| user_id | uuid FK | |
| issuer | text | |
| subject | text | |
| email | text | |
| UNIQUE(issuer, subject) | | |

### membership
| Colonne | Type | Notes |
|---|---|---|
| id | uuid PK | |
| organization_id | uuid FK | |
| user_id | uuid FK | |
| role | enum | `owner`, `admin`, `member`, `viewer` |
| UNIQUE(organization_id, user_id) | | |

### session
| Colonne | Type | Notes |
|---|---|---|
| id | uuid PK | |
| user_id | uuid FK | |
| token_hash | text | |
| expires_at | timestamptz | |
| revoked_at | timestamptz nullable | |
| user_agent / ip_hash | text | minimisation RGPD |

### api_credential
| Colonne | Type | Notes |
|---|---|---|
| id | uuid PK | |
| organization_id | uuid FK | |
| name | text | |
| key_prefix | text | affichage |
| key_hash | text | |
| scopes | text[] | |
| expires_at / revoked_at | timestamptz nullable | |

### document
| Colonne | Type | Notes |
|---|---|---|
| id | uuid PK | |
| organization_id | uuid FK | |
| object_key | text | S3 |
| sha256 | char(64) | |
| mime | text | `application/pdf` |
| size_bytes | bigint | |
| original_filename | text | |
| status | enum | `uploaded`, `validated`, `rejected` |
| immutable | boolean | true après envoi demande |

### template / template_version / template_field
- `template` : conteneur (`name`, `current_version`, `archived_at`).
- `template_version` : immuable après publication (`version` int, `document_id`, `published_at`).
- `template_field` : `page`, `x`, `y`, `width`, `height` normalisés 0–1, `rotation`, `type` (`signature`, `initials`, `text`, `name`, `date`, `checkbox`), `required`, `role_key`, `label_i18n_key`.

### signature_request
| Colonne | Type | Notes |
|---|---|---|
| id | uuid PK | |
| organization_id | uuid FK | |
| external_reference | text nullable | affaire GoPaaS |
| status | enum | voir machine à états |
| ordering | enum | `parallel`, `sequential` |
| locale | text | défaut org |
| expires_at | timestamptz | |
| message | text | |
| created_by | uuid | user ou api credential |

États : `draft`, `ready`, `sent`, `in_progress`, `finalizing`, `completed`, `declined`, `expired`, `cancelled`, `finalization_failed`.

### request_document / request_field / recipient / recipient_session
- Snapshot figé à l’envoi.
- `recipient` : name, email, locale, `order_index`, status, consentement (texte, version, occurred_at).
- `recipient_session` : `token_hash`, expires, revoked ; **jamais** le token brut.
- `request_field` : geometry + `recipient_id` + `value_ref` (objet S3 ou inline hashé).

### signature_event
Append-only : `type`, `occurred_at`, `actor_type`, `metadata` (jsonb minimisé), `prev_hash`, `event_hash` (chaînage).

### evidence_package
`manifest_object_key`, `manifest_sha256`, `seal_alg`, `seal_ref`, `created_at`.

### webhook_endpoint / webhook_delivery
URL validée, `secret_ref`, enabled ; deliveries avec attempts/status/`event_id` unique par endpoint.

### usage_record
`(organization_id, metric, period_start)` + quantity ; incrément idempotent.

### idempotency_record
`(organization_id, key)` → `response_hash`, `created_at`, TTL.

## 3. RLS PostgreSQL

1. Rôle DB applicatif non superuser : `gopaas_sign_app`.
2. Variable de session : `SET LOCAL app.current_organization_id = '<uuid>'`.
3. Policies du type :

```sql
CREATE POLICY tenant_isolation ON document
  USING (organization_id = NULLIF(current_setting('app.current_organization_id', true), '')::uuid);
```

4. Tables globales (`user`, `oidc_identity`) : pas de RLS org ; accès via jointure membership contrôlée applicativement.
5. Workers : même mécanisme, organisation lue depuis le job payload puis `SET LOCAL` (`apps/worker/src/db.ts` → `withOrganization`).
6. Tests obligatoires : tentative lecture cross-tenant → 0 rows / 404.
7. Recherches « avant authentification » (organisation encore inconnue : clé API, jeton/session du portail signataire, memberships de l'utilisateur de la session) : fonctions `SECURITY DEFINER` de `prisma/sql/auth-lookups.sql` (`auth_api_credential_candidates`, `auth_recipient_session_by_token_hash`, `auth_recipient_session_by_id`, `auth_memberships_for_user`), `EXECUTE` réservé à `gopaas_sign_app`. Elles ne renvoient que l'organisation et les colonnes utiles à la décision d'accès ; la suite passe par `withOrganization`. Le propriétaire des fonctions doit contourner la RLS (superutilisateur ou `BYPASSRLS`).
8. Ordre d'application (rôle propriétaire) : `prisma migrate deploy` → `rls.sql` → `auth-lookups.sql` → `ALTER ROLE gopaas_sign_app PASSWORD …` (dev : `scripts/apply-rls.ps1`).

## 4. Prisma

- Schéma unique `prisma/schema.prisma`.
- Middleware / extension : refuse les queries tenant sans `organizationId` explicite.
- Transactions interactives pour transitions d’état + événements.
- Policies RLS en SQL brut, hors migrations Prisma : `prisma/sql/rls.sql` (puis `prisma/sql/auth-lookups.sql`).

## 5. Conservation / suppression

- Demande `completed` : PDF source/final + evidence conservés selon rétention org (défaut 24 mois).
- Droit à l’effacement : anonymisation des PII destinataires possibles après expiration rétention ; **ne pas** casser l’intégrité du manifeste (remplacement par tokens anonymes + note légale).
- Documenter procédure dans runbooks Phase 5.
