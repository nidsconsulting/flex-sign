# GoPaaS Sign — Dossier de preuve

> Version 1.0 — 2026-11-01  
> MVP : signature simple + intégrité + scellement du manifeste  
> PAdES : hors MVP (POC documenté)

## 1. Distinctions obligatoires

| Concept | Description MVP |
|---|---|
| Signature visuelle | Image / dessin / texte apposé sur le PDF via pdf-lib |
| Journal d’audit | Événements append-only chaînés |
| Empreintes | SHA-256 du PDF source et du PDF final |
| Scellement manifeste | Signature crypto du manifeste JSON (clé plateforme) |
| PAdES | Signature PDF cryptographique (EU DSS) — **non livré MVP** |
| Signature qualifiée | Hors périmètre sans prestataire QTSP |

## 2. Contenu de l’export (`evidence_package`)

Archive ZIP (ou dossier S3) :

1. `source.pdf` + `source.sha256`
2. `final.pdf` + `final.sha256`
3. `manifest.json` (canonique) + `manifest.sha256`
4. `events.jsonl` (chronologie)
5. `seal.sig` + `seal.alg` + `verify.md` (instructions)
6. `consent/` — texte exact, locale, version pour chaque destinataire
7. Optionnel : `certs/` clé publique de vérification plateforme

## 3. Manifeste JSON canonique

Sérialisation : clés triées, UTF-8, pas d’espaces non significatifs (RFC 8785 JCS si possible).

Champs minimaux :

```json
{
  "schema_version": "1.0",
  "request_id": "…",
  "organization_id": "…",
  "external_reference": "…",
  "completed_at": "2026-11-01T12:00:00.000Z",
  "source_sha256": "…",
  "final_sha256": "…",
  "ordering": "sequential",
  "recipients": [
    {
      "id": "…",
      "email_hash": "…",
      "name": "…",
      "locale": "fr",
      "auth_method": "email_link+otp",
      "consented_at": "…",
      "consent_version": "2026-11-01",
      "consent_text_sha256": "…",
      "completed_at": "…"
    }
  ],
  "events_root_hash": "…",
  "signing_mode": "simple_visual",
  "platform": "gopaas-sign"
}
```

Emails en clair dans le manifeste : autorisés pour preuve métier ; variante hash-only configurable pour minimisation.

Règles d'implémentation (revue finale 2026-12-08) :

- clés triées **à tous les niveaux** (les paquets scellés avant cette date n'avaient pour chaque destinataire que `completed_at` dans `manifest.json` : la sérialisation filtrait les clés imbriquées ; leur empreinte et leur sceau restent vérifiables) ;
- `completed_at` = horodatage de l'événement `status.completed` (pas l'heure de l'export) ;
- `auth_method` = `email_link+otp` si l'organisation exige l'OTP (`settings.otp_required`, par défaut), sinon `email_link` ;
- le dossier n'est scellé qu'une fois, à la finalisation ; `POST …/evidence/export` sur une demande non terminée → `409 REQUEST_NOT_COMPLETED`, et sur une demande terminée renvoie le paquet stocké (même empreinte, même sceau).

## 4. Chaînage des événements

Pour chaque `signature_event` :

```text
event_hash = SHA-256( prev_hash || canonical(event_payload) )
```

Premier événement : `prev_hash = 64×"0"`.  
`events_root_hash` = hash du dernier événement.

## 5. Scellement

- Algorithme MVP : Ed25519 (ou RSA-PSS) sur `manifest.sha256`.
- Clé privée plateforme en KMS/secret manager ; publique publiée dans `docs` / endpoint `.well-known`.
- Rotation : `kid` dans métadonnées seal.
- **Ne constitue pas** une signature PAdES du PDF.

## 6. PdfSigningProvider

```text
composeVisual → final.pdf (MVP)
sealPades     → (null / NotImplemented) jusqu’à GS-019 prod
```

Le worker `evidence` scelle le manifeste indépendamment du provider PDF.

## 7. Vérification hors plateforme

Script documenté (`docs/poc/verify-evidence.md`) :

1. Recalculer SHA-256 source/final.
2. Vérifier `manifest.sha256` et signature `seal.sig` avec la clé publique.
3. Rejouer le chaînage `events.jsonl`.
4. Contrôler cohérence recipients / consent hashes.

## 8. POC PAdES (Phase 0 / GS-019)

Voir [`docs/poc/pades-dss.md`](poc/pades-dss.md) et `services/pdf-signing/`.  
Critères pour activer en prod : licence EU DSS OK, runbook clés/HSM, perf, validation Adobe/EU tools, revue juridique.
