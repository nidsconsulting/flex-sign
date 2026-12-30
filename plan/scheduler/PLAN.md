# PLAN.md — GoPaaS Scheduler / Cursor

> **Instruction à Cursor / Claude Code :** travailler par phases ; inspecter le dépôt existant avant toute modification ; ne pas supposer que GoPaaS Hub ou Sign est disponible. Lire `CDC_TECHNIQUE.md` comme source fonctionnelle. Proposer les écarts, produire les migrations et tests, puis demander validation avant chaque changement d'architecture majeur.

## Décisions actées
- Produit SaaS autonome multi-tenant, API-first, interopérable avec GoPaaS et tiers.
- Modes **assisté** et **automatique** configurables par tenant, service et criticité.
- Contraintes hard jamais compensées par scoring soft.
- Recherche de créneaux déterministe ; optimisation de lots par OR-Tools.
- Réservation transactionnelle, idempotente, avec revalidation.
- Portail Booking public et console Dispatch distincts, même moteur.

## Monorepo cible (à adapter après audit)
```text
apps/
  web-dispatch/          # React TS FullCalendar
  web-booking/           # React TS réservation
  api/                   # NestJS REST OpenAPI
  optimizer/             # Python OR-Tools, API interne
packages/
  contracts/             # OpenAPI, JSON Schema, événements
  ui/                    # composants partagés
  sdk-ts/                # client SDK généré
infra/
  docker/                # compose dev, healthchecks
  migrations/            # PostgreSQL/PostGIS
  observability/         # métriques et traces
docs/
  adr/                   # décisions d'architecture
  integrations/          # mapping GoPaaS
  runbooks/              # exploitation
```

## Phase 0 — Audit et contrats (estimation 2 semaines)
- [ ] Examiner code et dépendances existants ; dresser matrice de réutilisation GoPaaS.
- [ ] Rédiger ADR : tenant isolation, authentification OIDC, stockage des temps, propriété des données, communication API↔optimizer.
- [ ] Établir modèles OpenAPI 3.1 et schémas JSON pour règles/événements.
- [ ] Définir métriques, jeux de données pilote et critères de performance.
- [ ] Créer Docker Compose dev (PostgreSQL/PostGIS, Redis, API, optimizer, UI).
**Gate :** ADR approuvés, API contractuelle validée, environnement local reproductible.

## Phase 1 — Domain Core (estimation 3–4 semaines)
- [ ] Migrations tenant, users, memberships, resources, skills, certifications, locations, services, calendars, jobs, appointments, assignments.
- [ ] RLS PostgreSQL ou stratégie équivalente vérifiée par tests ; isolation tenant end-to-end.
- [ ] CRUD ressources/services, horaires récurrents, exceptions, fuseaux horaires.
- [ ] Moteur de contraintes strictes : compétences, habilitations, fenêtres, capacité, zones, temps de trajet.
- [ ] Recherche `/v1/availability/search` et explications.
- [ ] Holds TTL, confirmation transactionnelle, idempotence et protection contre doubles réservations.
- [ ] Tests unitaires, intégration et concurrence.
**Gate :** recette cas 1, 2, 3, 8, 10 du CDC ; documentation API publiée.

## Phase 2 — Dispatch assisté et intégration GoPaaS (estimation 3–4 semaines)
- [ ] Vue calendrier jour/semaine, ressources, non-affectées, filtres.
- [ ] Suggestions d'affectation et scores ; workflow approbation.
- [ ] Déplacement manuel avec validation serveur et gestion des conflits.
- [ ] Adaptateur GoPaaS : mapping ID, synchronisation jobs et webhooks signés.
- [ ] Audit de toutes mutations et écran d'explication des décisions.
**Gate :** scénario pilote complet de l'intervention GoPaaS jusqu'à confirmation.

## Phase 3 — Automatisation contrôlée (estimation 2–3 semaines)
- [ ] Politique `assisted|automatic`, seuils, exceptions et escalade.
- [ ] Registre de règles typées, versions immuables, validation et publication.
- [ ] Worker asynchrone d'affectation, limites, retries, dead-letter queue.
- [ ] Tests comparatifs assisté/auto ; aucune mutation non autorisée.
**Gate :** recette cas 4, 5, 6, 7 ; rollback de configuration documenté.

## Phase 4 — Booking externe (estimation 3–4 semaines)
- [ ] Portail public responsive : prestation, lieu, créneau, coordonnées, confirmation.
- [ ] Branding tenant, locale, fuseaux, emails transactionnels et liens signés.
- [ ] Widget embarquable, politique CORS/CSP, anti-abus, accessibilité.
- [ ] Annulation/reprogrammation et webhooks.
**Gate :** parcours de réservation mobile et API tierce sans GoPaaS installé.

## Phase 5 — Optimisation avancée (estimation 4–6 semaines)
- [ ] Service Python OR-Tools CP-SAT pour affectations en lot.
- [ ] Routing et matrices de trajets ; limites de calcul, timeouts, résultats faisables.
- [ ] `/v1/planning/optimize`, état de run, simulation et application transactionnelle.
- [ ] Comparatif avant/après : SLA, kilomètres, coût, charge, affectations.
- [ ] Explicabilité et seuil de validation avant application.
**Gate :** benchmark pilote, gains mesurés et stabilité sous charge.

## Dépendances et risques
- **Critique :** concurrence sur capacité, DST, fuite inter-tenant, estimation trajets, règles contradictoires.
- **Produit :** collecte de règles métier réelles auprès de 2–3 clients pilotes avant généralisation.
- **Architecture :** ne pas rendre Scheduler dépendant de Hub pour fonctionner ; prévoir fédération future.
- **Optimisation :** ne pas promettre l'optimum global ; journaliser timeouts et solutions partielles.
- **Budget :** coûts API cartographie, calcul solveur, notifications et stockage.

## Première itération à lancer dans Cursor
1. Auditer dépôt, versions et conventions ; ne pas écraser les modules existants.
2. Créer `docs/adr/0001-architecture.md` et `docs/adr/0002-multi-tenancy.md`.
3. Proposer le schéma relationnel SQL, index, contraintes d'exclusion et stratégie RLS.
4. Générer contrat OpenAPI minimal pour ressources, jobs, disponibilité, holds, rendez-vous.
5. Implémenter un vertical slice : créer ressource + compétence + calendrier → rechercher créneau → hold → confirmer, avec tests de concurrence.
6. Livrer une démonstration Docker locale et rapport de tests.

## Définition de terminé pour chaque tâche
Code typé, migration réversible, tests automatisés, logs corrélés, documentation, contrôle de sécurité tenant, cas d'erreur, et démonstration reproductible. Ne pas marquer une case cochée sans preuve dans le dépôt.

## Prompt de démarrage Cursor
```text
Agis comme architecte logiciel senior SaaS multi-tenant et spécialiste de planification opérationnelle. Lis PLAN.md et CDC_TECHNIQUE.md. Commence par auditer le dépôt sans modifier le code. Présente les écarts, les ADR nécessaires, le modèle SQL et les contrats OpenAPI de la Phase 0. Attends ma validation avant d'implémenter. Respecte l'indépendance API-first de Scheduler, la séparation hard/soft et les garanties transactionnelles anti-double réservation.
```
