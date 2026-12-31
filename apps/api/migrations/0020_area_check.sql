-- 0020 Area check: "keep this machine clear" and "does this area look like its clean photo".
--
-- The AI service compares a marked zone with one photo a camera manager approved. It is image comparison,
-- not a trained model: it says the area looks different, never what the difference is.

ALTER TABLE ai_rules DROP CONSTRAINT ai_rules_detection_type_check;
ALTER TABLE ai_rules ADD CONSTRAINT ai_rules_detection_type_check CHECK (detection_type IN
  ('person', 'vehicle', 'intrusion', 'loitering', 'tamper', 'obstruction', 'smoke', 'fire', 'object', 'custom', 'ppe', 'hand_hygiene', 'area_check'));

-- One approved photo per zone, kept until it is replaced or the zone is deleted (it is a setting, not evidence).
CREATE TABLE zone_references (
  zone_id   uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  version   uuid NOT NULL DEFAULT gen_random_uuid(),
  jpeg      bytea NOT NULL CHECK (octet_length(jpeg) BETWEEN 100 AND 2000000),
  taken_by  uuid,
  taken_at  timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, zone_id) REFERENCES detection_zones (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX zone_references_tenant_idx ON zone_references (tenant_id);
ALTER TABLE zone_references ENABLE ROW LEVEL SECURITY;
ALTER TABLE zone_references FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON zone_references USING (tenant_id BETWEEN app_tenant_lo() AND app_tenant_hi())
  WITH CHECK (app_is_platform_admin() OR (tenant_id IS NOT NULL AND tenant_id = app_current_tenant()));
GRANT SELECT, INSERT, UPDATE, DELETE ON zone_references TO lensmon_app;
