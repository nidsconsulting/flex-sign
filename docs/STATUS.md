# Statut d’implémentation — 2026-12-08

Livraison monorepo GoPaaS Sign (phases 0→5) + mise en production pour un client pilote en cours (plan 2026-12-07 : code et documentation livrés, recette sur l'instance réelle à faire).

## Livré

| Phase | Contenu |
|---|---|
| 0 | Docs architecture/DB/API/security/evidence/i18n, ADR, backlog, POC PAdES |
| 1 | Monorepo, Docker, CI, Prisma+RLS, API NestJS, worker, auth/MFA, S3 |
| 2 | Templates, designer PDF.js, i18n 7 langues |
| 3 | Machine à états, portail `/sign/:token`, OTP, VisualPdfSigningProvider, workers |
| 4 | Evidence seal + CLI verify, webhooks (enregistrement, anti-SSRF, livraison signée), OpenAPI, SDK PHP |
| 5 | Console admin, RUNBOOK, RGPD, gates, E2E Playwright |

## Complété récemment (post-scaffold)

- RLS Postgres réelle (`gopaas_sign_app`) + tests IDOR API
- Parcours PDF sync : finalize + overlay + statut `completed`
- Ordre **séquentiel** multi-signataires (`SIGNER_OUT_OF_ORDER`)
- Snapshot champs template → `request_field` + submit/complete
- Export evidence S3 + `verify_bundle` + `@gopaas-sign/evidence-verify`
- Workers PDF/evidence/email (SMTP Mailpit) non-stubs
- CI : migrate + RLS + `RUN_SECURITY_DB_TESTS`
- Smoke a11y Playwright + portail branché sur `session_id`

## Mise en production du pilote (plan 2026-12-07)

| Livré | Preuve |
|---|---|
| Pile Compose de production/préproduction (`infra/prod/`), gateway nginx servant la console Vite, Dockerfiles sans `\|\| true`, service `migrate`, `deploy.sh` avec retour arrière | local-check (`infra/prod/README.md`) |
| API et worker sous `gopaas_sign_app` en production ; refus de démarrer avec une valeur de dev ou un rôle propriétaire | `packages/server-runtime/src/production-config.ts` + tests |
| Clé de scellement obligatoire en production, `scripts/generate-seal-key.mjs`, `GET /api/v1/evidence/public-key` | local-check : paquet vérifié avec la clé publiée |
| Inscription fermée, `bootstrap-org.js`, activation et réinitialisation par email, MFA obligatoire owner/admin | `apps/api/test/*` |
| Clés API par script (`api-key.js create\|list\|revoke`) | `apps/api/test/api-key-cli.spec.ts` |
| Limites de débit, verrou OTP, CORS strict, `trust proxy`, `/api/v1/health` | `apps/api/test/*` |
| Webhooks vers le réseau interne (`WEBHOOK_ALLOWED_INTERNAL_HOSTS`, contrôle après résolution DNS) | `webhooks-ssrf.spec.ts`, `webhook-url-policy.test.ts` |
| SMTP OVH (SMTPS 465, STARTTLS exigé sinon) | `apps/worker/test/smtp-options.spec.ts` |
| Sauvegardes chiffrées `age` vers S3, rétention 30 j + 12 mois, restauration avec retour automatique | `test-restore.sh` (étapes 3 et 3b sur poste) |
| Release GHCR sur tag `v*` | `.github/workflows/release.yml` |
| Test de charge `tests/load/pilot.k6.js` | local-check : 30 demandes / 3 VU, 0 % d'échec, p(95) 171,8 ms |
| Livraison réelle des webhooks signés (`X-Gopaas-Sign-*`, secret chiffré par `DATA_ENCRYPTION_KEY`, `request.completed`) | `apps/api/test/webhook-delivery.spec.ts`, `apps/worker/test/webhook-job.spec.ts` (réessai) ; local-check : livraison et HMAC vérifiés par le SDK PHP (aucun réessai observé) |
| Archivage par l'API : `GET …/signed-document` (PDF signé), `GET …/evidence` | `apps/api/test/archive-endpoints.spec.ts` ; local-check : SHA-256 du PDF archivé = `manifest.final_sha256` |
| OTP exigé à la signature (`X-Signing-Access`), secret TOTP chiffré, jetons masqués dans les journaux | `otp-required.spec.ts`, `portal-otp.spec.ts` (Playwright) |
| Démo GoPaaS devis → signature → webhook → archivage (SDK PHP) | local-check 2026-12-08 : `RECETTE-PILOTE.md` §4.2–4.3 |
| Documentation d'exploitation et recette | `docs/RUNBOOK.md` §§8–20, `docs/RECETTE-PILOTE.md` |
| Revue finale (2026-12-08) : autorisation par rôle `@Roles` (owner/admin/member/viewer, clés API exclues des invitations, dernier propriétaire protégé) | `apps/api/test/roles.spec.ts` |
| Portail : document affiché au signataire (`GET /public/sessions/{id}/document`, pdf.js) | `public-document.spec.ts`, `portal-otp.spec.ts` (Playwright) |
| Séquentiel et relances : nouveau lien valable par email ; emails signataire traduits (7 langues) avec organisation, document et message | `signer-invitations.spec.ts`, `apps/worker/test/*` |
| Preuve scellée une seule fois (409 avant la fin), `completed_at` et `auth_method` exacts, consentement complet dans `manifest.json` | `evidence-seal.spec.ts` ; `docs/EVIDENCE.md` §3 |
| Finalisation idempotente et reprenable (rejeu de `complete`, CLI `finalize-request`) ; files `pdf` / `evidence` supprimées | `finalize-recovery.spec.ts` ; RUNBOOK §20 |
| Webhooks : 10 tentatives sur ≈ 8 h 30, `503 QUEUE_UNAVAILABLE` au lieu d'une perte silencieuse, CLI `webhook-redeliver` | `webhook-redeliver.spec.ts` ; RUNBOOK §15 |
| Aucun secret dans le cache d'idempotence (`whsec_`, jetons d'invitation) | `idempotency-secrets.spec.ts` |
| CI : tests API et parcours réels sous `gopaas_sign_app` ; limites CPU ; alerte d'échec de sauvegarde (`OnFailure=`) | `.github/workflows/ci.yml` (⏳ première exécution GitHub) ; `infra/prod/` |

`RUN_E2E=1 pnpm test:all` (2026-12-08, commit `a5c79a5`, après la revue finale) : succès — vitest racine 62 passés / 6 ignorés, API 201, web 17, api-client 4, simulation 6, pentest 11 (+6 ignorés ; 17/17 avec `RUN_SECURITY_DB_TESTS=1`), Playwright 6 ; hors `test:all` : worker 31, server-runtime 31, i18n 2, evidence-verify 2.

## Anomalies de la recette locale (`RECETTE-PILOTE.md` §6)

- ~~Livraison des webhooks non branchée (A1)~~ — corrigé (tâche 18), démontré en local-check (§4.2).
- ~~Archivage par l'API : `signed-document` absent, `evidence` en 500 (A2, A3)~~ — corrigé (tâche 17), démontré en local-check par le SDK PHP (§4.2–4.3).
- ~~Portail : signature acceptée sans OTP vérifié, jetons `/sign/<jeton>` dans les journaux d'accès (A4)~~ — corrigé (tâche 19) : OTP exigé par défaut, jetons masqués dans les journaux du gateway et des vhosts d'exemple ; vhost du serveur à mettre à jour (RUNBOOK §19).

- ~~Secrets en clair dans Redis : jeton d'invitation, code OTP, liens d'activation et de réinitialisation dans les jobs `email` (A7)~~ — corrigé (revue finale) : secrets scellés par `DATA_ENCRYPTION_KEY` avant la file, jobs supprimés dès l'envoi, 1 h au plus en échec ; preuve par tests automatisés (RECETTE §6), purge de Redis sur une instance antérieure (RUNBOOK §19.8).

Aucune anomalie ouverte sur poste ; le go-live dépend aussi de la recette sur l'instance réelle et des points du porteur ci-dessous.

## Reste hors go-live

- Recette sur préproduction puis production (`RECETTE-PILOTE.md`), dont `test-restore.sh` complet jusqu'à `RESTORE OK`, première release GHCR, envoi SMTP OVH réel (SPF/DKIM/DMARC), parcours mobile réel
- Points du porteur : dépôt GitHub privé, buckets OVH (versioning documents), DNS, vhost, gardiens des clés de scellement et `age`, supervision et destinataire de l'alerte de sauvegarde, revue juridique, DPA, pentest, audit WCAG 2.2 AA, go/no-go G5
- OIDC IdP réel (stubs OK)
- PAdES DSS (GS-019)

## Commandes

```powershell
pnpm install
docker compose -f infra/docker/docker-compose.yml up -d
pnpm db:migrate
.\scripts\apply-rls.ps1
pnpm test:simulation
pnpm dev
```
