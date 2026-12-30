# ADR-008 — Shell Web unique Hub multi-produits

- **Statut** : Accepté
- **Date** : 2026-11-01

## Contexte

GoPaaS Hub accueillera plusieurs applications (Sign, Docs, Forms, Flow, Insight, Agents). L’expérience utilisateur cible est **un seul site Web** pour se connecter, choisir l’organisation, activer des produits et naviguer entre eux — pas une constellation de consoles déconnectées.

## Décision

1. **Un shell Hub** (`hub.gopaas.net`) : identité, organisations, catalogue, billing, navigation.
2. **Modules produit** montés sous chemins stables : `/sign`, `/docs`, `/forms`, …
3. **APIs séparées** par produit (`sign.gopaas.net/api/v1`, …) — pas de monolithe API Hub pour le métier.
4. **MVP Sign** : console autonome sur `sign.gopaas.net` pour ne pas bloquer la mise en production ; UI structurée en routes/modules **remontables** dans le shell.
5. **Après Hub** : console Sign authentifiée migre sous `hub.gopaas.net/sign` ; redirection depuis l’ancien host console.
6. **Portail public de signature** reste hors shell (`sign.gopaas.net/s/*`) — destinataires sans compte.
7. Intégration UI : d’abord **montage de routes** (même design system / packages partagés quand le monorepo Hub existera) ; micro-frontends isolés seulement si le cycle de vie l’exige.

## Conséquences

- Une seule authentification utilisateur pour tous les produits (via Hub OIDC, post-migration).
- Cycles de vie et bases métier indépendants — critère de recette Hub « 2ᵉ produit sans changer le cœur ».
- Sign ne construit pas le shell Hub ; Sign évite les écrans « org/billing » qui devront vivre dans Hub.
- Design Sign : pas de navigation multi-produits inventée dans le MVP ; menu org/membres/clés API OK en attendant Hub.
