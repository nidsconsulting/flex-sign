# Gate G3 — Parcours de signature (Phase 3)

**Critère PLAN.md :** parcours complet mobile et multi-signataires.  
**Périmètre :** demandes, signataires, portail, OTP, emails, machine à états, finalisation.

## Checklist

| Critère | Statut | Notes |
|---|---|---|
| Machine à états serveur + contrats | ✅ Done | `packages/contracts` transitions + `request-state-machine.ts` ; tests unitaires API |
| Test intégration transitions (contracts) | ✅ Done | `tests/integration/state-machine.test.ts` |
| CRUD / send / cancel demandes | ✅ Done | Module `requests` |
| Sessions publiques + OTP | ✅ Done | Module `public-signing` |
| Workers email / pdf / evidence / webhook | ✅ Done | `apps/worker` processors (stubs fonctionnels) |
| Composition PDF visuelle (pdf-lib) | ✅ Done | `VisualPdfSigningProvider` |
| Portail signataire mobile (UI) | ⏳ Pending | API publique OK ; UI React absente |
| Parcours multi-signataires E2E | ⏳ Pending | Voir `tests/e2e/README.md` |
| Concurrence finalisation (pas de double complete) | ⏳ Pending | Logique partielle côté services ; test charge à écrire |

## Verdict

**Partiel** — cœur métier API + workers présents ; **gate G3 non franchi** sans portail UI + E2E mobile.
