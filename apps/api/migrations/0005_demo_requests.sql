-- 0005 Demo requests from the public website (platform-only data).
CREATE TABLE demo_requests (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  full_name    text NOT NULL CHECK (length(full_name) BETWEEN 1 AND 120),
  company      text NOT NULL CHECK (length(company) BETWEEN 1 AND 160),
  email        citext NOT NULL,
  phone        text,
  camera_count integer CHECK (camera_count IS NULL OR camera_count BETWEEN 1 AND 100000),
  message      text CHECK (message IS NULL OR length(message) <= 2000),
  status       text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'contacted', 'converted', 'closed')),
  ip           inet,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX demo_requests_created_idx ON demo_requests (created_at DESC);
ALTER TABLE demo_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE demo_requests FORCE ROW LEVEL SECURITY;
CREATE POLICY demo_requests_insert ON demo_requests FOR INSERT WITH CHECK (true);
CREATE POLICY demo_requests_platform ON demo_requests FOR SELECT USING (app_is_platform_admin());
CREATE POLICY demo_requests_platform_update ON demo_requests FOR UPDATE USING (app_is_platform_admin()) WITH CHECK (app_is_platform_admin());
GRANT SELECT, INSERT, UPDATE ON demo_requests TO lensmon_app;
