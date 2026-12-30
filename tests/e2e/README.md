# Tests E2E — GoPaaS Sign

## Objectif

Parcours bloquants (PLAN.md §16) :

1. Console : login → import PDF → designer → envoi demande
2. Portail public mobile : lien → OTP → consentement → signature
3. Multi-signataires séquentiels
4. Webhook `request.completed` → PDF + evidence
5. Isolation cross-tenant

## Exécution

Par défaut, `pnpm test` **ignore** Playwright (navigateurs optionnels).

```powershell
pnpm --filter @gopaas-sign/e2e exec playwright install chromium
$env:RUN_E2E = "1"
pnpm --filter @gopaas-sign/web dev   # autre terminal
pnpm --filter @gopaas-sign/e2e test
```

Smoke actuel : `smoke.spec.ts` charge `/login` (skip si serveur absent).
Portail : `portal-otp.spec.ts` (lien → OTP par email → consentement → signature) crée la demande par l'API et lit le code dans Mailpit (`MAILPIT_URL`, défaut `http://127.0.0.1:8025`) : API, worker et Mailpit requis, sinon ignoré.

Variables : `E2E_BASE_URL`, `E2E_API_URL`.
