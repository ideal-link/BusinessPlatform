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
