-- Offline downgrade, after a verified backup. Preserve post-upgrade edits.
BEGIN;
LOCK TABLE bp_auth.site_policy_revision IN ACCESS EXCLUSIVE MODE;
-- Older applications cannot enforce the read-only assignment.
DO $$
BEGIN
 IF EXISTS (SELECT 1 FROM bp_auth.site_policy_revision p WHERE to_jsonb(p)->>'super_account' IS NOT NULL) THEN
  RAISE EXCEPTION 'V4_DESIGNATION_REQUIRES_VERIFIED_BACKUP';
 END IF;
END $$;
INSERT INTO bp_auth.site_policy(tenant,site,state,policy)
 SELECT p.tenant,p.site,p.state,CASE WHEN p.state='ready' THEN jsonb_build_object(
 'version',p.version,'alias',p.alias,'first',p.first_account,
 'accounts',coalesce((SELECT jsonb_agg(jsonb_build_object(
  'id',a.id,'user',a.user_id,'creator',a.creator,'created',a.created,'enabled',a.enabled,
  'version',a.version,'role',ar.role_id) ORDER BY a.created DESC,a.id DESC)
  FROM bp_auth.site_account a LEFT JOIN bp_auth.site_account_role ar
  ON (a.tenant,a.site,a.id)=(ar.tenant,ar.site,ar.account_id)
  WHERE (a.tenant,a.site)=(p.tenant,p.site)),'[]'::jsonb),
 'roles',coalesce((SELECT jsonb_agg(jsonb_build_object(
  'id',r.id,'name',r.name,'description',r.description,'creator',r.creator,'created',r.created,
  'enabled',r.enabled,'version',r.version,'rights',ARRAY(SELECT permission
  FROM bp_auth.site_role_permission g WHERE (g.tenant,g.site,g.role_id)=(r.tenant,r.site,r.id)
  ORDER BY permission)) ORDER BY r.created DESC,r.id DESC)
  FROM bp_auth.site_role r WHERE (r.tenant,r.site)=(p.tenant,p.site)),'[]'::jsonb)) END
 FROM bp_auth.site_policy_revision p
 ON CONFLICT(tenant,site) DO UPDATE SET state=excluded.state,policy=excluded.policy;
UPDATE bp_auth.site_session SET revoked=true;
ALTER TABLE bp_auth.site_session DROP CONSTRAINT site_session_tenant_site_fkey;
ALTER TABLE bp_auth.site_session ADD CONSTRAINT site_session_tenant_site_fkey
 FOREIGN KEY(tenant,site) REFERENCES bp_auth.site_policy;
-- Clear v3 rows so a subsequent upgrade imports changes made by v2.
TRUNCATE bp_auth.site_role_permission,bp_auth.site_account_role,bp_auth.site_account,
 bp_auth.site_role,bp_auth.site_policy_revision;
COMMIT;
