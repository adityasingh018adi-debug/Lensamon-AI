-- 0025 Phone alerts (Web Push) and fix-it tasks. Only adds; nothing existing is changed or removed.

-- ---------------------------------------------------------------- fix-it tasks
CREATE TABLE tasks (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  branch_id       uuid NOT NULL,
  -- Set when the task is about one camera: only people who may see that camera see the task.
  camera_id       uuid,
  source          text NOT NULL CHECK (source IN ('manual', 'alert', 'checklist', 'temperature', 'photo')),
  -- The alert, checklist entry, temperature reading or photo it came from. No foreign key: the record may be deleted by retention.
  source_id       uuid CHECK ((source = 'manual') = (source_id IS NULL)),
  title           text NOT NULL CHECK (length(title) BETWEEN 2 AND 200),
  details         text CHECK (length(details) <= 1000),
  priority        text NOT NULL DEFAULT 'medium' CHECK (priority IN ('critical', 'high', 'medium', 'low')),
  photo_required  boolean NOT NULL DEFAULT false,
  assigned_to     uuid,
  due_at          timestamptz,
  -- open -> done (waiting for a check) -> approved, or back to open; or cancelled
  status          text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'approved', 'cancelled')),
  before_media_key text,
  after_media_key text,
  done_note       text CHECK (length(done_note) <= 1000),
  done_by         uuid,
  done_at         timestamptz,
  closed_by       uuid,
  closed_at       timestamptz,
  reminded_at     timestamptz,
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES branches (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, camera_id) REFERENCES cameras (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, assigned_to) REFERENCES tenant_users (tenant_id, id) ON DELETE SET NULL (assigned_to),
  FOREIGN KEY (tenant_id, done_by) REFERENCES tenant_users (tenant_id, id) ON DELETE SET NULL (done_by),
  FOREIGN KEY (tenant_id, closed_by) REFERENCES tenant_users (tenant_id, id) ON DELETE SET NULL (closed_by),
  FOREIGN KEY (tenant_id, created_by) REFERENCES tenant_users (tenant_id, id) ON DELETE SET NULL (created_by)
);
CREATE INDEX tasks_list_idx ON tasks (tenant_id, status, due_at);
CREATE INDEX tasks_overdue_idx ON tasks (due_at) WHERE status = 'open' AND reminded_at IS NULL;
-- One running task per problem.
CREATE UNIQUE INDEX tasks_source_uniq ON tasks (tenant_id, source, source_id) WHERE source_id IS NOT NULL AND status IN ('open', 'done');

CREATE TABLE task_events (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  task_id       uuid NOT NULL,
  actor_user_id uuid,
  action        text NOT NULL CHECK (action IN ('created', 'edited', 'assigned', 'unassigned', 'done', 'approved', 'sent_back', 'cancelled', 'comment', 'overdue')),
  note          text CHECK (length(note) <= 1000),
  created_at    timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, task_id) REFERENCES tasks (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, actor_user_id) REFERENCES tenant_users (tenant_id, id) ON DELETE SET NULL (actor_user_id)
);
CREATE INDEX task_events_task_idx ON task_events (tenant_id, task_id, created_at);

-- ---------------------------------------------------------------- phone alerts
CREATE TABLE push_subscriptions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  user_id     uuid NOT NULL,
  -- The sign-in it was turned on from; signing out there turns it off.
  session_id  uuid REFERENCES user_sessions (id) ON DELETE SET NULL,
  -- The browser maker's delivery address and the browser's public key: messages are encrypted for that browser only.
  endpoint    text NOT NULL UNIQUE CHECK (length(endpoint) <= 1000),
  p256dh      text NOT NULL,
  auth_secret text NOT NULL,
  label       text NOT NULL CHECK (length(label) <= 80),
  created_at  timestamptz NOT NULL DEFAULT now(),
  last_ok_at  timestamptz,
  last_error  text,
  FOREIGN KEY (tenant_id, user_id) REFERENCES tenant_users (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX push_subscriptions_user_idx ON push_subscriptions (tenant_id, user_id);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['tasks', 'task_events', 'push_subscriptions'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id BETWEEN app_tenant_lo() AND app_tenant_hi())
      WITH CHECK (app_is_platform_admin() OR (tenant_id IS NOT NULL AND tenant_id = app_current_tenant()))', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO lensmon_app', t);
  END LOOP;
END $$;

-- This installation's own signing key for phone alerts, made on first use. The private part is encrypted like camera passwords.
CREATE TABLE push_server_key (
  only_one    boolean PRIMARY KEY DEFAULT true CHECK (only_one),
  public_key  text NOT NULL,
  ciphertext  bytea NOT NULL,
  iv          bytea NOT NULL,
  auth_tag    bytea NOT NULL,
  key_version integer NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE push_server_key ENABLE ROW LEVEL SECURITY;
ALTER TABLE push_server_key FORCE ROW LEVEL SECURITY;
CREATE POLICY platform_only ON push_server_key FOR ALL USING (app_is_platform_admin()) WITH CHECK (app_is_platform_admin());
GRANT SELECT, INSERT, UPDATE ON push_server_key TO lensmon_app;

-- The lowest alert priority sent to the person's phones. Tasks and escalations are always sent.
ALTER TABLE tenant_users ADD COLUMN push_min_priority text NOT NULL DEFAULT 'high' CHECK (push_min_priority IN ('critical', 'high', 'medium', 'low'));

ALTER TABLE notifications
  ADD COLUMN task_id uuid,
  ADD COLUMN push_attempts smallint NOT NULL DEFAULT 0,
  -- When a phone message for this in-app notification is due. NULL = finished.
  ADD COLUMN push_next_at timestamptz,
  ADD CONSTRAINT notifications_task_fkey FOREIGN KEY (tenant_id, task_id) REFERENCES tasks (tenant_id, id) ON DELETE CASCADE;
-- Set after adding the column, so older notifications are never sent to phones.
ALTER TABLE notifications ALTER COLUMN push_next_at SET DEFAULT now();
CREATE INDEX notifications_push_idx ON notifications (push_next_at) WHERE channel = 'in_app' AND push_next_at IS NOT NULL;
CREATE INDEX notifications_task_idx ON notifications (tenant_id, task_id) WHERE task_id IS NOT NULL;
