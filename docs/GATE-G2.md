# Gate G2 — Documents et designer (Phase 2)

**Critère PLAN.md :** préparation d’un document multipage en sept langues.  
**Périmètre :** import PDF, modèles, champs, UI designer, versions, i18n.

## Checklist

| Critère | Statut | Notes |
|---|---|---|
| Import / métadonnées PDF API | ✅ Done | `documents` controller/service |
| Templates + versions immuables | ✅ Done | `templates.service.ts` (publish version) |
| Champs typés (signature, initiales, texte, nom, date, checkbox) | ✅ Done | Contrats `FieldType` + persistance template fields |
| Designer PDF.js drag-and-drop multipage | ⏳ Pending | `apps/web` stub Docker uniquement — UI designer absente |
| Catalogues i18n 7 langues (admin/auth/…) | ✅ Done | `packages/i18n/locales/{fr,en,de,pt,it,es,el}` |
| Alias locale `gr` → `el` | ✅ Done | `normalizeLocale` dans contracts + API |
| Préparation document multipage E2E UI | ⏳ Pending | Pas de parcours web designer |
| Couverture clés i18n en CI | ⏳ Pending | À ajouter (script diff clés) |

## Verdict

**Partiel** — API modèles/champs + catalogues i18n OK ; **gate G2 bloqué** sur l’absence du designer Web.
