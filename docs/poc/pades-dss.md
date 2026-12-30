# POC — PAdES avec EU DSS

> Statut : documenté Phase 0 — **hors MVP produit**  
> Emplacement code skeleton : `services/pdf-signing/`

## Objectif

Évaluer l’ajout et la validation de signatures PDF PAdES (B/T) via [European Commission DSS](https://ec.europa.eu/digital-building-blocks/DSS/webapp-demo/doc/dss-documentation.html).

## Périmètre POC

1. Service Java minimal (Spring Boot ou CLI) exposant `POST /seal` et `POST /verify`.
2. Entrée : PDF + certificat test (keystore local).
3. Sortie : PDF signé + rapport de validation DSS.
4. Comparer : scellement plateforme seul vs signature par destinataire.

## Licence & exploitation

- DSS : licence LGPL-2.1 (vérifier dépendances transitives avant prod).
- Nécessite JRE 17+, clés/certificats, éventuel TSA pour PAdES-T.
- Exploitation : conteneur isolé, pas d’accès DB Sign ; appels authentifiés réseau privé.
- Perf : mesurer latence sur PDF 1–25 Mo.

## Critères go/no-go production

- [ ] Validation Adobe Reader + DSS Demo OK
- [ ] Runbook rotation/révocation clés (KMS/HSM)
- [ ] Revue juridique claims eIDAS
- [ ] Intégration via `DssPdfSigningProvider` sans casser MVP visual
- [ ] Budget ops accepté

## Décision temporaire

**Ne pas** intégrer DSS dans le chemin critique MVP. Conserver `PdfSigningProvider.sealPades` non implémenté.
