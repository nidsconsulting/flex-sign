# GoPaaS Sign — API REST V1

> Base : `https://sign.gopaas.net/api/v1`  
> Format : JSON UTF-8  
> OpenAPI générée depuis NestJS (`/api/v1/openapi.json`)

## 1. Authentification

| Contexte | Mécanisme |
|---|---|
| Console Web | Cookie session + CSRF |
| API serveur | Bearer clé API (`gsk_…`) |
| Portail public | Session issue de `POST /public/sessions` |

Header recommandé API : `Authorization: Bearer <key>`  
Header idempotence (créations/envois/finalisations) : `Idempotency-Key: <uuid-or-opaque>` — **obligatoire**.

Aucun secret n'est conservé dans le cache d'idempotence : un rejeu avec la même clé renvoie la réponse d'origine **sans** `invitation_tokens` (`POST …/send`) ; `POST /webhook-endpoints` et `POST /webhook-endpoints/{id}/rotate-secret` (secret `whsec_…`) ne sont pas mis en cache et sont exécutés à chaque appel (un rejeu de `rotate-secret` fait une nouvelle rotation).

## 2. Erreurs

```json
{
  "code": "REQUEST_NOT_FOUND",
  "message": "Signature request not found",
  "request_id": "req_…",
  "details": {}
}
```

- `code` stable, indépendant de la langue.
- `message` anglais technique ; UI localise via catalogues `errors`.
- HTTP : 400 validation, 401 auth, 403 forbidden/tenant, 404, 409 conflit d’état, 429 rate limit, 500.

## 3. Routes authentifiées (org)

### Documents
| Méthode | Route | Scope | Description |
|---|---|---|---|
| POST | `/documents` | `documents:write` | Multipart PDF → métadonnées |
| GET | `/documents/{id}` | `documents:read` | Métadonnées |
| GET | `/documents/{id}/content` | `documents:read` | Redirect/URL présignée courte |
| GET | `/documents/{id}/file` | `documents:read` | PDF source (`application/pdf`, `Cache-Control: no-store`), lu par l'API — utilisé par le designer de la console |

### Templates
| Méthode | Route | Scope |
|---|---|---|
| POST | `/templates` | `templates:write` |
| GET | `/templates` | `templates:read` |
| GET | `/templates/{id}` | `templates:read` |
| POST | `/templates/{id}/versions` | `templates:write` |
| GET | `/templates/{id}/versions/{version}` | `templates:read` |

**Placement des champs.** `POST /templates/{id}/versions` publie une version immuable : le PDF (`document_id`, qui doit appartenir à l'organisation, sinon `404 DOCUMENT_NOT_FOUND`) et ses champs. Coordonnées normalisées 0..1 par rapport à la page, origine en haut à gauche ; `page` commence à 1 ; un champ doit tenir dans sa page (`400 FIELD_OUT_OF_PAGE`).

```json
{
  "document_id": "…",
  "fields": [
    { "page": 2, "x": 0.6, "y": 0.82, "width": 0.3, "height": 0.07,
      "type": "signature", "required": true, "role_key": "signer" }
  ]
}
```

`type` : `signature`, `initials`, `text`, `name`, `date`, `checkbox`. `role_key` (`^[a-z][a-z0-9_]{0,31}$`, par ex. `signer`, `signer_2`) : à la création d'une demande avec `template_version_id`, chaque champ est attribué au destinataire de même `role_key` (à défaut, au premier destinataire). À la finalisation, la signature dessinée est apposée dans le rectangle du champ ; sans aucun champ, seule une mention « Signed electronically » est ajoutée en bas de la page 1.

> Note : les scopes des clés API sont actuellement réservés et non appliqués ; la colonne « Scope » indique le scope prévu, aucune route ne le vérifie aujourd'hui (toute clé valide d'une organisation accède aux ressources de cette organisation, sous les restrictions de rôle ci-dessous).

**Rôles (session).** Le rôle appliqué est celui de la membership du contexte d'organisation (`X-Organization-Id`).

| Opération | owner | admin | member | viewer | clé API `gsk_…` |
|---|---|---|---|---|---|
| Lectures (`GET`) | ✔ | ✔ | ✔ | ✔ | ✔ |
| Demandes : créer, envoyer, annuler, relancer ; documents : importer ; modèles : créer, publier une version ; export de preuve | ✔ | ✔ | ✔ | `403 INSUFFICIENT_ROLE` | ✔ |
| Points d'accès webhook : enregistrer, supprimer, changer le secret | ✔ | ✔ | `403` | `403` | ✔ |
| Inviter un membre (`POST /organizations/invitations`) | ✔ | ✔ (sauf rôle `owner`) | `403` | `403` | `403 API_KEY_NOT_ALLOWED` |

Seul un owner accorde le rôle `owner` ou modifie la membership d'un owner (sinon `403 ROLE_ASSIGNMENT_FORBIDDEN`) ; le dernier owner actif ne peut pas être rétrogradé (`409 LAST_OWNER`).

### Signature requests
| Méthode | Route | Scope |
|---|---|---|
| POST | `/signature-requests` | `requests:write` |
| GET | `/signature-requests` | `requests:read` |
| GET | `/signature-requests/{id}` | `requests:read` |
| POST | `/signature-requests/{id}/send` | `requests:write` |
| POST | `/signature-requests/{id}/cancel` | `requests:write` |
| POST | `/signature-requests/{id}/remind` | `requests:write` |
| GET | `/signature-requests/{id}/signed-document` | `requests:read` |
| GET | `/signature-requests/{id}/evidence` | `requests:read` |

- `POST /signature-requests/{id}/send` : invite par email tous les destinataires (parallèle) ou le premier (séquentiel) ; en séquentiel, chaque suivant reçoit son email quand son tour vient. La réponse contient `invitation_tokens` (jeton brut de chaque lien, rendu une fois). Un jeton est **remplacé** (l'ancien lien cesse de fonctionner, une session portail déjà ouverte reste valable) quand Sign envoie un nouvel email à ce destinataire : tour du suivant en séquentiel, relance. Les liens à utiliser sont ceux des emails de Sign.
- `POST /signature-requests/{id}/remind` : demande `sent` / `in_progress` seulement (sinon `409 REQUEST_NOT_OPEN`), non échue (sinon `409 REQUEST_EXPIRED`) ; relance, avec un nouveau lien, les destinataires non terminés dont c'est le tour (tous en parallèle, le premier non terminé en séquentiel). Réponse `{ queued: true, recipients: [<id>…] }`. Sans date d'expiration de la demande, chaque nouveau lien (relance, tour du signataire suivant) est valable 14 jours à partir de sa génération ; avec `expires_at`, cette date fait foi.
- `GET /signature-requests/{id}/signed-document` : `200 application/pdf` (PDF final signé, l'objet référencé par la preuve ; en-tête `X-Content-SHA256` = `manifest.final_sha256`). `409 REQUEST_NOT_COMPLETED` tant que la demande n'est pas terminée ; `404 REQUEST_NOT_FOUND` pour une demande d'une autre organisation.
- `GET /signature-requests/{id}/evidence` : `200 application/json` `{ manifest, manifestJson, manifestSha256, eventsRootHash, events, document, status, signedObjectKey, sourceObjectKey }`. Les valeurs `BigInt` (`document.sizeBytes`) sont sérialisées en nombre JSON, ou en chaîne au-delà de `Number.MAX_SAFE_INTEGER`. Même règle d'organisation (`404`).

### Webhooks & usage
| Méthode | Route | Scope |
|---|---|---|
| POST | `/webhook-endpoints` | `webhooks:write` |
| GET | `/webhook-endpoints` | `webhooks:read` |
| DELETE | `/webhook-endpoints/{id}` | `webhooks:write` |
| POST | `/webhook-endpoints/{id}/rotate-secret` | `webhooks:write` |
| GET | `/usage` | `usage:read` |

### Identity / admin (session Web)
- `POST /auth/register`, `/auth/login`, `/auth/logout`, `/auth/password/forgot|reset`
- `POST /auth/mfa/setup`, `/auth/mfa/verify { token }`, `/auth/mfa/challenge { token }` — session requise, utilisateur = celui de la session. `setup` → `409 MFA_ALREADY_ENABLED` si déjà active ; `verify` active la MFA et vérifie la session ; `challenge` vérifie la session après un `login` qui a répondu `mfa_required: true`. Code faux → `401 MFA_INVALID`.
- Politique MFA (toutes les routes en session ; pas les clés API `gsk_…`) : MFA active non vérifiée pour la session → `403 MFA_REQUIRED` (sauf `auth/me`, `auth/logout`, `auth/mfa/challenge`) ; en production, owner/admin sans MFA → `403 MFA_ENROLLMENT_REQUIRED` (sauf `auth/me`, `auth/logout`, `auth/mfa/setup`, `auth/mfa/verify`). `GET /auth/me` expose `mfa_enabled`, `mfa_verified`, `mfa_enrollment_required`.
- Contexte d'organisation (session) : en-tête optionnel `X-Organization-Id` (UUID d'une organisation dont l'utilisateur est membre actif, sinon `403 ORG_ACCESS_DENIED`) ; sans en-tête, la plus ancienne membership active. Le rôle appliqué est celui de cette membership.
- `GET /auth/oidc/{provider}/start`, `/auth/oidc/{provider}/callback`
- `GET/POST /organizations`, invitations membres, API keys CRUD

## 4. Routes publiques signataire

| Méthode | Route | Description |
|---|---|---|
| POST | `/public/sessions` | `{ token }` → `{ session_id, otp_required, … }` ; chaque échange redemande l'OTP |
| POST | `/public/sessions/{id}/otp/request` | Envoi du code par email (6 chiffres, 10 min) |
| POST | `/public/sessions/{id}/otp/verify` | `{ otp }` → `{ verified: true, signing_access }` ; `OTP_INVALID`, `OTP_EXPIRED`, `OTP_LOCKED` (5ᵉ essai) |
| GET | `/public/sessions/{id}/request` | Vue limitée demande + champs |
| GET | `/public/sessions/{id}/document` | PDF source à signer : `200 application/pdf`, `Content-Disposition: inline`, `Cache-Control: no-store` ; mêmes contrôles que `request` (tour, OTP, `X-Signing-Access`) |
| POST | `/public/sessions/{id}/fields/{fieldId}` | Soumettre valeur champ |
| POST | `/public/sessions/{id}/complete` | Consentement + finalisation destinataire |
| POST | `/public/sessions/{id}/decline` | Refus motivé |

Quand `otp_required` vaut `true` (OTP exigé par défaut ; `organization.settings.otp_required = false` le désactive), `request`, `document`, `fields`, `complete` et `decline` exigent l'en-tête `X-Signing-Access: <signing_access>` reçu de `otp/verify`. Tous les porteurs du lien partagent la même `session_id` : la vérification ne vaut que pour celui qui détient ce secret (256 bits, rendu une seule fois ; seul son SHA-256 est stocké). Secret absent, faux ou périmé → `403 { "code": "OTP_REQUIRED" }` : redemander un code. Le secret est remplacé à chaque `otp/verify` et annulé par un nouvel `otp/request` ou un nouvel échange du jeton (`POST /public/sessions`). Un signataire qui n'est pas encore à son tour (ordre séquentiel) reçoit d'abord `403 SIGNER_OUT_OF_ORDER`. Sans OTP exigé, l'en-tête est ignoré.

## 5. Payloads clés

### POST /signature-requests
```json
{
  "document_id": "uuid",
  "template_version_id": null,
  "external_reference": "gopaas:quote:123",
  "ordering": "sequential",
  "expires_at": "2026-12-01T00:00:00Z",
  "message": "Merci de signer",
  "recipients": [
    { "name": "Alice", "email": "a@example.com", "locale": "fr", "order_index": 1, "role_key": "signer" }
  ],
  "fields": []
}
```

### Webhooks (sortie)
Enregistrement : `POST /webhook-endpoints { "url": "https://…" }` → `{ id, url, secret: "whsec_…", enabled }` (secret affiché une seule fois). `https` obligatoire ; `http` admis uniquement pour un hôte listé dans `WEBHOOK_ALLOWED_INTERNAL_HOSTS` (sinon `400 WEBHOOK_HTTPS_REQUIRED`) ; hôtes et IP privés refusés hors de cette liste.

Événements émis : `request.sent`, `recipient.completed`, `request.completed` (à la dernière signature, PDF signé disponible), `request.declined`, `request.cancelled`. Non émis à ce jour : `recipient.viewed`, `request.expired` (aucune expiration automatique). Un POST par point d'accès actif ; tout statut hors 2xx (3xx compris, pas de suivi de redirection) est un échec : 10 tentatives au total, espacées de 1, 2, 4, 8, 16, 32, 64, 128 puis 256 min (≈ 8 h 30), puis livraison `failed` (remise en file par l'exploitation, RUNBOOK §15). Livraison « au moins une fois » : dédupliquer sur l'`id` de l'événement.

Si la file de jobs (Redis) est indisponible, les opérations qui doivent envoyer un email immédiatement (`POST /public/sessions/{id}/otp`, invitation de membre) répondent `503 QUEUE_UNAVAILABLE` ; les changements d'état déjà validés (envoi, signature, finalisation) ne sont pas annulés : l'échec est journalisé, les webhooks restent `pending` en base (remise en file : RUNBOOK §15) et les emails de signataire se renvoient par `POST …/remind`.

Corps (`application/json`, ordre des clés non garanti) :
```json
{
  "id": "uuid de l'événement (= X-Gopaas-Sign-Event-Id)",
  "type": "request.completed",
  "created_at": "2026-12-08T10:00:00.000Z",
  "organization_id": "uuid",
  "data": {
    "request_id": "uuid",
    "external_reference": "affaire-42",
    "status": "completed",
    "recipient_id": "uuid (recipient.completed, request.declined)"
  }
}
```

Headers :
- `X-Gopaas-Sign-Signature: sha256=<hmac>`
- `X-Gopaas-Sign-Timestamp: <unix>`
- `X-Gopaas-Sign-Event-Id: <uuid>`

Vérification : HMAC-SHA256 de `{timestamp}.{rawBody}` avec le secret endpoint, sur le **corps brut** reçu (ne pas re-sérialiser). Rejet si `|now - ts| > 5min`. Dédupliquer par `X-Gopaas-Sign-Event-Id` (un réessai renvoie le même identifiant).

## 6. Pagination / filtrage

`?cursor=&limit=20&status=&external_reference=`  
Réponse : `{ data, next_cursor }`.

## 7. Versioning

Préfixe `/api/v1`. Breaking changes → `/api/v2`. Champs additives non breaking.
