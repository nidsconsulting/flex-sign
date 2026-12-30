# ADR-006 — Stack PDF (PDF.js + pdf-lib)

- **Statut** : Accepté
- **Date** : 2026-11-01

## Contexte

Designer multipage (rotations, CropBox) et composition finale visuelle. PAdES non couvert par pdf-lib.

## Décision

- **UI** : PDF.js pour rendu, navigation, zoom, rotations.
- **Composition MVP** : pdf-lib pour apposer champs/signatures images.
- **PAdES futur** : service Java EU DSS isolé.
- Coordonnées de champs normalisées (0–1) + page + rotation stockées en DB.

## Conséquences

- Licence PDF.js (Apache-2.0) et pdf-lib (MIT) compatibles.
- Tests multipage/rotation Gate G2/G3 obligatoires.
- DSS ajouté plus tard sans changer le modèle de champs.
