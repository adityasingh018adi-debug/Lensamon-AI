-- 0022 Alert workflow: "under review" status, a responsible person, and escalation when nobody reacts.

ALTER TABLE alerts DROP CONSTRAINT alerts_status_check;
ALTER TABLE alerts ADD CONSTRAINT alerts_status_check CHECK (status IN ('open', 'notified', 'acknowledged', 'under_review', 'resolved', 'dismissed'));
ALTER TABLE alerts
  ADD COLUMN assigned_to  uuid,
  ADD COLUMN assigned_at  timestamptz,
  ADD COLUMN escalated_at timestamptz,
  ADD CONSTRAINT alerts_assigned_to_fkey FOREIGN KEY (tenant_id, assigned_to) REFERENCES tenant_users (tenant_id, id) ON DELETE SET NULL (assigned_to);

-- One open episode per camera and rule; "under review" is still open.
DROP INDEX alerts_open_episode_uniq;
CREATE UNIQUE INDEX alerts_open_episode_uniq ON alerts (tenant_id, dedup_key) WHERE status IN ('open', 'notified', 'acknowledged', 'under_review');
CREATE INDEX alerts_escalation_idx ON alerts (created_at) WHERE status IN ('open', 'notified') AND escalated_at IS NULL;

ALTER TABLE alert_actions DROP CONSTRAINT alert_actions_action_check;
ALTER TABLE alert_actions ADD CONSTRAINT alert_actions_action_check CHECK (action IN
  ('notified', 'acknowledged', 'under_review', 'assigned', 'unassigned', 'escalated', 'resolved', 'dismissed', 'confirmed', 'false_positive', 'comment', 'reopened'));

-- Minutes without a reaction before all Client Admins are told again. NULL = off.
ALTER TABLE tenants
  ADD COLUMN escalate_critical_min integer DEFAULT 15 CHECK (escalate_critical_min BETWEEN 5 AND 1440),
  ADD COLUMN escalate_high_min     integer CHECK (escalate_high_min BETWEEN 5 AND 1440),
  -- Only alerts newer than this escalate, so a new setting never sends old news.
  ADD COLUMN escalate_since        timestamptz NOT NULL DEFAULT now();
