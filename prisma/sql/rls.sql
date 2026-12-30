-- GoPaaS Sign — Row Level Security policies
-- Apply after Prisma migrations. Role: gopaas_sign_app (non-superuser).
-- Session GUC: SET LOCAL app.current_organization_id = '<uuid>';

-- Application role (idempotent)
-- IMPORTANT: the runtime DB user must NOT be a superuser (superusers bypass RLS).
-- The API and the worker connect as gopaas_sign_app.
-- Created WITHOUT a password: it is set afterwards from the environment
-- (ALTER ROLE gopaas_sign_app PASSWORD …), see scripts/apply-rls.ps1.
-- Apply order: prisma migrate deploy → rls.sql → auth-lookups.sql → ALTER ROLE.
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'gopaas_sign_app') THEN
    CREATE ROLE gopaas_sign_app LOGIN;
  END IF;
END
$$;

GRANT USAGE ON SCHEMA public TO gopaas_sign_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO gopaas_sign_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO gopaas_sign_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO gopaas_sign_app;
-- Allow owner/migrator to SET ROLE for tests
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'gopaas_sign') THEN
    GRANT gopaas_sign_app TO gopaas_sign;
  END IF;
END
$$;

-- Helper: tenant isolation predicate
-- organization_id = NULLIF(current_setting('app.current_organization_id', true), '')::uuid
-- NULLIF: on a pooled connection that previously ran a transaction with a
-- context, the GUC survives with value '' (not NULL); ''::uuid would raise
-- 22P02. With NULLIF, "no context" always means NULL → 0 rows.

-- ─── Tenant tables ───────────────────────────────────────────────────────────

ALTER TABLE membership ENABLE ROW LEVEL SECURITY;
ALTER TABLE membership FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON membership;
CREATE POLICY tenant_isolation ON membership
  USING (organization_id = NULLIF(current_setting('app.current_organization_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_organization_id', true), '')::uuid);

ALTER TABLE api_credential ENABLE ROW LEVEL SECURITY;
ALTER TABLE api_credential FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON api_credential;
CREATE POLICY tenant_isolation ON api_credential
  USING (organization_id = NULLIF(current_setting('app.current_organization_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_organization_id', true), '')::uuid);

ALTER TABLE document ENABLE ROW LEVEL SECURITY;
ALTER TABLE document FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON document;
CREATE POLICY tenant_isolation ON document
  USING (organization_id = NULLIF(current_setting('app.current_organization_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_organization_id', true), '')::uuid);

ALTER TABLE template ENABLE ROW LEVEL SECURITY;
ALTER TABLE template FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON template;
CREATE POLICY tenant_isolation ON template
  USING (organization_id = NULLIF(current_setting('app.current_organization_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_organization_id', true), '')::uuid);

ALTER TABLE template_version ENABLE ROW LEVEL SECURITY;
ALTER TABLE template_version FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON template_version;
CREATE POLICY tenant_isolation ON template_version
  USING (organization_id = NULLIF(current_setting('app.current_organization_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_organization_id', true), '')::uuid);

ALTER TABLE template_field ENABLE ROW LEVEL SECURITY;
ALTER TABLE template_field FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON template_field;
CREATE POLICY tenant_isolation ON template_field
  USING (organization_id = NULLIF(current_setting('app.current_organization_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_organization_id', true), '')::uuid);

ALTER TABLE signature_request ENABLE ROW LEVEL SECURITY;
ALTER TABLE signature_request FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON signature_request;
CREATE POLICY tenant_isolation ON signature_request
  USING (organization_id = NULLIF(current_setting('app.current_organization_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_organization_id', true), '')::uuid);

ALTER TABLE request_document ENABLE ROW LEVEL SECURITY;
ALTER TABLE request_document FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON request_document;
CREATE POLICY tenant_isolation ON request_document
  USING (organization_id = NULLIF(current_setting('app.current_organization_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_organization_id', true), '')::uuid);

ALTER TABLE recipient ENABLE ROW LEVEL SECURITY;
ALTER TABLE recipient FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON recipient;
CREATE POLICY tenant_isolation ON recipient
  USING (organization_id = NULLIF(current_setting('app.current_organization_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_organization_id', true), '')::uuid);

ALTER TABLE recipient_session ENABLE ROW LEVEL SECURITY;
ALTER TABLE recipient_session FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON recipient_session;
CREATE POLICY tenant_isolation ON recipient_session
  USING (organization_id = NULLIF(current_setting('app.current_organization_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_organization_id', true), '')::uuid);

ALTER TABLE request_field ENABLE ROW LEVEL SECURITY;
ALTER TABLE request_field FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON request_field;
CREATE POLICY tenant_isolation ON request_field
  USING (organization_id = NULLIF(current_setting('app.current_organization_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_organization_id', true), '')::uuid);

ALTER TABLE signature_event ENABLE ROW LEVEL SECURITY;
ALTER TABLE signature_event FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON signature_event;
CREATE POLICY tenant_isolation ON signature_event
  USING (organization_id = NULLIF(current_setting('app.current_organization_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_organization_id', true), '')::uuid);

ALTER TABLE evidence_package ENABLE ROW LEVEL SECURITY;
ALTER TABLE evidence_package FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON evidence_package;
CREATE POLICY tenant_isolation ON evidence_package
  USING (organization_id = NULLIF(current_setting('app.current_organization_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_organization_id', true), '')::uuid);

ALTER TABLE webhook_endpoint ENABLE ROW LEVEL SECURITY;
ALTER TABLE webhook_endpoint FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON webhook_endpoint;
CREATE POLICY tenant_isolation ON webhook_endpoint
  USING (organization_id = NULLIF(current_setting('app.current_organization_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_organization_id', true), '')::uuid);

ALTER TABLE webhook_delivery ENABLE ROW LEVEL SECURITY;
ALTER TABLE webhook_delivery FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON webhook_delivery;
CREATE POLICY tenant_isolation ON webhook_delivery
  USING (organization_id = NULLIF(current_setting('app.current_organization_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_organization_id', true), '')::uuid);

ALTER TABLE usage_record ENABLE ROW LEVEL SECURITY;
ALTER TABLE usage_record FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON usage_record;
CREATE POLICY tenant_isolation ON usage_record
  USING (organization_id = NULLIF(current_setting('app.current_organization_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_organization_id', true), '')::uuid);

ALTER TABLE idempotency_record ENABLE ROW LEVEL SECURITY;
ALTER TABLE idempotency_record FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON idempotency_record;
CREATE POLICY tenant_isolation ON idempotency_record
  USING (organization_id = NULLIF(current_setting('app.current_organization_id', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_organization_id', true), '')::uuid);

-- Organization table: optional soft RLS (row visible only if id matches GUC)
ALTER TABLE organization ENABLE ROW LEVEL SECURITY;
ALTER TABLE organization FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON organization;
CREATE POLICY tenant_isolation ON organization
  USING (id = NULLIF(current_setting('app.current_organization_id', true), '')::uuid)
  WITH CHECK (id = NULLIF(current_setting('app.current_organization_id', true), '')::uuid);

-- Global tables (user, oidc_identity, session): NO org RLS — access controlled in app via membership.
-- Comment left intentionally: do not ENABLE RLS on "user", oidc_identity, or session.
