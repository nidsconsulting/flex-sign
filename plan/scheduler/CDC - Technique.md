# GoPaaS Scheduler — Cahier des charges technique

**Version :** 1.0 — 1 novembre 2026  
**Statut :** cadrage de référence, soumis à validation technique  
**Produit :** SaaS autonome multi-tenant, API-first, compatible GoPaaS Hub et applications tierces.

## 1. Vision et objectifs

Construire un service de planification universel qui calcule des créneaux réellement réalisables et affecte les ressources adaptées en fonction des contraintes métier, compétences, certifications, géographie, temps de trajet, équipements, calendriers et SLA. Proposer une interface exploitant (Dispatch), un portail public de réservation (Booking) et une API documentée (Core). Les modes **assisté** et **automatique** sont configurables par organisation et, si nécessaire, par service ou criticité.

### Indicateurs de succès (objectifs initiaux à calibrer en pilote)
- Zéro double réservation confirmée pour une même capacité exclusive.
- 100 % des affectations confirmées satisfont les contraintes strictes activées.
- Toute proposition est explicable par règles et critères de score.
- p95 de recherche de disponibilités < 2 secondes pour un périmètre pilote représentatif, sous hypothèses de volumétrie à préciser.
- Mesurer taux d'affectation, kilomètres, temps de trajet, retards SLA, replanifications, taux d'acceptation des suggestions et disponibilité API.

## 2. Périmètre

**V1 :** organisations, utilisateurs et rôles, ressources humaines et matérielles, compétences/habilitations, services, zones, horaires, absences, interventions, disponibilités, moteur de règles déclaratives, propositions d'affectation, validation manuelle, affectation automatique sous politique, réservation transactionnelle, planning Dispatch, portail Booking, API, webhooks, audit, intégration GoPaaS.

**V1.1 :** équipes multi-ressources, récurrences avancées, réservations de groupe, synchronisation calendriers externes, notifications multicanales, analyse des conflits, capacité par tranche horaire.

**V2 :** optimisation de tournées multi-journées, réoptimisation en temps réel, scénarios what-if, contraintes complexes d'équité, prédiction des durées et trafic temps réel.

**Hors périmètre initial :** facturation métier des interventions, gestion de stock, CRM complet, garantie d'optimalité globale à toute échelle, moteur universel couvrant sans extension toute règle imaginable.

## 3. Acteurs et autorisations

- **Super-admin plateforme** : exploitation globale, support sous accès tracé, sans lecture implicite des données client.
- **Administrateur organisation** : configuration, règles, équipes, politiques, accès et intégrations.
- **Planificateur** : visualisation, suggestions, glisser-déposer, confirmation, réaffectation.
- **Intervenant** : consultation de ses missions et déclarations d'indisponibilité selon habilitation.
- **Client final** : réservation, consultation et annulation par lien sécurisé.
- **Application tierce** : accès limité par client OAuth, scopes et organisation.

RBAC avec contrôle systématique tenant_id ; droits granulaires (planning:read, appointment:write, assignment:approve, rules:manage, resource:manage, webhook:manage). Prévoir ABAC pour limiter par zone/équipe.

## 4. Modèle de données logique

Identifiants UUID ; dates stockées en UTC, fuseau IANA par organisation et lieu ; audit created_at, updated_at, version. Toutes les tables métier sont isolées par tenant_id ; clés étrangères composées ou vérifications garantissant l'absence de références inter-tenant.

| Table | Champs structurants | Rôle |
|---|---|---|
| tenants | id, name, timezone, locale, status, hub_org_id | Organisation cliente |
| tenant_settings | tenant_id, scheduling_mode, approval_policy, booking_policy, rule_set_id | Paramétrage |
| users | id, external_subject, email, status | Identités locales projetées depuis OIDC |
| memberships | tenant_id, user_id, role, scope_json | Appartenance et permissions |
| resources | id, tenant_id, type, label, active, home_location_id, capacity | Personnes, véhicules, salles, matériel |
| resource_groups | id, tenant_id, name | Équipes et pools |
| resource_group_members | group_id, resource_id, effective_from, effective_to | Composition temporelle |
| skills | id, tenant_id, code, label | Référentiel compétences |
| resource_skills | resource_id, skill_id, level, valid_from, valid_until | Compétences datées |
| certifications | id, tenant_id, code, label | Habilitations |
| resource_certifications | resource_id, certification_id, valid_until, evidence_ref | Validité habilitations |
| locations | id, tenant_id, address, latitude, longitude, timezone, geom | Géolocalisation PostGIS |
| service_areas | id, tenant_id, name, geom, radius_m, policy | Zones de couverture |
| resource_service_areas | resource_id, area_id, priority | Secteurs autorisés |
| services | id, tenant_id, code, duration_min, buffer_before_min, buffer_after_min, booking_enabled | Prestations |
| service_requirements | service_id, requirement_type, target_id, quantity, minimum_level | Exigences de ressources |
| calendars | id, tenant_id, owner_type, owner_id, timezone | Calendriers |
| availability_rules | id, calendar_id, rrule, local_start, local_end, effective_range | Horaires récurrents |
| calendar_exceptions | id, calendar_id, start_at, end_at, reason, capacity_delta | Congés, fermetures, astreintes |
| jobs | id, tenant_id, external_ref, service_id, location_id, priority, earliest_at, latest_at, status | Demandes d'intervention |
| appointments | id, tenant_id, job_id, start_at, end_at, status, version | Réservations et rendez-vous |
| assignments | id, tenant_id, appointment_id, resource_id, role, status | Affectations multi-ressources |
| travel_estimates | id, tenant_id, origin_hash, destination_hash, provider, duration_sec, distance_m, expires_at | Cache des trajets |
| rule_sets | id, tenant_id, name, status, active_version | Collections de règles |
| rule_versions | id, rule_set_id, version, schema_version, rules_json, published_at | Règles immuables publiées |
| optimization_runs | id, tenant_id, request_json, status, objective_json, metrics_json | Exécutions asynchrones |
| optimization_proposals | id, run_id, candidate_json, score, explanation_json, expires_at | Suggestions |
| booking_holds | id, tenant_id, token_hash, resource_scope_json, start_at, end_at, expires_at | Pré-réservations temporaires |
| webhook_endpoints | id, tenant_id, url, secret_ref, event_types, enabled | Abonnements |
| webhook_deliveries | id, endpoint_id, event_id, attempts, status, next_attempt_at | Livraison avec retries |
| outbox_events | id, tenant_id, aggregate_type, aggregate_id, event_type, payload_json, occurred_at | Publication fiable |
| audit_events | id, tenant_id, actor_id, action, object_ref, before_json, after_json, occurred_at | Traçabilité |
| api_clients | id, tenant_id, oauth_client_id, scopes, status | Clients d'intégration |

**Contraintes SQL :** index (tenant_id, start_at), index spatial GiST sur geom ; exclusion PostgreSQL sur intervalles de réservations exclusives, lorsque la capacité est 1 ; pour capacités >1, verrouillage transactionnel et contrôle agrégé de capacité. Pas de simple vérification applicative non atomique.

## 5. Moteur de règles

### 5.1 Pipeline
1. Normaliser demande, zone, durée, buffers et fenêtre temporelle.
2. Déterminer candidats par métier, compétences, niveaux, habilitations valides, ressources matérielles et couverture géographique.
3. Calculer disponibilités en tenant compte des récurrences, exceptions, réservations, déplacements et capacités.
4. Éliminer les candidats violant les contraintes **hard**.
5. Évaluer les préférences **soft** pondérées (trajet, continuité, coût, équilibre de charge, SLA).
6. Classer les solutions ; fournir explications et motifs d'exclusion.
7. En mode assisté, demander approbation ; en automatique, appliquer seulement si politique et seuils autorisent.
8. Revalider et confirmer dans une transaction ; publier événements via outbox.

### 5.2 Format déclaratif versionné (exemple)
```json
{
  "schema_version": "1.0",
  "rule_set": "maintenance-gaz",
  "rules": [
    {"id":"skill-gaz","type":"required_skill","severity":"hard","params":{"code":"gaz","min_level":2}},
    {"id":"cert-gaz","type":"valid_certification","severity":"hard","params":{"code":"habilitation_gaz"}},
    {"id":"travel","type":"minimize_travel","severity":"soft","weight":35,"params":{}},
    {"id":"continuity","type":"prefer_same_resource","severity":"soft","weight":20,"params":{}}
  ]
}
```
Les types de règles sont enregistrés dans un registre avec schéma JSON, validateur et évaluateur ; aucun `eval` ni exécution de code arbitraire issu du JSON. Version publiée immuable ; simulation et tests avant activation. Pondérations normalisées par objectif, sans possibilité de compenser une contrainte hard.

### 5.3 Politique d'automatisation
- `assisted` : calcul + proposition ; confirmation par planificateur.
- `automatic` : confirmation automatique si toutes contraintes hard validées, score minimal atteint, politique autorisée et absence de conflit ; sinon file d'arbitrage.
- Exceptions par service, priorité, zone, valeur contractuelle et niveau de risque.
- Replanification automatique : périmètre limité, plafonds de déplacement, protection des rendez-vous confirmés et validation humaine des changements impactant le client.
- Chaque décision journalise rule_version, candidat, scores, contraintes et acteur (humain/système).

### 5.4 Solveur
- Recherche de disponibilités interactive : filtrage/indexation SQL + évaluateur déterministe ; cible de latence bornée.
- Affectation de lots : OR-Tools CP-SAT ; optimisation de tournées : OR-Tools Routing, lorsque pertinent.
- Exécutions lourdes asynchrones, limites de temps et meilleure solution faisable disponible, sans promettre optimum global.
- Matrice de trajets via fournisseur interchangeable ; prévoir fallback explicite lorsque trajet inconnu (ne jamais inventer de durée).

## 6. API publique v1

**Base :** `/v1` ; OpenAPI 3.1 ; JSON ; OAuth2/OIDC JWT, scopes et tenant dérivé du jeton (ne jamais faire confiance à un tenant_id fourni seul). API keys uniquement pour usages serveur à serveur encadrés, hachées, rotatives et scopées. Limites de débit par tenant et client.

| Méthode | Route | Fonction |
|---|---|---|
| GET/POST | /resources | Liste / création ressources |
| GET/POST | /services | Prestations et exigences |
| GET/POST | /jobs | Demandes d'intervention |
| POST | /availability/search | Recherche de créneaux faisables |
| POST | /appointments/holds | Pré-réservation avec expiration |
| POST | /appointments | Confirmation transactionnelle |
| PATCH | /appointments/{id} | Replanification avec version attendue |
| POST | /appointments/{id}/cancel | Annulation contrôlée |
| POST | /assignments/suggest | Propositions classées et expliquées |
| POST | /assignments/{id}/approve | Validation humaine |
| POST | /planning/optimize | Démarrage optimisation asynchrone |
| GET | /planning/optimizations/{run_id} | État et propositions |
| POST | /planning/optimizations/{run_id}/apply | Application contrôlée |
| POST | /planning/simulate | Simulation sans mutation |
| GET/POST | /rule-sets | Gestion des règles |
| POST | /rule-sets/{id}/validate | Validation et test |
| POST | /rule-sets/{id}/publish | Publication versionnée |
| GET/POST | /webhooks | Configuration événements |
| GET | /audit-events | Audit autorisé |

**Conventions :** `Idempotency-Key` obligatoire sur créations sensibles, `If-Match`/version sur mutations concurrentes, `X-Request-Id`, pagination par curseur, erreurs RFC 9457 Problem Details, timestamps ISO 8601 avec offset, identifiants externes facultatifs par connecteur.

### 6.1 Recherche de disponibilité — requête
```json
{
  "service_id":"svc_maintenance_gaz",
  "location":{"latitude":48.5404,"longitude":2.6550},
  "window":{"from":"2026-11-03T00:00:00+01:00","to":"2026-11-08T00:00:00+01:00"},
  "duration_minutes":90,
  "required_resource_count":1,
  "limit":10
}
```
Réponse : `slots[]` contenant start/end, `candidate_resource_ids` si autorisés, score, `rule_set_version`, `expires_at` et `explanations[]`. Un créneau affiché n'est pas une garantie avant confirmation transactionnelle.

### 6.2 Confirmation
```json
{
  "hold_token":"opaque-token",
  "job_id":"job_123",
  "customer":{"external_ref":"CRM-778"},
  "approval_mode":"according_to_policy"
}
```
Retour `201` + rendez-vous, ou `409` si capacité perdue ; la création est idempotente. Un hold expire et ne réserve pas indéfiniment la capacité.

### 6.3 Webhooks
`appointment.created`, `appointment.rescheduled`, `appointment.cancelled`, `assignment.proposed`, `assignment.approved`, `assignment.auto_confirmed`, `optimization.completed`, `optimization.failed`. Livraison au moins une fois, signature HMAC, horodatage, ID d'événement, anti-rejeu, retries exponentiels et dead-letter queue ; consommateurs idempotents.

## 7. Interfaces

**Dispatch :** planning jour/semaine par ressource, liste non affectées, filtres métier/compétence/zone, carte, trajets, conflits, suggestions, validation, glisser-déposer avec revalidation serveur, comparaison avant/après, historique.

**Booking :** parcours prestation → adresse → créneaux → coordonnées → confirmation ; design responsive et personnalisable par tenant, widget embarquable, liens signés, anti-spam, accessibilité WCAG 2.2 AA visée, RGPD et consentements appropriés.

**Admin :** référentiels, règles versionnées, horaires, SLA, modes assisté/auto, seuils d'approbation, API clients, webhooks, observabilité et quotas.

**Langues :** fr, en, de, pt, it, es, el ; dates et fuseaux localisés. Les langues pourront être livrées progressivement sous réserve de traduction et recette.

## 8. Intégration GoPaaS et applications tierces

- GoPaaS demeure système de référence possible pour clients, affaires et interventions ; Scheduler référence les objets par external_ref et synchronise via API/webhooks.
- Prévoir adaptateur GoPaaS (PHP/MariaDB) sans accès direct aux tables Scheduler.
- Scheduler est système de référence des réservations et affectations qu'il confirme, sauf contrat d'intégration spécifique explicite.
- Définir ownership, mapping d'identifiants, déduplication, reprise après incident et politique de résolution des conflits.
- Compatible futur GoPaaS Hub : identité fédérée, organisations, souscriptions et consommation, sans dépendance bloquante en V1.

## 9. Sécurité, fiabilité, conformité

- TLS, chiffrement au repos selon hébergement, secrets hors code, RBAC/ABAC, journal d'audit, MFA administrateurs, contrôle tenant systématique.
- Protection contre SSRF sur webhooks, listes de destinations autorisées selon politique, limites de payload, validation stricte, rotation des secrets.
- Minimisation des données personnelles, durées de conservation configurées, export/suppression, sous-traitance RGPD et hébergement adaptés au secteur ; si santé, évaluer les obligations HDS et données de santé avant commercialisation.
- Sauvegardes testées, PRA/PCA, monitoring métriques/traces/logs corrélés, alertes saturation des workers, gestion de reprise et outbox.
- Tests de concurrence, charges, isolation multi-tenant, DST/changement d'heure, permissions, expiration des habilitations et échecs fournisseur cartographique.

## 10. Critères de recette indispensables

1. Deux demandes concurrentes ne peuvent confirmer la même ressource exclusive sur le même intervalle.
2. Une ressource sans compétence ou habilitation valide est toujours exclue.
3. Un trajet requis entre deux missions est intégré aux contraintes temporelles.
4. Le mode assisté ne confirme aucune affectation sans approbation autorisée.
5. Le mode automatique respecte les politiques, seuils et exclusions, sinon escalade.
6. Une simulation ne modifie aucune donnée métier.
7. Chaque proposition expose raisons de sélection et d'exclusion, version des règles et score.
8. Un utilisateur d'un tenant ne peut lire ni modifier les objets d'un autre tenant.
9. Les retries webhook ne créent pas de doublons côté consommateur conforme.
10. Les changements d'heure, annulations, absences et certifications expirées sont correctement traités.
11. L'intégration GoPaaS fonctionne sans couplage direct aux bases.
12. Le portail Booking fonctionne sur mobile et bloque la double confirmation.

## 11. Questions à valider avant industrialisation

Volumétrie (ressources/tenant, interventions/jour, simultanéité), pays et réglementation, fournisseurs de cartes, niveau de SLA, stratégies de priorité, données de santé éventuelles, hébergement, coût cible par optimisation, politiques d'annulation et responsabilité de la donnée entre GoPaaS et Scheduler.
