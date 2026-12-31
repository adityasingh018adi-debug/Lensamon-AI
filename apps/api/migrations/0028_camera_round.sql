-- 0028 Camera round: a person looks at each camera and marks it OK, or a problem that becomes a fix-it task. Only adds.
ALTER TABLE tasks DROP CONSTRAINT tasks_source_check;
ALTER TABLE tasks ADD CONSTRAINT tasks_source_check CHECK (source IN ('manual', 'alert', 'checklist', 'temperature', 'photo', 'camera'));

CREATE TABLE camera_reviews (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  camera_id   uuid NOT NULL,
  result      text NOT NULL CHECK (result IN ('ok', 'problem')),
  reason      text CHECK (length(reason) <= 500),
  task_id     uuid,
  reviewed_by uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CHECK ((result = 'problem') = (reason IS NOT NULL)),
  FOREIGN KEY (tenant_id, camera_id) REFERENCES cameras (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, task_id) REFERENCES tasks (tenant_id, id) ON DELETE SET NULL (task_id),
  FOREIGN KEY (tenant_id, reviewed_by) REFERENCES tenant_users (tenant_id, id) ON DELETE SET NULL (reviewed_by)
);
CREATE INDEX camera_reviews_latest_idx ON camera_reviews (tenant_id, camera_id, created_at DESC);
ALTER TABLE camera_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE camera_reviews FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON camera_reviews USING (tenant_id BETWEEN app_tenant_lo() AND app_tenant_hi())
  WITH CHECK (app_is_platform_admin() OR (tenant_id IS NOT NULL AND tenant_id = app_current_tenant()));
GRANT SELECT, INSERT, UPDATE, DELETE ON camera_reviews TO lensmon_app;
