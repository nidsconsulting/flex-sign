# Gate G5 — Durcissement et pilote (Phase 5)

**Critère PLAN.md :** validation go/no-go production.  
**Périmètre :** sécurité, concurrence, charge, accessibilité, RGPD, backup/restore, pilote clients.  
**Recette détaillée :** [`RECETTE-PILOTE.md`](RECETTE-PILOTE.md) (mise à jour 2026-12-08).

## Checklist

| Critère | Statut | Notes |
|---|---|---|
| Pile de production (Compose, migrate, deploy.sh avec retour arrière) | ✅ Done | `infra/prod/` ; validée sur la pile local-check. Premier déploiement réel : ⏳ préproduction (RECETTE E01–E02) |
| Release des images sur GHCR | ⏳ Partial | `.github/workflows/release.yml` (tags `v*`) ; première release `v0.1.0-rc1` à publier (dépôt privé à créer, porteur) |
| Durcissement production | ⏳ Partial | Inscription fermée (`SIGNUP_ENABLED`), MFA obligatoire owner/admin, limites de débit (auth 10/60 s/IP, global 300/60 s/IP, OTP par session), verrou OTP après 5 essais, OTP exigé à la signature (lié au navigateur qui a saisi le code), secrets TOTP et webhook chiffrés (`DATA_ENCRYPTION_KEY`), jetons du portail masqués dans les journaux, anti-SSRF webhooks (`WEBHOOK_ALLOWED_INTERNAL_HOSTS`), CORS strict, `trust proxy`, `/api/v1/health`, refus de démarrer avec une valeur de dev, runtime sous `gopaas_sign_app`. Contrôle sur l'instance : ⏳ RECETTE E04. Secrets des jobs `email` (OTP, liens à jeton) scellés avant Redis et purgés dès l'envoi (RECETTE A7 levée, tests automatisés ; RUNBOOK §19.8) |
| Clé de scellement de production | ⏳ Partial | Génération (`scripts/generate-seal-key.mjs`), refus des clés de dev, clé publique sur `GET /api/v1/evidence/public-key` : ✅. Garde des copies de secours : ⏳ **gardiens à désigner par le porteur** (RUNBOOK §10) |
| Runbook backup/restore Postgres + S3 | ✅ Done | Production : `infra/prod/scripts/backup.sh` / `restore.sh` (chiffrés `age`, timer systemd 02:30), RUNBOOK §14. Objets S3 applicatifs non couverts : versioning du bucket documents ⏳ porteur. `scripts/backup-postgres.ps1` : poste de développement uniquement |
| Restauration testée | ⏳ Partial | `test-restore.sh` : étapes 3 et 3b validées sur poste, exécution complète jusqu'à `RESTORE OK` impossible faute de mémoire → ⏳ préproduction (RECETTE R11) ; garde de l'identité `age` ⏳ porteur ; alerte sur échec de sauvegarde : unité `OnFailure=` livrée (journal, email facultatif), destinataire ⏳ porteur |
| Incident response + rotations (clés API, scellement, secrets) | ✅ Done | `docs/RUNBOOK.md` §§4–6, §16 (rotation des secrets), §18 (déblocage MFA, SQL vérifié sur local-check) |
| Exploitation documentée | ✅ Done | `docs/RUNBOOK.md` §§8–19 (prérequis, installation, DNS/SMTP, amorçage, déploiement, sauvegardes, webhook interne, supervision) ; `infra/prod/README.md` |
| Supervision | ⏳ Pending | Sondes externes `/api/v1/health` et `/` + alerte email décrites (RUNBOOK §17) ; outil et destinataires ⏳ porteur |
| Synthèse RGPD + rétention 24 mois + checklist DPA | ✅ Done | `docs/RGPD.md` ; DPA avec le pilote ⏳ porteur |
| Tests sécurité cross-tenant (contrat + live) | ✅ Done | `tests/security/*` + RLS `gopaas_sign_app` ; 2026-12-08 : `RUN_SECURITY_DB_TESTS=1 pnpm test:pentest` 17/17 |
| Tests concurrence finalisation | ✅ Done | `pdf-signing-flow` double complete |
| Ordre séquentiel multi-signataires | ✅ Done | `sequential-signers.simulation.test.ts` |
| Evidence export + verify hors plateforme | ✅ Done | `evidence-export.simulation.test.ts`, `archive-endpoints.spec.ts` ; local-check 2026-12-08 (images `e067df7`) : `GET …/evidence` 200 (A3 levée), dossier construit avec les seules sorties de l'API (`evidence/export` + PDF de `GET …/signed-document`) vérifié par `evidence-verify` avec la clé de `GET /api/v1/evidence/public-key` (5 contrôles OK, contre-épreuve en échec) — RECETTE §4.3. Préproduction : ⏳ (RECETTE R06) |
| Accessibilité WCAG 2.2 AA portail + console | ⏳ Partial | Smoke `a11y-smoke.spec.ts` ; audit AA ⏳ porteur ; parcours mobile réel et clavier ⏳ (RECETTE R10) |
| E2E Playwright parcours auth | ✅ Done | `tests/e2e/auth.spec.ts` ; smoke sur l'instance déployée ⏳ (RECETTE L04) |
| Charge k6 / perf staging | ⏳ Partial | `tests/load/pilot.k6.js` : local-check 2026-12-08, 30 demandes / 3 VU, `http_req_failed` 0 %, p(95) 171,8 ms (seuils < 1 % et < 2000 ms) ; préproduction ⏳ |
| Pilote clients + démo GoPaaS devis→archivage | ⏳ Partial | Local-check 2026-12-08 ✅ : `quote-to-archive.php` (SDK PHP), signataire avec OTP exigé, webhooks `request.sent` / `recipient.completed` / `request.completed` livrés et HMAC vérifié par le SDK (réessai et déduplication par `X-Gopaas-Sign-Event-Id` : couverts par `webhook-job.spec.ts` / `webhook-delivery.spec.ts`, non observés en local-check · ⏳ préprod), PDF signé et preuve archivés par `downloadSignedPdf()` / `downloadEvidence()` (A1–A3 levées, RECETTE §4.2). Avec l'application GoPaaS réelle sur le réseau interne : ⏳ préproduction puis production (RECETTE R12, L01) ; pilote clients ⏳ |
| Recette bloquante PLAN.md §16 | ⏳ Pending | `RECETTE-PILOTE.md` §2 : R01, R04, R05, R06, R08 (SSRF, livraison et HMAC ; rejeu et déduplication par tests automatisés seulement) et R12 validés en dev ou local-check ; tout reste à exécuter en préproduction |
| Revue juridique, politique de preuve | ⏳ Pending | Porteur |
| Pentest externe | ⏳ Pending | Porteur (à décider pour le pilote) |
| Go / no-go production signé | ⏳ Pending | Conditionné : recette préproduction, revue juridique, garde des clés, pilote, AA |

## Verdict

**Non prêt production.** La pile de production, le durcissement, les sauvegardes, la documentation d'exploitation et la chaîne d'intégration GoPaaS (devis → signature avec OTP → webhook signé → archivage par le SDK) sont en place et validés sur poste ; l'anomalie A7 (secrets en clair dans Redis) est levée (`RECETTE-PILOTE.md` §6). Les constats de la revue finale du 2026-12-08 (C1–C4, I1–I7) sont corrigés et retestés sur poste (`RUN_E2E=1 pnpm test:all` au commit `a5c79a5`, `RECETTE-PILOTE.md` §5) ; la CI sous le rôle runtime reste à exécuter une première fois sur GitHub. Go-live conditionné à la recette sur préproduction puis production et aux points du porteur (revue juridique, DPA, pentest, audit AA, garde des clés, go/no-go).
