BEGIN;
ALTER TABLE bp_auth.accounts ADD COLUMN IF NOT EXISTS user_id uuid NOT NULL DEFAULT gen_random_uuid(),
 ADD COLUMN IF NOT EXISTS phone text, ADD COLUMN IF NOT EXISTS display_name text;
CREATE UNIQUE INDEX IF NOT EXISTS identity_id ON bp_auth.accounts(tenant,user_id);
CREATE UNIQUE INDEX IF NOT EXISTS identity_phone ON bp_auth.accounts(tenant,phone);
-- One locked aggregate per site. No verifier or directory information is copied.
CREATE TABLE IF NOT EXISTS bp_auth.site_policy(
 tenant text, site text CHECK(site IN ('platform','product')),
 state text NOT NULL CHECK(state IN ('processing','ready','failed')),
 policy jsonb, PRIMARY KEY(tenant,site));
CREATE TABLE IF NOT EXISTS bp_auth.site_session(
 tenant text, site text, digest text, account_id uuid NOT NULL, revision integer NOT NULL,
 expires timestamptz NOT NULL, PRIMARY KEY(tenant,site,digest),
 FOREIGN KEY(tenant,site) REFERENCES bp_auth.site_policy);
CREATE TABLE IF NOT EXISTS bp_auth.site_event(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), at timestamptz NOT NULL DEFAULT now(),
 tenant text NOT NULL, site text NOT NULL, actor uuid, action text NOT NULL,
 detail jsonb NOT NULL);
ALTER TABLE bp_auth.site_session ADD COLUMN IF NOT EXISTS revoked boolean NOT NULL DEFAULT false;
COMMIT;

-- Identity v3. Run offline after schema.sql. site_policy is a frozen v2 snapshot.
BEGIN;
LOCK TABLE bp_auth.site_policy IN ACCESS EXCLUSIVE MODE;
CREATE TABLE IF NOT EXISTS bp_auth.site_policy_revision (
 tenant text, site text CHECK (site IN ('platform','product')),
 state text NOT NULL CHECK (state IN ('processing','ready','failed')),
 version integer NOT NULL DEFAULT 0, first_account uuid, alias text,
 PRIMARY KEY(tenant,site));
CREATE TABLE IF NOT EXISTS bp_auth.site_role (
 tenant text, site text, id uuid, name text NOT NULL, description text NOT NULL,
 enabled boolean NOT NULL, version integer NOT NULL, created timestamptz NOT NULL,
 creator uuid NOT NULL, PRIMARY KEY(tenant,site,id),
 FOREIGN KEY(tenant,site) REFERENCES bp_auth.site_policy_revision);
CREATE UNIQUE INDEX IF NOT EXISTS site_role_name ON bp_auth.site_role(tenant,site,lower(name));
CREATE INDEX IF NOT EXISTS site_role_page ON bp_auth.site_role(tenant,site,created DESC,id DESC);
CREATE TABLE IF NOT EXISTS bp_auth.site_account (
 tenant text, site text, id uuid, user_id uuid NOT NULL, enabled boolean NOT NULL,
 version integer NOT NULL, created timestamptz NOT NULL, creator uuid NOT NULL,
 PRIMARY KEY(tenant,site,id), UNIQUE(tenant,site,user_id),
 FOREIGN KEY(tenant,site) REFERENCES bp_auth.site_policy_revision,
 FOREIGN KEY(tenant,user_id) REFERENCES bp_auth.accounts(tenant,user_id));
CREATE INDEX IF NOT EXISTS site_account_page ON bp_auth.site_account(tenant,site,created DESC,id DESC);
CREATE TABLE IF NOT EXISTS bp_auth.site_account_role (
 tenant text, site text, account_id uuid, role_id uuid NOT NULL,
 PRIMARY KEY(tenant,site,account_id),
 FOREIGN KEY(tenant,site,account_id) REFERENCES bp_auth.site_account ON DELETE CASCADE,
 FOREIGN KEY(tenant,site,role_id) REFERENCES bp_auth.site_role ON DELETE CASCADE);
CREATE INDEX IF NOT EXISTS site_role_members ON bp_auth.site_account_role(tenant,site,role_id,account_id);
CREATE TABLE IF NOT EXISTS bp_auth.site_role_permission (
 tenant text, site text, role_id uuid, permission text,
 PRIMARY KEY(tenant,site,role_id,permission),
 FOREIGN KEY(tenant,site,role_id) REFERENCES bp_auth.site_role ON DELETE CASCADE);
CREATE INDEX IF NOT EXISTS site_live_sessions ON bp_auth.site_session(tenant,site,account_id) WHERE NOT revoked;
CREATE INDEX IF NOT EXISTS site_session_expiry ON bp_auth.site_session(tenant,site,expires);

-- Only newly claimed sites can import the legacy snapshot, even on a rerun.
CREATE TEMP TABLE iam_import ON COMMIT DROP AS
WITH added AS (
 INSERT INTO bp_auth.site_policy_revision(tenant,site,state,version,first_account,alias)
 SELECT tenant,site,state,coalesce((policy->>'version')::integer,0),
        (policy->>'first')::uuid,policy->>'alias' FROM bp_auth.site_policy
 ON CONFLICT DO NOTHING RETURNING tenant,site
)
SELECT tenant,site,policy FROM added JOIN bp_auth.site_policy USING(tenant,site);
INSERT INTO bp_auth.site_role
 SELECT tenant,site,r.id,r.name,r.description,r.enabled,r.version,r.created,r.creator
 FROM iam_import, jsonb_to_recordset(policy->'roles')
 r(id uuid,name text,description text,enabled boolean,version integer,created timestamptz,creator uuid);
INSERT INTO bp_auth.site_role_permission
 SELECT tenant,site,r.id,jsonb_array_elements_text(r.rights)
 FROM iam_import, jsonb_to_recordset(policy->'roles') r(id uuid,rights jsonb);
INSERT INTO bp_auth.site_account
 SELECT tenant,site,a.id,a."user",a.enabled,a.version,a.created,a.creator
 FROM iam_import, jsonb_to_recordset(policy->'accounts')
 a(id uuid,"user" uuid,enabled boolean,version integer,created timestamptz,creator uuid);
INSERT INTO bp_auth.site_account_role
 SELECT tenant,site,a.id,a.role FROM iam_import,
 jsonb_to_recordset(policy->'accounts') a(id uuid,role uuid) WHERE a.role IS NOT NULL;
ALTER TABLE bp_auth.site_session DROP CONSTRAINT IF EXISTS site_session_tenant_site_fkey;
ALTER TABLE bp_auth.site_session ADD CONSTRAINT site_session_tenant_site_fkey
 FOREIGN KEY(tenant,site) REFERENCES bp_auth.site_policy_revision;
COMMIT;

-- Identity v4. A historical first account never implies a designation.
BEGIN;
ALTER TABLE bp_auth.site_policy_revision ADD COLUMN IF NOT EXISTS super_account uuid;
DO $$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint
   WHERE conrelid='bp_auth.site_policy_revision'::regclass AND conname='designated_site_account') THEN
  ALTER TABLE bp_auth.site_policy_revision ADD CONSTRAINT designated_site_account
   FOREIGN KEY(tenant,site,super_account) REFERENCES bp_auth.site_account(tenant,site,id);
 END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS site_designation_request
 ON bp_auth.site_event(tenant,site,(detail->>'requestId')) WHERE action='frontend.designate';
COMMIT;
