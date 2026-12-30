-- GoPaaS Sign — recherches « avant authentification » (SECURITY DEFINER)
--
-- Ordre d'application : prisma migrate deploy → rls.sql → auth-lookups.sql
--                       → ALTER ROLE gopaas_sign_app PASSWORD …
-- À exécuter avec le rôle propriétaire (gopaas_sign), qui devient propriétaire
-- des fonctions.
--
-- Le runtime (API, worker) se connecte en gopaas_sign_app, soumis à FORCE RLS :
-- sans `app.current_organization_id`, les tables tenant sont vides. Certaines
-- recherches précèdent pourtant la connaissance de l'organisation (clé API,
-- jeton du portail signataire, memberships de l'utilisateur de la session).
-- Chacune passe par une fonction ci-dessous qui ne renvoie que l'identifiant
-- d'organisation et les colonnes nécessaires à la décision d'accès ; la suite
-- se fait dans `withOrganization(orgId, …)`.
--
-- Règles : SECURITY DEFINER, search_path figé (pg_catalog, public, pg_temp en
-- dernier), tables qualifiées par le schéma, aucun SQL dynamique, EXECUTE retiré à PUBLIC et accordé à
-- gopaas_sign_app seulement.

-- Le propriétaire doit contourner la RLS (superutilisateur ou BYPASSRLS) :
-- sinon FORCE RLS s'appliquerait aussi dans ces fonctions et elles ne
-- renverraient jamais rien (authentification silencieusement cassée).
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_roles
    WHERE rolname = current_user AND (rolsuper OR rolbypassrls)
  ) THEN
    RAISE EXCEPTION 'auth-lookups.sql doit être appliqué par un rôle superutilisateur ou BYPASSRLS (rôle courant : %)', current_user;
  END IF;
END
$$;

-- Clé API : candidats actifs (non révoqués, non expirés) pour un préfixe.
-- Le guard vérifie ensuite le hash argon2 de chaque candidat.
CREATE OR REPLACE FUNCTION auth_api_credential_candidates(p_prefix text)
RETURNS TABLE(
  id uuid,
  organization_id uuid,
  secret_hash text,
  scopes text[],
  revoked_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT c.id, c.organization_id, c.key_hash, c.scopes, c.revoked_at
  FROM public.api_credential c
  WHERE c.key_prefix = p_prefix
    AND c.revoked_at IS NULL
    AND (c.expires_at IS NULL OR c.expires_at > now())
$$;

-- Portail signataire : session active désignée par le hash du jeton d'invitation.
CREATE OR REPLACE FUNCTION auth_recipient_session_by_token_hash(p_token_hash text)
RETURNS TABLE(id uuid, organization_id uuid)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT s.id, s.organization_id
  FROM public.recipient_session s
  WHERE s.token_hash = p_token_hash
    AND s.revoked_at IS NULL
    AND s.expires_at > now()
$$;

-- Portail signataire : session active désignée par son identifiant (porté par
-- l'URL /public/sessions/:id après l'échange du jeton).
CREATE OR REPLACE FUNCTION auth_recipient_session_by_id(p_session_id uuid)
RETURNS TABLE(id uuid, organization_id uuid)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT s.id, s.organization_id
  FROM public.recipient_session s
  WHERE s.id = p_session_id
    AND s.revoked_at IS NULL
    AND s.expires_at > now()
$$;

-- Session console : memberships actives (non archivées) de l'utilisateur,
-- de la plus ancienne à la plus récente (organisation par défaut = la première).
CREATE OR REPLACE FUNCTION auth_memberships_for_user(p_user_id uuid)
RETURNS TABLE(organization_id uuid, role text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT m.organization_id, m.role::text
  FROM public.membership m
  WHERE m.user_id = p_user_id
    AND m.archived_at IS NULL
  ORDER BY m.created_at ASC, m.organization_id ASC
$$;

REVOKE ALL ON FUNCTION auth_api_credential_candidates(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION auth_recipient_session_by_token_hash(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION auth_recipient_session_by_id(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION auth_memberships_for_user(uuid) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION auth_api_credential_candidates(text) TO gopaas_sign_app;
GRANT EXECUTE ON FUNCTION auth_recipient_session_by_token_hash(text) TO gopaas_sign_app;
GRANT EXECUTE ON FUNCTION auth_recipient_session_by_id(uuid) TO gopaas_sign_app;
GRANT EXECUTE ON FUNCTION auth_memberships_for_user(uuid) TO gopaas_sign_app;
