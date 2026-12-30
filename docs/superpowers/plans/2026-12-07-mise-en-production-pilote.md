# Mise en production GoPaaS Sign (pilote) — plan d'implémentation

> **Pour les agents :** SOUS-COMPÉTENCE REQUISE : superpowers:subagent-driven-development (recommandé) ou superpowers:executing-plans pour exécuter ce plan tâche par tâche. Les étapes utilisent des cases à cocher (`- [ ]`).

**Objectif :** rendre GoPaaS Sign déployable et exploitable en production sur un serveur OVH partagé (Docker Compose), pour un client pilote qui l'utilise via l'API REST depuis GoPaaS et via la console web.

**Architecture :** un projet Compose `infra/prod/` (gateway nginx servant le build Vite et routant `/api`, API NestJS, worker BullMQ, PostgreSQL, Redis, service `migrate`) exposé uniquement sur `127.0.0.1`, derrière le reverse proxy existant du serveur. Documents, preuves et sauvegardes sur OVH Object Storage. Un nouveau paquet partagé `@gopaas-sign/server-runtime` centralise ce que l'API et le worker dupliquent aujourd'hui (validation de configuration, clé de scellement, politique d'URL webhook).

**Stack :** Node 20, pnpm 9 / turbo, NestJS 10, BullMQ, Prisma 6 + PostgreSQL 16 (RLS), Redis 7, Vite/React, nginx 1.27, Docker Compose v2, GitHub Actions + GHCR, vitest, Playwright, k6, `age` (chiffrement des sauvegardes), `aws` CLI (S3).

**Spec :** `docs/superpowers/specs/2026-12-07-mise-en-production-pilote-design.md`

## Contraintes globales

- `NODE_ENV=production` sur l'instance réelle ; tout garde-fou « production » s'active sur cette valeur.
- Aucun changement cassant de `/api/v1` ni du SDK PHP.
- Sign ne publie aucun port public : gateway lié à `127.0.0.1:8480` (production) et `127.0.0.1:8481` (préproduction). Les ports 80/443 appartiennent au proxy existant.
- Rôle PostgreSQL d'exécution : `gopaas_sign_app` (API et worker). Rôle propriétaire `gopaas_sign` : migrations, RLS, amorçage, sauvegarde uniquement.
- Aucune valeur de développement en production : `test`, `change_me_in_prod`, `change-me…`, `PLATFORM_SEAL_KID` `dev-local` ou `dev`, la clé Ed25519 de `.env.example`.
- Limite d'upload : 20 Mo partout (gateway nginx `client_max_body_size 20m`, API multer `20 * 1024 * 1024`).
- Sauvegardes : 30 quotidiennes + 12 mensuelles, chiffrées avec `age`, dans un bucket distinct du bucket documents.
- Webhooks : hôtes internes autorisés par `WEBHOOK_ALLOWED_INTERNAL_HOSTS` (liste séparée par des virgules, correspondance exacte, insensible à la casse) ; loopback et `169.254.0.0/16` toujours refusés.
- Inscription publique : `SIGNUP_ENABLED`, faux par défaut quand `NODE_ENV=production`, vrai sinon.
- Images : `${IMAGE_REGISTRY}/gopaas-sign-{api,worker,gateway}:${IMAGE_TAG}` (GHCR).
- Messages visibles par l'utilisateur ajoutés : clés i18n dans les 7 langues de `packages/i18n`.
- Commits fréquents, un par tâche au minimum, terminés par `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Travail sur la branche `feat/mise-en-production-pilote`.

## Points de vigilance (non couverts par les tests ordinaires)

1. **Clé de scellement collée dans le fichier d'environnement** avec de vrais retours à la ligne ou avec des `\n` littéraux : les deux doivent donner la même clé. → test dans la tâche 2.
2. **Hôte webhook autorisé qui résout vers loopback ou une adresse de métadonnées** (DNS piégé, `localhost.` avec point final, majuscules) : refus. → tests dans la tâche 3.
3. **PDF de 21 Mo** envoyé via le gateway : réponse 413 JSON lisible par le SDK, pas une page HTML nginx ni une 500. → vérification dans la tâche 9.
4. **Restauration sur un serveur vierge** où le rôle `gopaas_sign_app` n'existe pas : le script recrée rôle et droits avant les données. → test de restauration dans la tâche 11.
5. **Migration qui échoue pendant un déploiement** : l'API et le worker ne démarrent pas sur la nouvelle image (l'ancienne reste en place). → vérification dans la tâche 9.

---

### Task 0: branche de travail

- [ ] **Étape 1 :** `git checkout -b feat/mise-en-production-pilote` puis `pnpm install && pnpm test` — attendu : la suite actuelle passe (référence avant modifications ; noter tout échec préexistant dans le message de commit de la tâche 1).

---

### Task 1: paquet `@gopaas-sign/server-runtime` et validation de la configuration de production

**Fichiers :**
- Créer : `packages/server-runtime/package.json` (CommonJS, sans `"type": "module"`, `main: dist/index.js`, `types: dist/index.d.ts`, scripts `build`/`typecheck`/`lint`/`test` comme `packages/contracts`), `packages/server-runtime/tsconfig.json` (`module: commonjs`), `packages/server-runtime/src/index.ts`, `packages/server-runtime/src/production-config.ts`
- Tester : `packages/server-runtime/src/production-config.test.ts` (inclus par le `vitest.config.ts` racine)
- Modifier : `apps/api/package.json`, `apps/worker/package.json` (dépendance `"@gopaas-sign/server-runtime": "workspace:*"`), `apps/api/src/main.ts`, `apps/worker/src/main.ts`, `.env.example`

**Interfaces :**
- Produit :
  - `type ServiceName = 'api' | 'worker'`
  - `class ProductionConfigError extends Error { readonly problems: string[] }`
  - `assertProductionEnv(env: NodeJS.ProcessEnv, service: ServiceName): void` — ne fait rien si `env.NODE_ENV !== 'production'` ; sinon lève `ProductionConfigError` avec **tous** les problèmes d'un coup.
  - `isSignupEnabled(env: NodeJS.ProcessEnv): boolean`

Variables obligatoires en production :
- communes : `DATABASE_URL`, `REDIS_URL`, `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `PLATFORM_ED25519_PRIVATE_KEY`, `PLATFORM_SEAL_KID`
- `api` : `CORS_ORIGIN`, `PUBLIC_BASE_URL`, `TRUST_PROXY_HOPS`
- `worker` : `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM`, `PUBLIC_PORTAL_BASE_URL`

Règles supplémentaires : aucune valeur égale à `test`, `change_me_in_prod` ou commençant par `change-me` ; utilisateur de `DATABASE_URL` = `gopaas_sign_app` ; `PLATFORM_SEAL_KID` ∉ {`dev-local`, `dev`} ; `CORS_ORIGIN`, `PUBLIC_BASE_URL`, `PUBLIC_PORTAL_BASE_URL` en `https://`.

- [ ] **Étape 1 : tests en échec**

```ts
describe('assertProductionEnv', () => {
  it('ignore les environnements hors production', () => {
    expect(() => assertProductionEnv({ NODE_ENV: 'development' }, 'api')).not.toThrow();
  });
  it('liste toutes les variables manquantes en une fois', () => {
    try { assertProductionEnv({ NODE_ENV: 'production' }, 'worker'); throw new Error('no throw'); }
    catch (e) {
      expect(e).toBeInstanceOf(ProductionConfigError);
      expect((e as ProductionConfigError).problems).toEqual(
        expect.arrayContaining(['missing:DATABASE_URL', 'missing:SMTP_HOST', 'missing:PUBLIC_PORTAL_BASE_URL']),
      );
    }
  });
  it('refuse les valeurs de développement', () => { /* S3_ACCESS_KEY_ID=test → 'dev-value:S3_ACCESS_KEY_ID' ; PLATFORM_SEAL_KID=dev-local → 'dev-value:PLATFORM_SEAL_KID' */ });
  it('refuse le rôle propriétaire', () => { /* DATABASE_URL=postgresql://gopaas_sign:x@db/gopaas_sign → 'db-role:DATABASE_URL' */ });
  it('exige https pour les URL publiques', () => { /* CORS_ORIGIN=http://… → 'not-https:CORS_ORIGIN' */ });
  it('accepte un environnement complet valide', () => { /* fixture validProdEnv('api') → not.toThrow */ });
});
describe('isSignupEnabled', () => {
  it('faux par défaut en production, vrai sinon, surchargé par SIGNUP_ENABLED', () => {
    expect(isSignupEnabled({ NODE_ENV: 'production' })).toBe(false);
    expect(isSignupEnabled({ NODE_ENV: 'development' })).toBe(true);
    expect(isSignupEnabled({ NODE_ENV: 'production', SIGNUP_ENABLED: 'true' })).toBe(true);
    expect(isSignupEnabled({ NODE_ENV: 'development', SIGNUP_ENABLED: 'false' })).toBe(false);
  });
});
```

Codes de problème : `missing:<VAR>`, `dev-value:<VAR>`, `db-role:DATABASE_URL`, `not-https:<VAR>`.

- [ ] **Étape 2 :** `pnpm vitest run packages/server-runtime` — attendu : ÉCHEC (module introuvable).
- [ ] **Étape 3 :** implémenter `production-config.ts`, exporter depuis `index.ts`.
- [ ] **Étape 4 :** `pnpm vitest run packages/server-runtime` — attendu : SUCCÈS.
- [ ] **Étape 5 :** appeler `assertProductionEnv(process.env, 'api')` en première ligne de `bootstrap()` (`apps/api/src/main.ts`) et `assertProductionEnv(process.env, 'worker')` en tête de `apps/worker/src/main.ts` ; en cas d'erreur, afficher `problems` sur stderr et `process.exit(1)`. Documenter les nouvelles variables (`PUBLIC_BASE_URL`, `TRUST_PROXY_HOPS`, `SIGNUP_ENABLED`, `WEBHOOK_ALLOWED_INTERNAL_HOSTS`, `SMTP_SECURE`) dans `.env.example`.
- [ ] **Étape 6 :** `pnpm install && pnpm build && pnpm typecheck` — attendu : succès (turbo construit `server-runtime` avant les apps).
- [ ] **Étape 7 :** commit `feat(server-runtime): validation de la configuration de production`.

---

### Task 2: clé de scellement — refus en production, source unique, clé publique publiée

**Fichiers :**
- Créer : `packages/server-runtime/src/seal-key.ts`, `scripts/generate-seal-key.mjs`
- Tester : `packages/server-runtime/src/seal-key.test.ts`, `apps/api/test/evidence-public-key.spec.ts`
- Modifier : `apps/api/src/evidence/evidence.service.ts:127-160` (supprimer `resolveKeyPair` local), `apps/worker/src/processors/evidence.processor.ts:97-109`, contrôleur evidence de l'API (nouvelle route)

**Interfaces :**
- Produit :
  - `interface SealKey { privatePem: string; publicPem: string; kid: string }`
  - `resolveSealKey(env: NodeJS.ProcessEnv): SealKey` — normalise les `\n` littéraux ; en production, lève une `Error('SEAL_KEY_MISSING')` si absente, `Error('SEAL_KEY_DEV')` si c'est la clé de `.env.example` (comparaison de l'empreinte SHA-256 de la clé publique avec la constante `DEV_SEAL_PUBLIC_KEY_SHA256`) ; hors production, sans clé, génère une paire éphémère mise en cache pour la durée du processus (comportement actuel) avec `kid` `dev-local`.
  - Route publique `GET /api/v1/evidence/public-key` → `200 { kid: string, alg: 'Ed25519', public_key_pem: string }`.
- `scripts/generate-seal-key.mjs` : affiche une clé PKCS8 PEM sur une ligne (`\n` littéraux), son `kid` proposé (`seal-YYYYMMDD`) et l'empreinte de la clé publique.

- [ ] **Étape 1 : tests en échec**

```ts
it('lit une clé avec des \\n littéraux et avec de vrais retours à la ligne de la même façon', () => {
  const pem = generatePem();
  const a = resolveSealKey({ NODE_ENV: 'production', PLATFORM_ED25519_PRIVATE_KEY: pem.replace(/\n/g, '\\n'), PLATFORM_SEAL_KID: 'seal-1' });
  const b = resolveSealKey({ NODE_ENV: 'production', PLATFORM_ED25519_PRIVATE_KEY: pem, PLATFORM_SEAL_KID: 'seal-1' });
  expect(a.publicPem).toBe(b.publicPem);
});
it('refuse l’absence de clé en production', () => {
  expect(() => resolveSealKey({ NODE_ENV: 'production' })).toThrow('SEAL_KEY_MISSING');
});
it('refuse la clé de .env.example en production', () => { /* clé copiée de .env.example → 'SEAL_KEY_DEV' */ });
it('génère une clé éphémère stable pour le processus hors production', () => {
  expect(resolveSealKey({}).publicPem).toBe(resolveSealKey({}).publicPem);
});
```

`apps/api/test/evidence-public-key.spec.ts` : la route renvoie `kid` et une clé publique qui vérifie une signature produite avec la clé privée configurée.

- [ ] **Étape 2 :** lancer les deux fichiers — attendu : ÉCHEC.
- [ ] **Étape 3 :** implémenter `seal-key.ts` ; remplacer la logique dupliquée de l'API et du worker par `resolveSealKey(process.env)` ; ajouter la route ; écrire le script de génération.
- [ ] **Étape 4 :** `pnpm vitest run packages/server-runtime && pnpm --filter @gopaas-sign/api test && pnpm test:simulation` — attendu : SUCCÈS (dont `evidence-export.simulation.test.ts`).
- [ ] **Étape 5 :** commit `feat(evidence): clé de scellement obligatoire en production et publiée`.

---

### Task 3: politique d'URL webhook partagée et hôtes internes autorisés

**Fichiers :**
- Créer : `packages/server-runtime/src/webhook-url-policy.ts`
- Tester : `packages/server-runtime/src/webhook-url-policy.test.ts` ; adapter `apps/api/test/webhooks-ssrf.spec.ts`
- Modifier : `apps/api/src/webhooks/webhooks.service.ts:24-74` (`assertSafeWebhookUrl`, `isPrivateIp` délèguent), `apps/worker/src/processors/webhook.processor.ts:6-19,55-63`

**Interfaces :**
- Produit :
  - `type WebhookUrlVerdict = { ok: true; internal: boolean } | { ok: false; code: 'INVALID_WEBHOOK_URL' | 'WEBHOOK_HTTPS_REQUIRED' | 'WEBHOOK_PRIVATE_HOST' | 'WEBHOOK_PRIVATE_IP' | 'WEBHOOK_FORBIDDEN_ADDRESS' }`
  - `parseAllowedInternalHosts(raw: string | undefined): string[]` — minuscules, sans espaces ni point final, entrées vides ignorées.
  - `checkWebhookUrl(url: string, allowed: string[]): WebhookUrlVerdict` — contrôle statique (API à l'enregistrement, worker avant envoi). Hôte autorisé : `http:` et `https:` acceptés, `internal: true`. Autres hôtes : règles actuelles inchangées (https obligatoire, pas de localhost/.local/IP privée).
  - `checkResolvedAddress(host: string, address: string, allowed: string[]): WebhookUrlVerdict` — après résolution DNS dans le worker. Loopback (`127.0.0.0/8`, `::1`), `0.0.0.0`, `169.254.0.0/16` et `fe80::/10` → `WEBHOOK_FORBIDDEN_ADDRESS` **même si l'hôte est autorisé** ; autres adresses privées → acceptées seulement si l'hôte est autorisé.
  - `isPrivateIp(ip: string): boolean` (déplacé tel quel, couvre aussi `::ffff:10.x` etc.).
- Le code d'erreur API reste un `BadRequestException({ code, message })` (contrat inchangé).

- [ ] **Étape 1 : tests en échec**

```ts
const allowed = parseAllowedInternalHosts(' GoPaaS-App.internal , 172.18.0.5 ,');
expect(allowed).toEqual(['gopaas-app.internal', '172.18.0.5']);
expect(checkWebhookUrl('http://gopaas-app.internal/hook', allowed)).toEqual({ ok: true, internal: true });
expect(checkWebhookUrl('http://GOPAAS-APP.internal./hook', allowed)).toEqual({ ok: true, internal: true });
expect(checkWebhookUrl('http://other.internal/hook', allowed)).toMatchObject({ ok: false, code: 'WEBHOOK_HTTPS_REQUIRED' });
expect(checkWebhookUrl('https://10.0.0.8/hook', allowed)).toMatchObject({ ok: false, code: 'WEBHOOK_PRIVATE_IP' });
expect(checkResolvedAddress('gopaas-app.internal', '172.18.0.9', allowed)).toEqual({ ok: true, internal: true });
expect(checkResolvedAddress('gopaas-app.internal', '127.0.0.1', allowed)).toMatchObject({ code: 'WEBHOOK_FORBIDDEN_ADDRESS' });
expect(checkResolvedAddress('gopaas-app.internal', '169.254.169.254', allowed)).toMatchObject({ code: 'WEBHOOK_FORBIDDEN_ADDRESS' });
expect(checkResolvedAddress('example.com', '192.168.1.4', [])).toMatchObject({ code: 'WEBHOOK_PRIVATE_IP' });
expect(checkWebhookUrl('https://example.com/hook', [])).toEqual({ ok: true, internal: false });
```

- [ ] **Étape 2 :** `pnpm vitest run packages/server-runtime` — attendu : ÉCHEC.
- [ ] **Étape 3 :** implémenter ; brancher API (`WEBHOOK_ALLOWED_INTERNAL_HOSTS` lu une fois au constructeur) et worker (contrôle statique puis `lookup` + `checkResolvedAddress` ; erreur levée = `code`). Supprimer les deux `isPrivateIp` locaux.
- [ ] **Étape 4 :** `pnpm vitest run packages/server-runtime && pnpm --filter @gopaas-sign/api test` — attendu : SUCCÈS, anciens tests SSRF inchangés dans leur intention.
- [ ] **Étape 5 :** commit `feat(webhooks): hôtes internes autorisés par configuration`.

---

### Task 4: inscription fermée et amorçage d'organisation

**Fichiers :**
- Créer : `scripts/bootstrap-org.ts`, `apps/api/test/signup-disabled.spec.ts`
- Modifier : `apps/api/src/identity/identity.controller.ts:74` (`register`), `apps/api/src/tenancy/tenancy.controller.ts:36` (`create`), `apps/api/src/identity/identity.controller.ts` (nouvelle route), `apps/web/src/App.tsx:23`, `apps/web/src/pages/LoginPage.tsx:80`, `packages/i18n` (clé `auth.signupDisabled` ×7), `package.json` racine (script `bootstrap:org`)

**Interfaces :**
- Consomme : `isSignupEnabled(env)` (tâche 1).
- Produit :
  - Quand `isSignupEnabled` est faux : `POST /api/v1/auth/register` et `POST /api/v1/organizations` → `403 { code: 'SIGNUP_DISABLED', message }`. Les invitations (`POST /organizations/invitations` et leur acceptation) restent actives.
  - `GET /api/v1/auth/options` (public) → `200 { signup_enabled: boolean }`. La console masque le lien et la route `/register` si `signup_enabled` est faux.
  - `pnpm bootstrap:org --name "<org>" --admin-email <email> [--locale fr]` : exécuté avec `DATABASE_URL` du rôle propriétaire ; crée l'organisation et l'utilisateur `owner` avec un mot de passe aléatoire de 24 caractères affiché une seule fois ; idempotent : si l'email est déjà `owner` d'une organisation de ce nom, n'écrit rien et affiche les identifiants existants (sans mot de passe). Réutilise `TenancyService`/`IdentityService` ou leurs fonctions Prisma sous-jacentes plutôt que de dupliquer la création.

- [ ] **Étape 1 :** tests en échec dans `signup-disabled.spec.ts` (Nest `Test.createTestingModule` comme les specs existantes) : avec `NODE_ENV=production` et sans `SIGNUP_ENABLED`, `register` → 403 `SIGNUP_DISABLED` ; `POST /organizations` → 403 ; `GET /auth/options` → `{ signup_enabled: false }` ; avec `SIGNUP_ENABLED=true` → `register` fonctionne.
- [ ] **Étape 2 :** `pnpm --filter @gopaas-sign/api test` — attendu : ÉCHEC.
- [ ] **Étape 3 :** implémenter garde, route, masquage console, clé i18n, script d'amorçage.
- [ ] **Étape 4 :** `pnpm --filter @gopaas-sign/api test && pnpm --filter @gopaas-sign/web test && pnpm test:simulation` — attendu : SUCCÈS (les simulations tournent hors production, inscription ouverte).
- [ ] **Étape 5 :** vérification manuelle : base locale, `pnpm bootstrap:org --name "Pilote" --admin-email admin@pilote.test` deux fois → première fois création + mot de passe, seconde fois « déjà présent ». Connexion console avec ce compte → MFA demandée.
- [ ] **Étape 6 :** commit `feat(identity): inscription fermée en production et amorçage d'organisation`.

---

### Task 5: API et worker sous le rôle `gopaas_sign_app`

**Fichiers :**
- Modifier : `prisma/sql/rls.sql:10-12` (créer le rôle **sans** mot de passe : `CREATE ROLE gopaas_sign_app LOGIN`), `scripts/apply-rls.ps1` (fixe le mot de passe de dev `gopaas_sign_app_dev` après `rls.sql`), `.github/workflows/ci.yml` (idem), `.env.example` (commentaire `DATABASE_URL` app + `DATABASE_URL_OWNER`)
- Créer : `prisma/sql/auth-lookups.sql`, `apps/worker/src/db.ts`
- Modifier : `apps/api/src/common/guards/api-key-auth.guard.ts:38`, `apps/api/src/public-signing/public-signing.service.ts:29,345`, tout autre chemin trouvé à l'étape 2, `apps/worker/src/processors/pdf.processor.ts`, `apps/worker/src/processors/evidence.processor.ts`

**Interfaces :**
- Produit :
  - Fonctions SQL `SECURITY DEFINER` (propriétaire `gopaas_sign`, `SET search_path = public`, `EXECUTE` accordé à `gopaas_sign_app` seulement), une par recherche « avant authentification » où l'organisation n'est pas encore connue. Connues d'avance :
    - `auth_api_credential_candidates(p_prefix text) RETURNS TABLE(id uuid, organization_id uuid, secret_hash text, scopes text[], revoked_at timestamptz)` — colonnes alignées sur ce que lit le guard aujourd'hui.
    - `auth_recipient_session_by_token_hash(p_token_hash text) RETURNS TABLE(id uuid, organization_id uuid)`
    - `auth_memberships_for_user(p_user_id uuid) RETURNS TABLE(organization_id uuid, role text)` si le sélecteur d'organisation ou le guard de session lit `membership` sans contexte.
    - Chaque fonction ne renvoie que l'identifiant d'organisation et les colonnes nécessaires à la décision d'accès ; la suite de la requête se fait dans `prisma.withOrganization(orgId, …)`.
  - `apps/worker/src/db.ts` : `export const prisma: PrismaClient` (instance unique) et `withOrganization<T>(organizationId: string, fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T>` — même mécanique que `PrismaService.withOrganization`. Tous les accès base des processors passent par là (les jobs portent déjà `organizationId`).
  - Ordre d'application en base : `prisma migrate deploy` → `rls.sql` → `auth-lookups.sql` → `ALTER ROLE gopaas_sign_app PASSWORD …`.

- [ ] **Étape 1 :** base locale propre : `pnpm exec prisma migrate deploy`, `.\scripts\apply-rls.ps1` (mis à jour pour appliquer aussi `auth-lookups.sql` et le mot de passe de dev).
- [ ] **Étape 2 (test en échec) :** démarrer l'API et le worker avec `DATABASE_URL=postgresql://gopaas_sign_app:gopaas_sign_app_dev@localhost:5432/gopaas_sign?schema=public`, puis `pnpm test:simulation && pnpm test:pentest`. Attendu : ÉCHECS sur les chemins pré-authentification (clé API, portail signataire, éventuellement memberships) et dans le worker. Noter chaque requête en cause.
- [ ] **Étape 3 :** écrire `auth-lookups.sql` et adapter chaque chemin listé ; introduire `apps/worker/src/db.ts` et y faire passer les processors.
- [ ] **Étape 4 :** relancer l'étape 2 — attendu : SUCCÈS complet. Puis `pnpm test:rls` — SUCCÈS. Vérifier en `psql` en tant que `gopaas_sign_app` : `SELECT count(*) FROM document;` sans contexte → `0`.
- [ ] **Étape 5 :** commit `feat(db): exécution API/worker sous gopaas_sign_app`.

---

### Task 6: API derrière proxy — `trust proxy`, CORS strict, santé

**Fichiers :**
- Créer : `apps/api/src/health/health.module.ts`, `apps/api/src/health/health.controller.ts`
- Tester : `apps/api/test/health.spec.ts`, `apps/api/test/proxy-cors.spec.ts`
- Modifier : `apps/api/src/main.ts`, `apps/api/src/app.module.ts`

**Interfaces :**
- Produit :
  - `GET /api/v1/health` (public, non limité) → `200 { status: 'ok', db: 'ok', redis: 'ok' }` ; si un composant échoue (`SELECT 1` Prisma, `PING` Redis, délai 2 s chacun) → `503` avec `'error'` sur le composant.
  - `app.set('trust proxy', Number(process.env.TRUST_PROXY_HOPS ?? 0))` — valeur prévue en production : `2` (proxy du serveur → gateway → API).
  - CORS : `origin` = liste de `CORS_ORIGIN` ; en production, pas de repli `true`.

- [ ] **Étape 1 :** tests en échec : santé 200 avec dépendances simulées OK, 503 si `PING` Redis rejette ; avec `TRUST_PROXY_HOPS=2`, une requête venant de `10.0.0.2` (gateway) avec `X-Forwarded-For: 6.6.6.6, 1.2.3.4, 10.0.0.1` (valeur forgée par le client, IP réelle ajoutée par le proxy du serveur, IP du proxy ajoutée par le gateway) donne `req.ip === '1.2.3.4'` ; en production, une requête `Origin: https://evil.example` ne reçoit pas `Access-Control-Allow-Origin`.
- [ ] **Étape 2 :** `pnpm --filter @gopaas-sign/api test` — attendu : ÉCHEC.
- [ ] **Étape 3 :** implémenter.
- [ ] **Étape 4 :** relancer — attendu : SUCCÈS.
- [ ] **Étape 5 :** commit `feat(api): santé, trust proxy et CORS strict`.

---

### Task 7: limitation de débit et verrouillage OTP

**Fichiers :**
- Modifier : `apps/api/package.json` (`@nestjs/throttler`), `apps/api/src/app.module.ts`, `apps/api/src/identity/identity.controller.ts`, `apps/api/src/public-signing/public-signing.controller.ts`, `apps/api/src/public-signing/public-signing.service.ts:55-105`, `prisma/schema.prisma` (`RecipientSession.otpAttempts Int @default(0) @map("otp_attempts")`), `packages/i18n` (clé `signing.otpLocked` ×7)
- Créer : migration Prisma `otp_attempts`
- Tester : `apps/api/test/throttling.spec.ts`, `apps/api/test/otp-lock.spec.ts`

**Interfaces :**
- Limites (stockage mémoire du throttler — une seule instance d'API) :
  - global : 300 requêtes / 60 s / IP
  - `auth/login`, `auth/register`, `auth/forgot-password`, `auth/reset-password`, `auth/mfa/verify` : 10 / 60 s / IP
  - portail `:id/otp/request` : 3 / 600 s par session (clé = `:id`)
  - portail `:id/otp/verify` : 10 / 600 s par session
  - `health` exclu
  - `THROTTLE_DISABLED=true` désactive les limites pour les suites de simulation ; ignoré quand `NODE_ENV=production`
  - dépassement → `429 { code: 'RATE_LIMITED', message }`
- OTP : chaque échec de `verifyOtp` incrémente `otpAttempts` ; au 5ᵉ échec, `otpHash` est effacé et la réponse est `400 { code: 'OTP_LOCKED' }` ; un nouvel `otp/request` remet `otpAttempts` à 0.

- [ ] **Étape 1 :** tests en échec : 11ᵉ `login` en 60 s → 429 `RATE_LIMITED` ; 4ᵉ `otp/request` sur la même session → 429, une autre session n'est pas affectée ; 5 OTP faux → 5ᵉ réponse `OTP_LOCKED`, puis le bon code est refusé, puis après nouvel `otp/request` le nouveau code est accepté.
- [ ] **Étape 2 :** `pnpm --filter @gopaas-sign/api test` — attendu : ÉCHEC.
- [ ] **Étape 3 :** implémenter (migration générée par `pnpm db:migrate --name otp_attempts`).
- [ ] **Étape 4 :** `pnpm --filter @gopaas-sign/api test && pnpm test:simulation && pnpm test:pentest` — attendu : SUCCÈS (lancer les simulations avec `THROTTLE_DISABLED=true` ; ajouter à `throttling.spec.ts` un test : `NODE_ENV=production` + `THROTTLE_DISABLED=true` → le 11ᵉ `login` donne quand même 429).
- [ ] **Étape 5 :** commit `feat(security): limitation de débit et verrouillage OTP`.

---

### Task 8: images Docker de production

**Fichiers :**
- Modifier : `infra/docker/Dockerfile.api`, `infra/docker/Dockerfile.worker`
- Remplacer : `infra/docker/Dockerfile.web` → `infra/docker/Dockerfile.gateway` (supprimer `Dockerfile.web`, `infra/docker/web-static/`, `infra/docker/nginx-web.conf`)
- Créer : `infra/docker/gateway/nginx.conf`, `.dockerignore`
- Modifier : `infra/docker/docker-compose.yml` (profil `apps` pointe vers `Dockerfile.gateway`), `apps/api/src/documents/*` (limite multer 20 Mo si absente ou différente)

**Interfaces :**
- Images : `gopaas-sign-api`, `gopaas-sign-worker`, `gopaas-sign-gateway`.
- API/worker : multi-étapes, `pnpm install --frozen-lockfile` sans `|| true`, `pnpm --filter <app>... build` (inclut `server-runtime`, `contracts`), `pnpm deploy --prod` vers `/out`, étape finale `node:20-bookworm-slim` avec `USER node`, `CMD ["node", "dist/main.js"]`. L'image API contient aussi `prisma/` et le CLI Prisma (utilisée par le service `migrate` et `bootstrap:org`) ainsi que `scripts/bootstrap-org.ts` compilé ou exécutable via `tsx`.
- Gateway : étape build `pnpm --filter @gopaas-sign/web... build` avec `VITE_API_BASE_URL=/api/v1` ; étape finale `nginx:1.27-alpine` non-root (port 8080). `nginx.conf` : `client_max_body_size 20m` ; `location /api/` → `proxy_pass http://api:3000` avec `X-Forwarded-For $proxy_add_x_forwarded_for`, `X-Forwarded-Proto $http_x_forwarded_proto` ; `error_page 413` → JSON `{"code":"PAYLOAD_TOO_LARGE","message":"..."}` ; SPA `try_files $uri /index.html` ; en-têtes `X-Content-Type-Options nosniff`, `Referrer-Policy strict-origin-when-cross-origin`, `Content-Security-Policy frame-ancestors 'none'` ; `/healthz` → 200.

- [ ] **Étape 1 :** `docker build -f infra/docker/Dockerfile.api -t gopaas-sign-api:local .` (et worker, gateway) **avant** modification sur une copie volontairement cassée (erreur de type dans `apps/api/src/main.ts`) — attendu aujourd'hui : l'image API se construit quand même ou échoue tard ; après modification : le build échoue à l'étape `build`. Annuler la casse.
- [ ] **Étape 2 :** implémenter les trois Dockerfiles et `nginx.conf`.
- [ ] **Étape 3 :** construire les trois images — attendu : succès ; `docker run --rm gopaas-sign-api:local id -u` ≠ `0` ; `docker run --rm -p 8080:8080 gopaas-sign-gateway:local` puis `curl -s localhost:8080/ | grep -q '<div id="root">'`.
- [ ] **Étape 4 :** commit `build(docker): images de production api, worker, gateway`.

---

### Task 9: pile Compose de production, vhost du proxy, déploiement

**Fichiers :**
- Créer : `infra/prod/docker-compose.yml`, `infra/prod/.env.example`, `infra/prod/docker-compose.local-check.yml`, `infra/prod/scripts/migrate.sh`, `infra/prod/scripts/deploy.sh`, `infra/prod/proxy/nginx-vhost.conf.example`, `infra/prod/proxy/apache-vhost.conf.example`, `infra/prod/README.md`

**Interfaces :**
- Consomme : images de la tâche 8 ; ordre SQL de la tâche 5 ; `bootstrap:org` (tâche 4).
- `docker-compose.yml` : services `postgres` (16, volume `pgdata`, pas de port publié, `POSTGRES_USER=gopaas_sign`), `redis` (7, `appendonly yes`), `migrate` (image API, `command: /app/infra/prod/scripts/migrate.sh`, `restart: "no"`, env `DATABASE_URL_OWNER`, `APP_DB_PASSWORD`), `api` et `worker` (`depends_on: migrate: condition: service_completed_successfully`, `postgres`/`redis` `service_healthy`), `gateway` (`ports: ["127.0.0.1:${GATEWAY_PORT}:8080"]`). Tous : `restart: unless-stopped`, `env_file: ${ENV_FILE}`, limites `deploy.resources.limits` (api 768M, worker 768M, postgres 1G, redis 256M, gateway 128M), journalisation `json-file` `max-size: 10m`, `max-file: 5`. Healthchecks : api → `/api/v1/health`, gateway → `/healthz`.
- Nom de projet : `COMPOSE_PROJECT_NAME=gopaas-sign` (prod, `GATEWAY_PORT=8480`) ou `gopaas-sign-preprod` (`GATEWAY_PORT=8481`) ; même fichier, deux fichiers d'environnement `/opt/gopaas-sign/prod.env` et `/opt/gopaas-sign/preprod.env` (droits 600).
- `migrate.sh` : `prisma migrate deploy` → `rls.sql` → `auth-lookups.sql` → `ALTER ROLE gopaas_sign_app PASSWORD` (via `psql -v`, sans écho du mot de passe) ; `set -euo pipefail`.
- `deploy.sh <prod|preprod> <tag>` : écrit `IMAGE_TAG` dans le fichier d'env, `docker compose pull`, `docker compose up -d` (le `migrate` passe d'abord), attend `/api/v1/health` = 200 sur `127.0.0.1:${GATEWAY_PORT}` (90 s max), sinon remet le tag précédent, relance, sort en erreur. Garde le tag précédent dans `/opt/gopaas-sign/<env>.previous-tag`.
- `docker-compose.local-check.yml` : surcharge locale ajoutant `s3` (s3mock) et `mailpit`, `build:` au lieu de `image:`, pour valider la pile sur un poste.
- Exemples de vhost : TLS (Let's Encrypt géré par le proxy existant), HSTS `max-age=31536000`, `proxy_pass http://127.0.0.1:8480`, `X-Forwarded-For`, `X-Forwarded-Proto https`, `client_max_body_size 20m`.

- [ ] **Étape 1 :** écrire les fichiers.
- [ ] **Étape 2 :** `docker compose -f infra/prod/docker-compose.yml -f infra/prod/docker-compose.local-check.yml --env-file infra/prod/.env.local-check up -d --build` (fichier `.env.local-check` non versionné, `NODE_ENV=production`, URL `https://sign.localhost` factices, clé générée par `scripts/generate-seal-key.mjs`) — attendu : tous les services `healthy`, `migrate` sorti en 0.
- [ ] **Étape 3 :** `curl -s 127.0.0.1:8480/api/v1/health` → `{"status":"ok","db":"ok","redis":"ok"}` ; `curl -s 127.0.0.1:8480/ | grep '<div id="root">'` ; `curl -s 127.0.0.1:8480/api/v1/auth/options` → `{"signup_enabled":false}`.
- [ ] **Étape 4 (point de vigilance 3) :** upload d'un PDF de 21 Mo via `127.0.0.1:8480/api/v1/documents` avec une clé API → `413` et corps `{"code":"PAYLOAD_TOO_LARGE",…}`.
- [ ] **Étape 5 (point de vigilance 5) :** ajouter une migration volontairement invalide, reconstruire, `up -d` → `migrate` sort en erreur, `api` et `worker` ne redémarrent pas sur la nouvelle image, la santé reste 200 sur l'ancienne. Retirer la migration.
- [ ] **Étape 6 :** démarrage avec `PLATFORM_SEAL_KID=dev-local` → `api` et `worker` sortent en erreur avec `dev-value:PLATFORM_SEAL_KID` dans les logs.
- [ ] **Étape 7 :** `pnpm --filter @gopaas-sign/e2e test:e2e` avec `BASE_URL=http://127.0.0.1:8480` (adapter `playwright.config.ts` pour lire `BASE_URL` si ce n'est pas déjà le cas) sur `smoke.spec.ts` et `a11y-smoke.spec.ts` — attendu : SUCCÈS.
- [ ] **Étape 8 :** commit `feat(infra): pile Compose de production et déploiement`.

---

### Task 10: emails via SMTP OVH

**Fichiers :**
- Modifier : `apps/worker/src/processors/email.processor.ts:6-31`
- Créer : `apps/worker/src/smtp-options.ts`, `apps/worker/src/smtp-options.test.ts` ; `apps/worker/package.json` (`test: vitest run`, devDependency `vitest`)

**Interfaces :**
- Produit : `buildSmtpOptions(env: NodeJS.ProcessEnv): { host: string; port: number; secure: boolean; auth?: { user: string; pass: string }; requireTLS: boolean }` — `secure` = `SMTP_SECURE === 'true'` ou port 465 ; `requireTLS` vrai en production quand `secure` est faux.
- Valeurs prévues OVH : `SMTP_HOST=ssl0.ovh.net`, `SMTP_PORT=465`, `SMTP_SECURE=true`.

- [ ] **Étape 1 :** tests en échec : port 465 → `secure: true` ; port 587 en production → `secure: false, requireTLS: true` ; sans utilisateur → pas d'`auth` ; valeurs locales Mailpit inchangées.
- [ ] **Étape 2 :** `pnpm --filter @gopaas-sign/worker test` — ÉCHEC.
- [ ] **Étape 3 :** implémenter et brancher dans `email.processor.ts`.
- [ ] **Étape 4 :** relancer — SUCCÈS ; `pnpm test:simulation` — SUCCÈS.
- [ ] **Étape 5 :** commit `feat(worker): configuration SMTP OVH`.

---

### Task 11: sauvegardes chiffrées et restauration testée

**Fichiers :**
- Créer : `infra/prod/scripts/backup.sh`, `infra/prod/scripts/restore.sh`, `infra/prod/scripts/test-restore.sh`, `infra/prod/systemd/gopaas-sign-backup.service`, `infra/prod/systemd/gopaas-sign-backup.timer`
- Supprimer de la doc d'exploitation : référence à `scripts/backup-postgres.ps1` pour la production (le script reste pour le poste Windows)

**Interfaces :**
- `backup.sh <prod|preprod>` : `docker compose exec -T postgres pg_dump -U gopaas_sign -Fc gopaas_sign` + `pg_dumpall --globals-only` (rôles, sans mots de passe) → archive tar → `age -r "$BACKUP_AGE_RECIPIENT"` → `aws s3 cp` vers `s3://$BACKUP_BUCKET/<env>/daily/YYYY-MM-DD.tar.age` (`--endpoint-url $BACKUP_S3_ENDPOINT`, identifiants `BACKUP_S3_*` distincts de l'applicatif) ; le 1ᵉʳ du mois, copie aussi vers `monthly/YYYY-MM.tar.age` ; purge `daily/` > 30 jours et `monthly/` > 12 mois ; code de sortie non nul à la moindre erreur ; `set -euo pipefail`.
- `restore.sh <env> <objet S3> <fichier identité age>` : télécharge, déchiffre, arrête `api`/`worker`, recrée la base, applique les globals, `pg_restore`, relance `migrate.sh` (réapplique RLS, fonctions et mot de passe du rôle), redémarre.
- Timer systemd : tous les jours à 02:30, `Persistent=true`.
- Prérequis hôte (documentés tâche 13) : `age`, `aws` CLI.

- [ ] **Étape 1 (point de vigilance 4) :** écrire `test-restore.sh` : sur la pile local-check, créer des données via la simulation, `backup.sh` vers le s3mock, détruire le volume `pgdata`, relancer une pile **vierge**, `restore.sh`, comparer les comptes de `organization`, `signature_request`, `signature_event`, `evidence_package` avant/après, puis `curl /api/v1/health` = 200 et vérifier qu'une connexion API (`gopaas_sign_app`) lit les demandes de l'organisation restaurée. Attendu avant implémentation : ÉCHEC.
- [ ] **Étape 2 :** implémenter `backup.sh` et `restore.sh`, unités systemd.
- [ ] **Étape 3 :** `infra/prod/scripts/test-restore.sh` — attendu : `RESTORE OK` et comptes identiques.
- [ ] **Étape 4 :** commit `feat(infra): sauvegardes chiffrées et restauration testée`.

---

### Task 12: publication des images par GitHub Actions

**Fichiers :**
- Créer : `.github/workflows/release.yml`
- Modifier : `.github/workflows/ci.yml` (ajouter `on: workflow_call`)

**Interfaces :**
- Déclencheur : tag `v*`. Job `ci` = `uses: ./.github/workflows/ci.yml`. Job `images` (`needs: ci`, `permissions: packages: write, contents: read`) : `docker/login-action` vers `ghcr.io` avec `GITHUB_TOKEN`, `docker/build-push-action` pour les trois Dockerfiles, tags `ghcr.io/${{ github.repository_owner }}/gopaas-sign-<nom>:${{ github.ref_name }}` et `:sha-<court>`, cache `type=gha`.
- Le déploiement reste manuel (`deploy.sh` sur le serveur) : pas de clé SSH du serveur dans GitHub pour le pilote.

- [ ] **Étape 1 :** écrire le workflow.
- [ ] **Étape 2 :** `docker run --rm -v "$PWD:/repo" -w /repo rhysd/actionlint:latest` — attendu : aucune erreur.
- [ ] **Étape 3 :** commit `ci: publication des images sur GHCR`.
- [ ] **Étape 4 (dépend du porteur) :** une fois le dépôt GitHub privé créé et poussé, `git tag v0.1.0-rc1 && git push --tags` — attendu : CI verte, trois images dans GHCR.

---

### Task 13: recette, charge légère, documentation d'exploitation

**Fichiers :**
- Créer : `tests/load/pilot.k6.js`, `docs/RECETTE-PILOTE.md`
- Modifier : `docs/RUNBOOK.md`, `docs/GATE-G5.md`, `docs/STATUS.md`, `integrations/gopaas-php-sdk/README.md` (URL d'instance, webhook interne)

**Interfaces :**
- `pilot.k6.js` : variables `BASE_URL`, `API_KEY`, `PDF_PATH` ; scénario upload → création de demande → envoi, 30 itérations en 3 utilisateurs virtuels ; seuils `http_req_failed < 1 %`, `p(95) < 2000 ms`. Utiliser une clé API d'une organisation de test, jamais celle du pilote.
- `RECETTE-PILOTE.md` : liste à cocher reprenant `PLAN.md` §16 et les livrables 15 du spec, avec pour chacun la commande ou la manipulation, l'environnement (local-check / préproduction / production) et l'emplacement de la preuve.
- `RUNBOOK.md` — nouvelles sections : prérequis serveur (Docker Compose v2, `age`, `aws`, accès SSH par clé, ports 8480/8481 non exposés) ; installation initiale (répertoire `/opt/gopaas-sign`, fichiers d'env, vhost, `docker login ghcr.io` avec un jeton en lecture seule) ; génération et garde de la clé de scellement (`scripts/generate-seal-key.mjs`, copie de secours **à désigner par le porteur**) ; DNS (`sign.gopaas.net`, sous-domaine de préproduction, SPF/DKIM/DMARC pour l'envoi OVH) ; amorçage du pilote (`docker compose run --rm migrate pnpm bootstrap:org …`) ; déploiement et retour arrière (`deploy.sh`) ; sauvegarde/restauration (`backup.sh`, `restore.sh`, timer) ; ajout d'un hôte webhook interne ; rotation des secrets ; supervision (sonde externe sur `https://sign.gopaas.net/api/v1/health` et `/`, alerte email).
- `GATE-G5.md` / `STATUS.md` : lignes mises à jour avec les preuves produites par ce plan ; les points porteur (juridique, pentest, AA, garde des clés, go/no-go) restent `⏳`.

- [ ] **Étape 1 :** `k6 run -e BASE_URL=http://127.0.0.1:8480 -e API_KEY=… -e PDF_PATH=… tests/load/pilot.k6.js` sur la pile local-check — attendu : seuils respectés.
- [ ] **Étape 2 :** démo SDK : `GOPAAS_SIGN_BASE_URL=http://127.0.0.1:8480 php integrations/gopaas-php-sdk/examples/quote-to-archive.php devis.pdf` avec un récepteur webhook local déclaré dans `WEBHOOK_ALLOWED_INTERNAL_HOSTS` — attendu : webhook reçu, signature HMAC vérifiée, PDF et preuve archivés ; `pnpm --filter @gopaas-sign/evidence-verify` (CLI) vérifie le paquet avec la clé de `GET /api/v1/evidence/public-key`.
- [ ] **Étape 3 :** rédiger `RECETTE-PILOTE.md`, mettre à jour RUNBOOK, GATE-G5, STATUS, README du SDK.
- [ ] **Étape 4 :** `pnpm test:all` — attendu : SUCCÈS.
- [ ] **Étape 5 :** commit `docs: recette pilote et exploitation production`.

---

## Hors plan (actions du porteur, listées dans `RECETTE-PILOTE.md`)

Créer le dépôt GitHub privé et pousser ; créer les buckets OVH Object Storage (documents avec versioning, sauvegardes) et leurs identifiants ; identifiants SMTP OVH ; enregistrements DNS ; ajout du vhost dans le proxy existant ; désignation des gardiens de la clé de scellement et de l'identité `age` ; exécution de la recette sur préproduction puis production ; parcours mobile réel ; revue juridique, DPA, pentest, audit AA ; go/no-go G5.

---

### Task 14: activation des comptes invités et réinitialisation du mot de passe

> Ajoutée pendant l'exécution (exécutée juste après la tâche 4) : aujourd'hui `TenancyService.invite` crée un utilisateur **sans mot de passe** et n'envoie rien ; `forgotPassword`/`resetPassword` sont des bouchons. Les collègues invités par l'admin du pilote ne pourraient jamais se connecter.

**Fichiers :**
- Modifier : `prisma/schema.prisma` (nouveau modèle `UserToken`), `apps/api/src/tenancy/tenancy.service.ts` (`invite`), `apps/api/src/identity/identity.service.ts` (`forgotPassword`, `resetPassword`, nouvelle `activateAccount`), `apps/api/src/identity/identity.controller.ts`, `apps/worker/src/processors/email.processor.ts` (jobs `member_invitation`, `password_reset`), `packages/i18n/locales/*/emails.json` et `auth.json` (×7), `apps/web/src/App.tsx`, `packages/server-runtime/src/production-config.ts` (réintroduire `PUBLIC_BASE_URL` requis pour `api`, en https) et son test, `.env.example`
- Créer : migration Prisma `user_token`, `apps/web/src/pages/ActivatePage.tsx`, `apps/web/src/pages/ResetPasswordPage.tsx` (et lien « mot de passe oublié » sur `LoginPage`), `apps/api/test/account-activation.spec.ts`

**Interfaces :**
- `model UserToken { id uuid ; userId → User ; purpose String ('activation' | 'password_reset') ; tokenHash String unique ; expiresAt ; usedAt? ; createdAt }` — table non multi-tenant (comme `user`/`session`), pas de RLS.
- Jeton brut : 32 octets aléatoires base64url, seul son SHA-256 est stocké ; à usage unique ; `activation` valable 7 jours, `password_reset` 1 heure ; un nouveau jeton du même type invalide les précédents non utilisés.
- `invite(...)` : si l'utilisateur n'a pas de `passwordHash`, crée un jeton `activation` et met en file l'email `member_invitation` `{ email, locale, organizationName, link: ${PUBLIC_BASE_URL}/activate?token=… }`. Si l'utilisateur a déjà un mot de passe, email `member_invitation` sans lien d'activation (lien vers `${PUBLIC_BASE_URL}/login`).
- `POST /api/v1/auth/activate { token, password }` → 200 `{ accepted: true }` ; mot de passe ≥ 12 caractères (`PASSWORD_TOO_SHORT`) ; jeton inconnu/expiré/utilisé → 400 `{ code: 'INVALID_TOKEN' }`. Fonctionne même si `SIGNUP_ENABLED` est faux.
- `POST /auth/forgot-password { email }` → toujours 200 `{ accepted: true }` (pas d'énumération) ; si l'utilisateur existe, jeton `password_reset` + email `password_reset` `{ link: ${PUBLIC_BASE_URL}/reset-password?token=… }`.
- `POST /auth/reset-password { token, password }` → mêmes règles que `activate` ; révoque toutes les sessions de l'utilisateur.
- Les limites de débit de la tâche 7 couvrent `forgot-password`/`reset-password` ; ajouter `auth/activate` à la même catégorie (10 / 60 s / IP) quand la tâche 7 sera exécutée.
- `bootstrap:org` (tâche 4) : remplacer l'affichage du mot de passe par l'affichage du lien d'activation (même mécanisme), valable 7 jours.

- [ ] **Étape 1 :** tests en échec (`account-activation.spec.ts`) : invitation d'un nouvel email → jeton créé + job `member_invitation` en file avec un lien contenant le jeton ; `activate` avec ce jeton → connexion possible avec le nouveau mot de passe ; réutilisation du jeton → `INVALID_TOKEN` ; jeton expiré → `INVALID_TOKEN` ; `forgot-password` sur email inconnu → 200 sans job ; `reset-password` → ancienne session révoquée, nouveau mot de passe accepté ; `activate` fonctionne avec `NODE_ENV=production` sans `SIGNUP_ENABLED`.
- [ ] **Étape 2 :** `pnpm --filter @gopaas-sign/api test` — ÉCHEC.
- [ ] **Étape 3 :** implémenter (migration via `pnpm db:migrate --name user_token`), emails dans la langue de l'utilisateur (7 langues), pages console.
- [ ] **Étape 4 :** `pnpm --filter @gopaas-sign/api test && pnpm --filter @gopaas-sign/web test && pnpm vitest run packages && pnpm test:simulation` — SUCCÈS ; vérification manuelle : invitation depuis la console → email visible dans Mailpit (`http://localhost:8025`) → activation → connexion.
- [ ] **Étape 5 :** commit `feat(identity): activation des comptes invités et réinitialisation du mot de passe`.

---

### Task 15: MFA obligatoire pour owner/admin et endpoints MFA authentifiés

> Ajoutée pendant l'exécution (exécutée après la tâche 14) : `POST /auth/mfa/setup` et `/auth/mfa/verify` ne sont pas authentifiés et prennent `user_id` dans le corps (n'importe qui peut écraser le secret MFA d'un autre utilisateur) ; `login` ouvre une session sans jamais demander le code MFA ; la console appelle `api.mfaVerify({ code })` sans `user_id`. Or l'ADR-007 et le spec exigent « comptes locaux + MFA obligatoire owner/admin ».

**Fichiers :**
- Modifier : `apps/api/src/identity/identity.controller.ts`, `apps/api/src/identity/identity.service.ts`, `apps/api/src/common/guards/session-auth.guard.ts`, `prisma/schema.prisma` (`Session.mfaVerifiedAt DateTime?`), `apps/web/src/lib/auth.tsx`, `apps/web/src/pages/LoginPage.tsx`, `apps/web/src/pages/MfaPage.tsx`, `packages/api-client` (si les méthodes MFA y sont définies), `packages/i18n/locales/*/auth.json` (×7)
- Créer : migration Prisma `session_mfa`, `apps/api/test/mfa-enforcement.spec.ts`

**Interfaces :**
- `POST /auth/mfa/setup` et `POST /auth/mfa/verify { token }` : protégés par `SessionAuthGuard`, utilisateur = celui de la session (le champ `user_id` du corps est ignoré puis retiré du DTO). `setup` refusé (`409 MFA_ALREADY_ENABLED`) si la MFA est déjà active. `verify` réussi : active la MFA et marque la session courante `mfaVerifiedAt = now`.
- `POST /auth/login` : si l'utilisateur a `mfaEnabled`, la session est créée avec `mfaVerifiedAt = null` et la réponse contient `mfa_required: true`. `POST /auth/mfa/challenge { token }` (session requise) vérifie le code TOTP et pose `mfaVerifiedAt`. Codes faux → `401 MFA_INVALID`.
- `SessionAuthGuard` : une session dont l'utilisateur a `mfaEnabled` et `mfaVerifiedAt = null` n'accède qu'à `auth/me`, `auth/logout`, `auth/mfa/challenge` ; le reste → `403 { code: 'MFA_REQUIRED' }`. En production (`NODE_ENV=production`), un utilisateur `owner` ou `admin` d'au moins une organisation sans `mfaEnabled` n'accède qu'à `auth/me`, `auth/logout`, `auth/mfa/setup`, `auth/mfa/verify` ; le reste → `403 { code: 'MFA_ENROLLMENT_REQUIRED' }`. Les clés API (`gsk_…`) ne sont pas concernées.
- Console : après login, `mfa_required` → page de saisie du code ; `MFA_ENROLLMENT_REQUIRED` → page d'enrôlement (QR `otpauth`), puis accès normal.
- Limites de débit (tâche 7) : `auth/mfa/challenge` dans la catégorie 10 / 60 s / IP.

- [ ] **Étape 1 :** tests en échec : `mfa/setup` sans session → 401 ; `mfa/setup` avec session d'un utilisateur A et `user_id` de B dans le corps → seul A est modifié ; login d'un utilisateur MFA → `mfa_required: true`, `GET /documents` → 403 `MFA_REQUIRED`, `mfa/challenge` avec bon code → `GET /documents` 200 ; mauvais code → 401 ; en production, owner sans MFA → `GET /documents` 403 `MFA_ENROLLMENT_REQUIRED`, après setup+verify → 200 ; `member` sans MFA en production → 200 ; clé API d'une organisation dont l'owner n'a pas la MFA → 200.
- [ ] **Étape 2 :** `pnpm --filter @gopaas-sign/api test` — ÉCHEC.
- [ ] **Étape 3 :** implémenter (migration `pnpm db:migrate --name session_mfa`), adapter la console.
- [ ] **Étape 4 :** `pnpm --filter @gopaas-sign/api test && pnpm --filter @gopaas-sign/web test && pnpm test:simulation && pnpm test:pentest && pnpm test:e2e` — SUCCÈS (adapter `tests/e2e/auth.spec.ts` si son parcours change).
- [ ] **Étape 5 :** commit `feat(identity): MFA obligatoire pour owner/admin et endpoints MFA authentifiés`.

### Task 16: émission et révocation des clés API par script

> Ajoutée pendant l'exécution (après la tâche 9) : aucune route ni script ne crée de `ApiCredential` ; l'intégration GoPaaS du pilote ne peut donc pas obtenir de clé `gsk_…`. Le pilote a une seule intégration : un script d'exploitation suffit (pas d'écran console).

**Fichiers :**
- Créer : `apps/api/src/cli/api-key.ts` (compilé en `dist/cli/api-key.js`), `apps/api/test/api-key-cli.spec.ts`
- Modifier : `infra/prod/README.md` (procédure), `apps/api/src/cli/bootstrap-org.ts` uniquement si un utilitaire commun (connexion propriétaire, parsing d'arguments) y est extrait

**Interfaces :**
- `node dist/cli/api-key.js create --org <slug> --name <libellé> [--expires-days <n>]` : génère `gsk_` + 32 octets aléatoires (base64url), stocke `keyPrefix = secret.slice(0, 12)` et `keyHash = argon2(secret)` (même format que `ApiKeyAuthGuard`), `scopes = []`, et imprime la clé **une seule fois** sur stdout avec son `id`. Organisation inconnue → code de sortie 1, rien de créé.
- `node dist/cli/api-key.js list --org <slug>` : id, nom, préfixe, création, expiration, révocation — jamais le hash.
- `node dist/cli/api-key.js revoke --id <uuid>` : pose `revokedAt = now` ; idempotent.
- Exécuté avec la connexion propriétaire (`gopaas_sign`, comme `bootstrap-org`), via le service `migrate` de la pile Compose.

- [ ] **Étape 1 :** tests en échec : `create` → la clé imprimée authentifie `GET /api/v1/requests` (200) via `ApiKeyAuthGuard` ; `list` n'affiche pas le hash ; `revoke` → la même clé → 401 ; `--org` inconnue → sortie 1 ; `--expires-days 0`/négatif refusé.
- [ ] **Étape 2 :** `pnpm --filter @gopaas-sign/api test` — ÉCHEC.
- [ ] **Étape 3 :** implémenter ; documenter dans `infra/prod/README.md` (`docker compose run --rm migrate node dist/cli/api-key.js create …`).
- [ ] **Étape 4 :** `pnpm --filter @gopaas-sign/api test && pnpm --filter @gopaas-sign/api typecheck` — SUCCÈS ; construire l'image api et vérifier que `node dist/cli/api-key.js` affiche l'usage.
- [ ] **Étape 5 :** commit `feat(api): émission et révocation des clés API par script`.

### Task 17: récupération du PDF signé et du paquet de preuve par l'API

> Ajoutée pendant l'exécution (recette de la tâche 13) : `GET /signature-requests/{id}/signed-document` (documenté dans `docs/API.md`, utilisé par `downloadSignedPdf` du SDK) n'existe pas (404) ; `GET /signature-requests/{id}/evidence` répond 500 « Do not know how to serialize a BigInt ». Le livrable « devis → signature → webhook → archivage » du spec en dépend.

**Fichiers :**
- Modifier : `apps/api/src/requests/requests.controller.ts`, `apps/api/src/requests/requests.service.ts` (ou le module evidence/documents s'il porte ces routes), `docs/API.md` si le contrat réel diffère
- Créer : `apps/api/test/archive-endpoints.spec.ts`

**Interfaces :**
- `GET /api/v1/signature-requests/{id}/signed-document` (clé API ou session, organisation de la demande) : 200 `application/pdf` = PDF final signé (le même objet que celui référencé par le paquet de preuve) ; 409 `REQUEST_NOT_COMPLETED` tant que la demande n'est pas terminée ; 404 pour une demande d'une autre organisation.
- `GET /api/v1/signature-requests/{id}/evidence` : 200, toutes les valeurs `BigInt` (tailles d'objets…) sérialisées en nombres JSON (ou chaînes si > `Number.MAX_SAFE_INTEGER`), contrat documenté dans `docs/API.md` ; même règle d'organisation.
- Le SDK PHP (`downloadSignedPdf`, `downloadEvidence`) fonctionne sans modification, ou est corrigé avec son test.

- [ ] **Étape 1 :** tests en échec : demande terminée → `signed-document` 200 PDF dont le SHA-256 = celui inscrit dans la preuve ; demande non terminée → 409 ; autre organisation → 404 ; `evidence` → 200 JSON sans erreur BigInt.
- [ ] **Étape 2 :** `pnpm --filter @gopaas-sign/api test` — ÉCHEC.
- [ ] **Étape 3 :** implémenter.
- [ ] **Étape 4 :** `pnpm --filter @gopaas-sign/api test && pnpm --filter @gopaas-sign/api typecheck` — SUCCÈS.
- [ ] **Étape 5 :** commit `feat(api): téléchargement du PDF signé et du paquet de preuve`.

### Task 18: livraison réelle des webhooks

> Ajoutée pendant l'exécution (recette de la tâche 13) : aucun webhook n'est jamais livré. L'API met en file des jobs `webhook` sans URL ni secret, `WebhooksService.enqueueDelivery` n'est jamais appelé, le secret n'est stocké qu'en empreinte SHA-256 (le worker ne peut pas signer), aucun événement `request.completed` n'est émis, et `RegisterWebhookDto` refuse `http://` même pour un hôte interne autorisé. Les constantes d'en-têtes du SDK PHP ne correspondent pas à celles du worker (`X-Gopaas-Sign-*`).

**Fichiers :**
- Créer : `packages/server-runtime/src/secret-box.ts` (+ test), migration Prisma `webhook_secret_encrypted`, `apps/api/test/webhook-delivery.spec.ts`, test worker de livraison
- Modifier : `prisma/schema.prisma` (`WebhookEndpoint.secretEncrypted String? @map("secret_encrypted")`), `packages/server-runtime/src/production-config.ts` (`DATA_ENCRYPTION_KEY` requise pour api et worker, valeur de dev refusée), `apps/api/src/webhooks/*`, `apps/api/src/requests/requests.service.ts`, `apps/api/src/public-signing/public-signing.service.ts`, `apps/worker/src/processors/webhook.processor.ts`, `integrations/gopaas-php-sdk/src/Webhook.php` (+ son test), `infra/prod/.env.example`, `.env.example`

**Interfaces :**
- `secret-box` : `sealSecret(plain: string, key: Buffer): string` → `v1:<iv b64url>:<tag b64url>:<ciphertext b64url>` (AES-256-GCM) ; `openSecret(sealed: string, key: Buffer): string` (lève sur clé ou données altérées) ; `loadDataKey(env): Buffer` lit `DATA_ENCRYPTION_KEY` (32 octets en base64, sinon erreur). Script `scripts/generate-data-key.mjs`.
- Enregistrement : le secret `whsec_…` est rendu une seule fois (inchangé) et stocké chiffré (`secretEncrypted`) en plus de l'empreinte. `http://` est accepté uniquement pour un hôte présent dans `WEBHOOK_ALLOWED_INTERNAL_HOSTS` ; sinon `https` obligatoire (politique partagée `checkWebhookUrl`, pas de contournement dans le DTO).
- Émission : à chaque événement (`request.sent`, `recipient.completed`, `request.completed` quand la dernière signature termine la demande, et `request.declined` / `request.expired` / `request.cancelled` s'ils existent dans le cycle de vie), une ligne `WebhookDelivery` par point d'accès actif de l'organisation (dans la même transaction que l'événement), puis un job `webhook` `{ organizationId, deliveryId }` — ni URL ni secret dans Redis.
- Worker : charge livraison + point d'accès sous `withOrganization`, déchiffre le secret, signe (`X-Gopaas-Sign-Signature: sha256=…`, `X-Gopaas-Sign-Timestamp`, format existant), envoie via `postWebhook` (garde anti-SSRF existante), enregistre statut, code HTTP, tentatives ; réessais BullMQ existants. Point d'accès sans `secretEncrypted` (créé avant cette tâche) : livraison `failed` avec motif `secret_unavailable`, journalisé.
- SDK PHP : constantes d'en-têtes alignées sur le worker, test de vérification HMAC sur une charge réelle produite par le worker.

- [ ] **Étape 1 :** tests en échec : `sealSecret`/`openSecret` aller-retour, altération détectée, mauvaise clé ; enregistrement `http://hote-interne` autorisé si listé, refusé sinon ; finaliser une demande → une livraison `request.completed` par point d'accès actif, job sans URL ni secret ; worker → POST reçu par un serveur de test avec signature HMAC valide (vérifiée avec le secret rendu à l'enregistrement), statut `delivered` ; production sans `DATA_ENCRYPTION_KEY` → démarrage refusé.
- [ ] **Étape 2 :** tests — ÉCHEC.
- [ ] **Étape 3 :** implémenter (migration `pnpm db:migrate --name webhook_secret_encrypted`, `scripts/apply-rls.ps1` si besoin).
- [ ] **Étape 4 :** `pnpm --filter @gopaas-sign/server-runtime test && pnpm --filter @gopaas-sign/api test && pnpm --filter @gopaas-sign/worker test && pnpm test:simulation && pnpm test:pentest` — SUCCÈS ; test du SDK PHP.
- [ ] **Étape 5 :** commit `feat(webhooks): livraison réelle des webhooks signés`.

### Task 19: OTP exigé à la signature et secret TOTP chiffré

> Ajoutée pendant l'exécution (recette de la tâche 13) : le portail accepte `complete` sans vérification OTP même quand la session indique `otp_required: true` (`requireVerified` ne vérifie rien, « MVP ») ; combiné aux jetons `/sign/<token>` visibles dans les journaux d'accès, quiconque lit ces journaux peut signer. Le secret TOTP des comptes est stocké en clair dans `mfa_secret_encrypted`.

**Fichiers :**
- Modifier : `apps/api/src/public-signing/public-signing.service.ts`, `apps/api/src/identity/identity.service.ts`, la page de signature du portail dans `apps/web` (si elle ne gère pas déjà `OTP_REQUIRED`), `packages/i18n/locales/*` (×7) pour tout nouveau message, `docs/RUNBOOK.md` et `docs/RECETTE-PILOTE.md` (anomalie levée), passerelle `infra/docker/gateway/nginx.conf` et exemples de vhost `infra/prod/proxy/*` (jetons `/sign/<token>` masqués dans les journaux)
- Créer : `apps/api/test/otp-required.spec.ts`, `apps/api/test/mfa-secret-encryption.spec.ts`

**Interfaces :**
- `requireVerified` : si la session exige l'OTP (`otp_required` tel que renvoyé au portail), toute action de signature (`view`, champs, `complete`) sans OTP vérifié → `403 { code: 'OTP_REQUIRED' }`. Le portail affiche la saisie du code dans ce cas.
- Secret TOTP : écrit chiffré avec `sealSecret` (tâche 18) ; lu avec `openSecret` ; une valeur héritée en clair (sans préfixe `v1:`) est acceptée puis rechiffrée au premier usage réussi.
- Journaux : la passerelle et les vhosts d'exemple journalisent `/sign/<masqué>` au lieu du jeton (`map` nginx, équivalent Apache documenté).

- [ ] **Étape 1 :** tests en échec : session `otp_required` → `complete` sans OTP = 403 `OTP_REQUIRED`, après `otp/verify` = 201 ; session sans exigence OTP inchangée ; MFA : secret stocké commence par `v1:`, code TOTP valide accepté, valeur héritée en clair acceptée puis rechiffrée.
- [ ] **Étape 2 :** `pnpm --filter @gopaas-sign/api test` — ÉCHEC.
- [ ] **Étape 3 :** implémenter ; adapter le portail ; masquage des jetons dans les journaux (vérifié sur l'image gateway : `GET /sign/abc` → journal sans `abc`).
- [ ] **Étape 4 :** `pnpm --filter @gopaas-sign/api test && pnpm --filter @gopaas-sign/web test && pnpm test:simulation && pnpm test:pentest && RUN_E2E=1 pnpm test:e2e` — SUCCÈS.
- [ ] **Étape 5 :** commit `feat(security): OTP exigé à la signature et secret TOTP chiffré`.

### Task 20: démo SDK de bout en bout et mise à jour de la recette

> Ajoutée pendant l'exécution : reprendre l'étape 2 de la tâche 13 après les tâches 17–19.

**Fichiers :**
- Modifier : `docs/RECETTE-PILOTE.md`, `docs/STATUS.md`, `docs/GATE-G5.md`, `integrations/gopaas-php-sdk/README.md` (retirer le contournement d'archivage et les mises en garde levées)

- [ ] **Étape 1 :** sur la pile local-check (`WEBHOOK_ALLOWED_INTERNAL_HOSTS` pointant vers le récepteur PHP local, `DATA_ENCRYPTION_KEY` générée), `php integrations/gopaas-php-sdk/examples/quote-to-archive.php devis.pdf` avec un signataire passant l'OTP — attendu : webhook `request.completed` réellement reçu, HMAC vérifié, PDF signé et preuve archivés ; `evidence-verify` vérifie le paquet avec la clé publique.
- [ ] **Étape 2 :** mettre à jour la recette (anomalies A1–A3 levées avec preuves), STATUS, GATE-G5, README du SDK.
- [ ] **Étape 3 :** `RUN_E2E=1 pnpm test:all` — SUCCÈS.
- [ ] **Étape 4 :** commit `docs: démo SDK de bout en bout et recette à jour`.

### Task 21: un signataire ayant terminé ne peut plus être remis à « consulté »

> Ajoutée pendant l'exécution (revue de la tâche 19) : `getRequestView` remet sans condition le statut du destinataire à `viewed`. Un signataire qui rouvre son lien après avoir signé redevient `viewed` : en ordre séquentiel le suivant est bloqué (`SIGNER_OUT_OF_ORDER`), en parallèle la demande n'est jamais terminée, et le signataire peut signer de nouveau (second `recipient.completed`, nouvelle invitation) ou refuser une demande déjà signée. Bloquant pour un pilote à plusieurs signataires.

**Fichiers :**
- Modifier : `apps/api/src/public-signing/public-signing.service.ts`, le portail `apps/web` si un nouvel état doit s'afficher, `packages/i18n/locales/*` (×7) pour tout nouveau message
- Créer : `apps/api/test/recipient-terminal-state.spec.ts`

**Interfaces :**
- `viewed` n'est posé que si le destinataire est `pending` / `sent` (jamais depuis `completed` / `declined`).
- Champs, `complete`, `decline` refusés une fois le destinataire `completed` ou `declined`, ou la demande hors état ouvert : `409 { code: 'RECIPIENT_ALREADY_DONE' }` (ou `REQUEST_NOT_OPEN`) ; `complete` répété par le même destinataire reste idempotent (200, aucun événement ni webhook supplémentaire).
- La vue d'un destinataire terminé reste consultable (lecture seule) ; le portail affiche « déjà signé » / « déjà refusé ».

- [ ] **Étape 1 :** tests en échec : séquentiel A puis B, A rouvre et consulte après avoir signé → A reste `completed`, B peut signer, la demande se termine ; parallèle idem ; A terminé → `decline` 409, champ 409, `complete` idempotent sans second `recipient.completed` ni nouvelle invitation.
- [ ] **Étape 2 :** `pnpm --filter @gopaas-sign/api test` — ÉCHEC.
- [ ] **Étape 3 :** implémenter ; adapter le portail.
- [ ] **Étape 4 :** `pnpm --filter @gopaas-sign/api test && pnpm --filter @gopaas-sign/web test && pnpm test:simulation && RUN_E2E=1 pnpm test:e2e` — SUCCÈS.
- [ ] **Étape 5 :** commit `fix(signing): un signataire terminé reste terminé`.
