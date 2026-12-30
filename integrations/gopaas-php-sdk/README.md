# SDK PHP GoPaaS Sign

Client REST minimal pour intégrer GoPaaS Sign depuis GoPaaS (ou tout backend PHP).

**Package Composer :** `nids/gopaas-sign-sdk`  
**PHP :** ^8.1 · **HTTP :** Guzzle 7

> **État au 2026-12-08** : flux devis → signature → webhook → archivage validé de bout en bout sur la pile de production locale (`docs/RECETTE-PILOTE.md` §4.2) : toutes les méthodes du `Client` répondent, webhooks réels reçus et vérifiés par `Webhook::verify()`. Reste à valider en préproduction avec l'application GoPaaS réelle.

## Installation

```bash
composer require nids/gopaas-sign-sdk
```

En développement local (monorepo) :

```bash
cd integrations/gopaas-php-sdk
composer install
```

L'extension `openssl` est nécessaire pour appeler une instance en `https` ; `curl` est recommandée (Guzzle bascule sinon sur les flux PHP, avec `allow_url_fopen`).

## Configuration

| Variable | Description |
|---|---|
| `GOPAAS_SIGN_BASE_URL` | URL de l'instance, sans `/api/v1` (voir ci-dessous) |
| `GOPAAS_SIGN_API_KEY` | Clé API de l'organisation (`gsk_…`) |
| `GOPAAS_SIGN_WEBHOOK_SECRET` | Secret de l'endpoint webhook (`whsec_…`) |

### URL de l'instance

| Environnement | `GOPAAS_SIGN_BASE_URL` |
|---|---|
| Production | `https://sign.gopaas.net` |
| Préproduction | sous-domaine de préproduction (communiqué par l'exploitation) |
| Contrôle local de la pile de production | `http://127.0.0.1:8480` |
| Développement (API seule) | `http://127.0.0.1:3000` (valeur par défaut de l'exemple) |

Toujours `https` hors du poste de développement. Console, API et portail signataire partagent le même domaine.

### Clé API

Il n'y a pas d'écran de gestion des clés : l'exploitation les émet par script sur le serveur (`node dist/cli/api-key.js create --org "<organisation>" --name "<usage>"`, voir `infra/prod/README.md`, « Clés API de l'intégration GoPaaS ») et transmet la clé, affichée une seule fois, par un canal sûr. Une clé par environnement ; pour les tests et la charge, une clé d'une **organisation de test**, jamais celle du pilote. Rotation : nouvelle clé, déploiement côté GoPaaS, puis révocation de l'ancienne (`docs/RUNBOOK.md` §5).

La clé s'envoie en `Authorization: Bearer gsk_…` (le `Client` le fait). Limite de l'instance : 300 requêtes par minute et par IP source.

## Flux démo : devis → signature → webhook → archivage

1. **Devis** — le CRM GoPaaS génère un PDF devis et appelle `uploadDocument()`.
2. **Demande** — `createSignatureRequest()` avec `external_reference` = id affaire GoPaaS, destinataires et échéance.
3. **Envoi** — `send()` déclenche les emails aux signataires. La réponse contient aussi `invitation_tokens` (un jeton par destinataire, renvoyé une seule fois) pour les intégrations qui transmettent elles-mêmes le lien `<instance>/sign/<jeton>`.
4. **Signature** — le signataire ouvre le lien reçu par email et saisit le code à usage unique envoyé par email (OTP exigé par défaut), puis signe dans le portail. Cette étape se passe entièrement dans le portail : le SDK n'y intervient pas (le secret `X-Signing-Access` rendu par la vérification du code est propre au navigateur du signataire, il n'est ni utilisé ni exposé par le SDK).
5. **Webhook** — en fin de signature, GoPaaS reçoit un POST signé HMAC (`request.completed`) ; `Webhook::verify()` valide `timestamp + corps brut`.
6. **Archivage** — `downloadSignedPdf()` + `downloadEvidence()` ; stockage dans le DMS / l'affaire GoPaaS (voir « Archivage »).

Script de référence : [`examples/quote-to-archive.php`](examples/quote-to-archive.php).

```bash
GOPAAS_SIGN_BASE_URL=https://<préproduction> GOPAAS_SIGN_API_KEY=gsk_… \
  php examples/quote-to-archive.php devis.pdf
```

Le script importe, crée, envoie, suit le statut pendant 30 s, puis, si la demande est signée dans ce délai, archive le PDF signé et la preuve dans un répertoire temporaire (sinon il indique de relancer l'archivage après signature). Son étape 5 **simule** la vérification HMAC (il signe lui-même un corps de démonstration) : la réception d'un webhook réel se fait dans l'application, voir « Récepteur ».

## Usage rapide

```php
use GopaasSign\Client;
use GopaasSign\Webhook;

$client = new Client(getenv('GOPAAS_SIGN_BASE_URL'), getenv('GOPAAS_SIGN_API_KEY'));

$doc = $client->uploadDocument('/tmp/devis.pdf');
$req = $client->createSignatureRequest([
    'document_id' => $doc['id'],
    'external_reference' => 'affaire-42',
    'ordering' => 'sequential',
    'expires_at' => (new DateTimeImmutable('+14 days'))->format(DateTimeInterface::ATOM),
    'recipients' => [
        ['name' => 'Alice Martin', 'email' => 'alice@example.com', 'locale' => 'fr', 'order_index' => 0],
    ],
]);
$client->send($req['id']);

// Webhook entrant (en-têtes réels envoyés par le worker, voir « Webhooks »)
Webhook::assertValid(
    getenv('GOPAAS_SIGN_WEBHOOK_SECRET'),
    $_SERVER['HTTP_X_GOPAAS_SIGN_TIMESTAMP'] ?? '',
    file_get_contents('php://input') ?: '',
    $_SERVER['HTTP_X_GOPAAS_SIGN_SIGNATURE'] ?? '',
);
```

## Méthodes `Client`

| Méthode | Route | État (2026-12-08) |
|---|---|---|
| `uploadDocument` | `POST /documents` | OK |
| `createSignatureRequest` | `POST /signature-requests` | OK |
| `send` | `POST /signature-requests/{id}/send` | OK |
| `getStatus` | `GET /signature-requests/{id}` | OK |
| `downloadSignedPdf` | `GET /signature-requests/{id}/signed-document` | OK (`409 REQUEST_NOT_COMPLETED` avant la fin) |
| `downloadEvidence` | `GET /signature-requests/{id}/evidence` | OK |
| `cancel` | `POST /signature-requests/{id}/cancel` | OK |

Chaque mutation porte un en-tête `Idempotency-Key` (généré si absent). En cas de réponse non 2xx, les méthodes lèvent une `RuntimeException` contenant le statut HTTP et le corps (`{"code": …}`).

## Archivage

Quand la demande est `completed` (webhook `request.completed`, ou `getStatus()`) :

- `downloadSignedPdf($id)` renvoie le PDF final signé (corps binaire). Son empreinte attendue est `manifest.final_sha256` de la preuve (également dans l'en-tête `X-Content-SHA256` de la route, non exposé par le SDK) : la comparer à `hash('sha256', $pdf)` avant d'archiver ;
- `downloadEvidence($id)` renvoie le dossier de preuve en JSON (`manifest`, `manifestSha256`, `events`, `status`, …), à archiver tel quel avec le PDF.

Pour un paquet **scellé**, vérifiable hors plateforme, appeler en plus `POST /api/v1/signature-requests/{id}/evidence/export` (pas de méthode SDK) :

```bash
curl -sS -X POST "$GOPAAS_SIGN_BASE_URL/api/v1/signature-requests/<id>/evidence/export" \
  -H "Authorization: Bearer $GOPAAS_SIGN_API_KEY" -H "Idempotency-Key: $(uuidgen)" \
  -H 'Content-Type: application/json' -d '{}'
```

`verify_bundle` contient `manifest.json`, `manifest.sha256`, `seal.sig`, `seal.alg`, `events.jsonl` et `certs/platform-ed25519.pub.pem`. Écrire ces fichiers dans un répertoire, y ajouter le PDF signé archivé (`final.pdf`) et le devis importé (`source.pdf`) avec `final.sha256` / `source.sha256` contenant `manifest.final_sha256` / `manifest.source_sha256` ; le tout se vérifie hors plateforme avec `packages/evidence-verify` et la clé publique de l'instance (`GET /api/v1/evidence/public-key`, champ `public_key_pem`) :

```bash
node packages/evidence-verify/dist/cli.js ./evidence-export --public-key ./platform-ed25519.pub.pem
# "ok": true ; sha256_source, sha256_final, sha256_manifest, event_chain, ed25519_seal
```

## Webhooks

### Instance sur le réseau interne

L'application GoPaaS du pilote est sur le même réseau que Sign. Par défaut, Sign refuse les webhooks vers des adresses privées (anti-SSRF) ; l'exploitation ajoute l'hôte de l'application à `WEBHOOK_ALLOWED_INTERNAL_HOSTS` (nom exact ou IP, voir `docs/RUNBOOK.md` §15). Contraintes :

- URL en **`https`**, certificat reconnu par Node ; `http` n'est accepté que pour un hôte listé dans `WEBHOOK_ALLOWED_INTERNAL_HOSTS` (réseau interne de confiance) ;
- jamais `localhost`, `127.0.0.1` ni une adresse `169.254.x.x` (toujours refusés) ;
- l'adresse doit être joignable **depuis le conteneur worker** de Sign.

Enregistrement (une fois par organisation, avec la clé API) :

```bash
curl -sS -X POST "$GOPAAS_SIGN_BASE_URL/api/v1/webhook-endpoints" \
  -H "Authorization: Bearer $GOPAAS_SIGN_API_KEY" -H "Idempotency-Key: $(uuidgen)" \
  -H 'Content-Type: application/json' -d '{"url":"https://gopaas-app.interne/webhooks/gopaas-sign"}'
```

La réponse contient le secret `whsec_…`, affiché une seule fois. Rotation : `POST /api/v1/webhook-endpoints/{id}/rotate-secret` (l'ancien secret cesse immédiatement).

### Signature

En-têtes envoyés par le worker :

| En-tête | Contenu |
|---|---|
| `X-Gopaas-Sign-Signature` | `sha256=<hex>` = `HMAC-SHA256(secret, "{timestamp}.{rawBody}")` |
| `X-Gopaas-Sign-Timestamp` | timestamp Unix (secondes) |
| `X-Gopaas-Sign-Event-Id` | identifiant de l'événement (déduplication côté récepteur) |

Constantes : `Webhook::HEADER_SIGNATURE`, `Webhook::HEADER_TIMESTAMP`, `Webhook::HEADER_EVENT_ID`. En PHP : `$_SERVER['HTTP_X_GOPAAS_SIGN_SIGNATURE']`, `$_SERVER['HTTP_X_GOPAAS_SIGN_TIMESTAMP']`, `$_SERVER['HTTP_X_GOPAAS_SIGN_EVENT_ID']`. Les valeurs de `HEADER_SIGNATURE` / `HEADER_TIMESTAMP` ont changé (`X-Gopaas-Signature` → `X-Gopaas-Sign-Signature`…) : voir [`CHANGELOG.md`](CHANGELOG.md).  
Tolérance anti-replay de `Webhook::verify()` : 300 s par défaut. Répondre 2xx ; toute autre réponse (3xx compris) est un échec de livraison, réessayé (10 tentatives sur ≈ 8 h 30) : dédupliquer par l'identifiant d'événement.

Corps (`docs/API.md`, « Webhooks (sortie) ») : `{ "id", "type", "created_at", "organization_id", "data": { "request_id", "external_reference", "status", "recipient_id"? } }`. Événements : `request.sent`, `recipient.completed`, `request.completed`, `request.declined`, `request.cancelled`. Vérifier sur le corps **brut** (`php://input`), avant tout `json_decode`.

Le test `tests/ClientTest.php` vérifie une requête réelle construite par le worker (`tests/fixtures/worker-webhook.json`).

### Récepteur

Schéma du point d'entrée côté application GoPaaS (celui de la démo de recette, `docs/RECETTE-PILOTE.md` §4.2) :

```php
$raw = file_get_contents('php://input') ?: '';
if (!Webhook::verify(
    getenv('GOPAAS_SIGN_WEBHOOK_SECRET'),
    $_SERVER['HTTP_X_GOPAAS_SIGN_TIMESTAMP'] ?? '',
    $raw,
    $_SERVER['HTTP_X_GOPAAS_SIGN_SIGNATURE'] ?? '',
)) {
    http_response_code(401);
    return;
}
$eventId = $_SERVER['HTTP_X_GOPAAS_SIGN_EVENT_ID'] ?? '';
// Déjà traité (même identifiant sur un réessai) : répondre 2xx sans rien refaire.
$event = json_decode($raw, true);
if ($event['type'] === 'request.completed') {
    $id = $event['data']['request_id'];
    $pdf = $client->downloadSignedPdf($id);
    $evidence = $client->downloadEvidence($id);
    // archiver $pdf et $evidence dans l'affaire $event['data']['external_reference']
}
http_response_code(204);
```

Répondre vite : le worker abandonne une livraison sans réponse au bout de 10 s et la réessaie. Si l'archivage peut être long, enregistrer l'événement et le traiter hors de la requête.

## Tests

```bash
composer install
composer test
# ou : php tests/ClientTest.php
```
