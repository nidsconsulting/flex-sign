# Gate G4 — Preuves, API et GoPaaS (Phase 4)

**Critère PLAN.md :** PDF et preuves vérifiables ; synchronisation fiable.  
**Périmètre :** audit, export preuves, webhooks, OpenAPI, SDK PHP, démo intégrée.

## Checklist

| Critère | Statut | Notes |
|---|---|---|
| Événements chaînés + manifeste | ✅ Done | `evidence.service.ts` (`hashEvent`, `buildManifest`) |
| Scellement Ed25519 manifeste | ✅ Done | `sealManifest` (clé env ou éphémère dev) |
| Export evidence package API | ✅ Done | `evidence` controller/service |
| CLI vérification hors plateforme | ✅ Done | `packages/evidence-verify` (sha256 + chaîne + Ed25519) |
| Webhooks HMAC + anti-SSRF | ✅ Done | `webhooks.service.ts` (`signPayload`, `assertSafeWebhookUrl`) |
| OpenAPI NestJS | ✅ Done | `main.ts` Swagger `/api/v1/openapi` |
| Idempotency-Key interceptor | ✅ Done | `idempotency.interceptor.ts` |
| SDK TypeScript | ✅ Done | `packages/api-client` |
| SDK PHP + démo devis→archivage | ✅ Done | `integrations/gopaas-php-sdk` + `examples/quote-to-archive.php` |
| Sync fiable webhook → archivage GoPaaS (E2E) | ⏳ Pending | Script démo prêt ; pas encore validé contre API staging |
| PAdES production | ⏳ Pending | Hors MVP — POC documenté uniquement |

## Verdict

**Partiel / proche** — livrables code G4 majoritairement en place ; **gate G4** nécessitent une démo réelle PDF+preuves vérifiés + webhook bout-en-bout.
