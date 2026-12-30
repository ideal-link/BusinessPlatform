-- Run once per database as the application role in a pre-created bp_auth schema.
BEGIN;
CREATE TABLE IF NOT EXISTS bp_auth.accounts (
  tenant text NOT NULL,
  login text NOT NULL,
  verifier text NOT NULL,
  owner boolean NOT NULL DEFAULT false,
  roles text[] NOT NULL DEFAULT '{}',
  employee text,
  enabled boolean NOT NULL DEFAULT true,
  must_change boolean NOT NULL DEFAULT true,
  revision integer NOT NULL DEFAULT 1,
  changed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant,login),
  UNIQUE (tenant,employee),
  CHECK (roles <@ ARRAY['platform-admin','product-admin','admin']::text[]),
  CHECK (NOT owner OR enabled)
);
CREATE UNIQUE INDEX IF NOT EXISTS one_owner ON bp_auth.accounts(tenant) WHERE owner;
CREATE TABLE IF NOT EXISTS bp_auth.sessions (
  digest text PRIMARY KEY,
  tenant text NOT NULL,
  login text NOT NULL,
  revision integer NOT NULL,
  expires timestamptz NOT NULL,
  FOREIGN KEY (tenant,login) REFERENCES bp_auth.accounts(tenant,login) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS session_expiry ON bp_auth.sessions(expires);
CREATE TABLE IF NOT EXISTS bp_auth.changes (
  tenant text NOT NULL, subject text NOT NULL, changed_by text NOT NULL,
  action text NOT NULL, changed_at timestamptz NOT NULL DEFAULT now()
);
-- Identity v2. A verified phone belongs to exactly one principal per tenant.
ALTER TABLE bp_auth.accounts ADD COLUMN IF NOT EXISTS phone text;
CREATE UNIQUE INDEX IF NOT EXISTS identity_phone ON bp_auth.accounts(tenant,phone);
CREATE TABLE IF NOT EXISTS bp_auth.registration_grants (
  tenant text NOT NULL, binding text NOT NULL, digest text NOT NULL,
  expires timestamptz NOT NULL, PRIMARY KEY (tenant,binding)
);
CREATE INDEX IF NOT EXISTS registration_expiry ON bp_auth.registration_grants(tenant,expires);
CREATE TABLE IF NOT EXISTS bp_auth.registration_profiles (
  tenant text NOT NULL, login text NOT NULL, profile bytea NOT NULL,
  key_version text NOT NULL, agreement text NOT NULL,
  agreed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant,login),
  FOREIGN KEY (tenant,login) REFERENCES bp_auth.accounts(tenant,login)
);
UPDATE bp_auth.accounts a SET phone=a.login WHERE a.phone IS NULL AND EXISTS (
 SELECT 1 FROM bp_auth.registration_profiles r WHERE r.tenant=a.tenant AND r.login=a.login
);
COMMIT;

-- Identity v3 is required even when site IAM is disabled.
BEGIN;
ALTER TABLE bp_auth.accounts ADD COLUMN IF NOT EXISTS user_id uuid NOT NULL DEFAULT gen_random_uuid();
CREATE UNIQUE INDEX IF NOT EXISTS identity_id ON bp_auth.accounts(tenant,user_id);
ALTER TABLE bp_auth.registration_profiles ADD COLUMN IF NOT EXISTS name_tokens text[];
CREATE INDEX IF NOT EXISTS registered_name ON bp_auth.registration_profiles USING gin(name_tokens);
CREATE INDEX IF NOT EXISTS pending_name_index ON bp_auth.registration_profiles(tenant,login) WHERE name_tokens IS NULL;
COMMIT;
