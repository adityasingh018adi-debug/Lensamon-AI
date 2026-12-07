-- Phase 8: evidence snapshots in S3-compatible object storage.
--
-- media_objects keeps one row per snapshot (tenant, camera, size, expiry; RLS as before). The bytes
-- are either in the row (storage = 'db', the default for small installs and development) or in
-- the object store under a per-tenant prefix (storage = 's3', object_key set).
--
-- Rows disappear in several ways: expiry, camera deletion (cascade), tenant purge. A trigger copies
-- the object key of every deleted 's3' row into storage_deletions, and the worker deletes those
-- objects from the bucket. So no path can leave footage behind in the bucket by accident.

ALTER TABLE media_objects
  ALTER COLUMN data DROP NOT NULL,
  ADD COLUMN storage    text NOT NULL DEFAULT 'db' CHECK (storage IN ('db', 's3')),
  ADD COLUMN object_key text CHECK (object_key ~ '^tenants/[0-9a-f-]{36}/[a-z]+/[0-9a-f-]{36}\.(jpg|png)$');

ALTER TABLE media_objects ADD CONSTRAINT media_objects_storage_payload CHECK (
  (storage = 'db' AND data IS NOT NULL AND object_key IS NULL) OR
  (storage = 's3' AND data IS NULL AND object_key IS NOT NULL));

-- The object key must sit under the row's own tenant prefix.
ALTER TABLE media_objects ADD CONSTRAINT media_objects_key_tenant CHECK (
  object_key IS NULL OR object_key LIKE 'tenants/' || tenant_id::text || '/%');

CREATE TABLE storage_deletions (
  id          bigserial PRIMARY KEY,
  object_key  text NOT NULL,
  attempts    integer NOT NULL DEFAULT 0,
  last_error  text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  next_try_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX storage_deletions_due_idx ON storage_deletions (next_try_at);
ALTER TABLE storage_deletions ENABLE ROW LEVEL SECURITY;
ALTER TABLE storage_deletions FORCE ROW LEVEL SECURITY;
CREATE POLICY platform_only ON storage_deletions FOR ALL
  USING (app_is_platform_admin()) WITH CHECK (app_is_platform_admin());
GRANT SELECT, UPDATE, DELETE ON storage_deletions TO lensmon_app;

-- Runs as the table owner so that a delete in a tenant context can still queue the object.
CREATE FUNCTION media_objects_queue_deletion() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE prev text := coalesce(current_setting('app.is_platform_admin', true), '');
BEGIN
  IF OLD.storage = 's3' THEN
    PERFORM set_config('app.is_platform_admin', 'true', true);
    INSERT INTO storage_deletions (object_key) VALUES (OLD.object_key);
    PERFORM set_config('app.is_platform_admin', prev, true);
  END IF;
  RETURN OLD;
END $$;
REVOKE ALL ON FUNCTION media_objects_queue_deletion() FROM PUBLIC;

CREATE TRIGGER media_objects_queue_deletion AFTER DELETE ON media_objects
  FOR EACH ROW EXECUTE FUNCTION media_objects_queue_deletion();
