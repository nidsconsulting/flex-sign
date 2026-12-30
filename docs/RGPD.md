# RGPD — GoPaaS Sign (synthèse Phase 5)

> Document opérationnel ; ne remplace pas l’avis juridique ni le registre formel du responsable de traitement.

## 1. Rôles

| Acteur | Rôle typique |
|---|---|
| Client organisation (tenant) | Responsable de traitement des données de ses signataires / documents |
| NiDS / GoPaaS Sign | Sous-traitant (processeur) pour l’hébergement et le traitement technique |
| Signataire externe | Personne concernée (souvent sans compte plateforme) |

## 2. Synthèse du registre des traitements

| Traitement | Finalité | Base légale indicative | Données | Destinataires |
|---|---|---|---|---|
| Compte utilisateur console | Authentification, administration org | Exécution contrat / intérêt légitime | Email, hash mot de passe, locale, MFA | Équipe support (besoin d’en connaître) |
| Demande de signature | Faire signer un document | Instruction du responsable (art. 28) | Identité destinataire, email, IP/session, consentement, champs | Destinataires email, webhooks client |
| Preuves / audit | Intégrité et opposabilité | Obligation légitime / contrat | Empreintes, événements chaînés, manifeste | Client (export), audit interne |
| Support / logs | Sécurité, diagnostic | Intérêt légitime | Logs techniques, request_id | Ops / sécurité |
| Usage / quotas | Facturation future, limites | Contrat | Compteurs agrégés | Admin SaaS |

Emails en clair dans le manifeste : autorisés pour preuve métier ; variante hash-only configurable (minimisation) — voir `docs/EVIDENCE.md`.

## 3. Durée de conservation

| Catégorie | Durée MVP cible |
|---|---|
| Demandes, PDF, evidence packages, webhooks delivery | **24 mois** après terminal (`completed` / `declined` / `expired` / `cancelled`), sauf instruction contraire du client |
| Sessions / OTP / tokens | Courte (TTL technique) ; révocation immédiate possible |
| Logs applicatifs | 90 jours (sauf incident) |
| Backups | Selon `docs/RUNBOOK.md` ; alignés rétention métier |

À l’échéance : purge soft puis hard delete objets S3 + lignes Postgres selon job de rétention (à activer en prod).

## 4. Droits des personnes

- Accès / rectification / effacement : via le **responsable de traitement** (client) ; Sign fournit outils export / suppression sous instruction.
- Limitation / opposition : cas par cas (preuves légales peuvent justifier conservation).
- Portabilité : export evidence + PDF signé.

## 5. Checklist DPA (accord de sous-traitance)

À valider avant production / chaque grand compte :

- [ ] Objet, durée, nature et finalité du traitement documentés
- [ ] Types de données et catégories de personnes listés
- [ ] Instructions documentées uniquement (pas de traitement hors finalité)
- [ ] Confidentialité du personnel et sous-traitants ultérieurs autorisés (OVH S3, email, hébergeur)
- [ ] Mesures de sécurité : chiffrement transit/repos, multi-tenant, MFA admin, rotation clés
- [ ] Assistance droits des personnes et notifications de violation (&lt; 72 h vers le responsable)
- [ ] Audits / rapports de sécurité disponibles sous NDA
- [ ] Sortie de contrat : restitution / suppression sous délai convenu (preuve de purge)
- [ ] Localisation des données (région UE) explicite
- [ ] Transferts hors UE : clauses / mécanismes si applicable

## 6. Mesures techniques alignées produit

- Isolation tenant (RLS + garde API) — `docs/SECURITY.md`
- Pas d’URL S3 permanentes ; autorisation serveur
- Webhooks HTTPS + anti-SSRF + HMAC
- Journaux d’audit append-only pour le cycle de signature
- Minimisation possible (hash email dans manifeste)

## 7. Contacts

- DPO / privacy : à renseigner avant go-live
- Sécurité incidents : procédure `docs/RUNBOOK.md` §4
