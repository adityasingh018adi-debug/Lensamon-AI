-- 0001 Foundation: tenant context helpers, tenants, users, auth, branches, plans,
-- subscriptions, settings, audit log.
-- Runs as lensmon_migrator (schema owner). Runtime role lensmon_app gets grants in 0004.

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS citext;

-- ---------------------------------------------------------------------------
-- Request context. The API sets these with set_config(..., true) at the start of
-- every transaction, from the server-side session only.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_current_tenant() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('app.tenant_id', true), '')::uuid
$$;

CREATE OR REPLACE FUNCTION app_is_platform_admin() RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT coalesce(current_setting('app.is_platform_admin', true), '') = 'true'
$$;

CREATE OR REPLACE FUNCTION app_current_user() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('app.user_id', true), '')::uuid
$$;

CREATE OR REPLACE FUNCTION set_updated_at() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END $$;

-- ---------------------------------------------------------------------------
-- 1. tenants
-- ---------------------------------------------------------------------------
CREATE TABLE tenants (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name             text NOT NULL CHECK (length(name) BETWEEN 2 AND 160),
  legal_name       text,
  slug             citext NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,62}$'),
  gstin            text CHECK (gstin IS NULL OR gstin ~ '^[0-9]{2}[A-Z0-9]{13}$'),
  contact_name     text,
  contact_email    citext,
  contact_phone    text,
  address_line     text,
  city             text,
  state            text,
  pincode          text,
  country          text NOT NULL DEFAULT 'IN',
  status           text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  suspended_reason text,
  notes            text,               -- platform-internal notes, hidden from client
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  deleted_at       timestamptz,        -- soft delete; restorable until purge
  purge_after      timestamptz
);
CREATE INDEX tenants_status_idx ON tenants (status) WHERE deleted_at IS NULL;
CREATE TRIGGER tenants_updated_at BEFORE UPDATE ON tenants
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Defence in depth: only the platform admin context may change lifecycle columns.
CREATE OR REPLACE FUNCTION tenants_guard_lifecycle() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT app_is_platform_admin() AND (
       NEW.status IS DISTINCT FROM OLD.status
    OR NEW.deleted_at IS DISTINCT FROM OLD.deleted_at
    OR NEW.purge_after IS DISTINCT FROM OLD.purge_after
    OR NEW.slug IS DISTINCT FROM OLD.slug
    OR NEW.notes IS DISTINCT FROM OLD.notes
    OR NEW.suspended_reason IS DISTINCT FROM OLD.suspended_reason) THEN
    RAISE EXCEPTION 'only the platform administrator may change tenant lifecycle fields'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER tenants_guard BEFORE UPDATE ON tenants
  FOR EACH ROW EXECUTE FUNCTION tenants_guard_lifecycle();

-- ---------------------------------------------------------------------------
-- 3. user_roles (catalogue)
-- ---------------------------------------------------------------------------
CREATE TABLE user_roles (
  code        text PRIMARY KEY,
  name        text NOT NULL,
  description text NOT NULL,
  scope       text NOT NULL CHECK (scope IN ('platform', 'tenant')),
  permissions jsonb NOT NULL DEFAULT '[]'
);
INSERT INTO user_roles (code, name, description, scope, permissions) VALUES
  ('super_admin',   'Super Admin',  'Platform owner. Manages all clients, plans and platform configuration.', 'platform', '["*"]'),
  ('client_admin',  'Client Admin', 'Company administrator. Full access to their own company only.', 'tenant',
     '["company.manage","branches.manage","users.manage","cameras.manage","cameras.view","alerts.manage","alerts.view","reports.view","billing.manage","support.manage","audit.view"]'),
  ('client_viewer', 'Viewer',       'Read-only access to authorised cameras, alerts and reports.', 'tenant',
     '["cameras.view","alerts.view","reports.view"]');

-- ---------------------------------------------------------------------------
-- 2. tenant_users  (platform staff have tenant_id NULL)
-- ---------------------------------------------------------------------------
CREATE TABLE tenant_users (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid REFERENCES tenants (id) ON DELETE CASCADE,
  role                text NOT NULL REFERENCES user_roles (code),
  email               citext NOT NULL CHECK (email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  full_name           text NOT NULL CHECK (length(full_name) BETWEEN 1 AND 120),
  phone               text,
  password_hash       text,                 -- argon2id; NULL until invitation accepted
  status              text NOT NULL DEFAULT 'active' CHECK (status IN ('invited', 'active', 'disabled')),
  failed_login_count  integer NOT NULL DEFAULT 0,
  locked_until        timestamptz,
  last_login_at       timestamptz,
  password_changed_at timestamptz,
  totp_secret_enc     bytea,                -- Phase 7 (encrypted)
  totp_enabled        boolean NOT NULL DEFAULT false,
  extra_permissions   jsonb NOT NULL DEFAULT '[]', -- explicit grants for viewers
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  deleted_at          timestamptz,
  CONSTRAINT platform_role_has_no_tenant CHECK ((role = 'super_admin') = (tenant_id IS NULL)),
  UNIQUE (tenant_id, id)
);
CREATE UNIQUE INDEX tenant_users_email_uniq ON tenant_users (email) WHERE deleted_at IS NULL;
CREATE INDEX tenant_users_tenant_idx ON tenant_users (tenant_id) WHERE deleted_at IS NULL;
CREATE TRIGGER tenant_users_updated_at BEFORE UPDATE ON tenant_users
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------------------
-- 3a. sessions, 3b. password reset tokens, 3c. login attempts
-- ---------------------------------------------------------------------------
CREATE TABLE user_sessions (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash   bytea NOT NULL UNIQUE,       -- sha256 of the cookie value
  user_id      uuid NOT NULL REFERENCES tenant_users (id) ON DELETE CASCADE,
  tenant_id    uuid REFERENCES tenants (id) ON DELETE CASCADE,
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL,        -- absolute expiry
  revoked_at   timestamptz,
  ip           inet,
  user_agent   text
);
CREATE INDEX user_sessions_user_idx ON user_sessions (user_id) WHERE revoked_at IS NULL;
CREATE INDEX user_sessions_tenant_idx ON user_sessions (tenant_id) WHERE revoked_at IS NULL;

CREATE TABLE password_reset_tokens (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash bytea NOT NULL UNIQUE,
  user_id    uuid NOT NULL REFERENCES tenant_users (id) ON DELETE CASCADE,
  tenant_id  uuid REFERENCES tenants (id) ON DELETE CASCADE,
  purpose    text NOT NULL DEFAULT 'reset' CHECK (purpose IN ('reset', 'invite')),
  expires_at timestamptz NOT NULL,
  used_at    timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX password_reset_tokens_user_idx ON password_reset_tokens (user_id);

CREATE TABLE login_attempts (
  id         bigserial PRIMARY KEY,
  email      citext NOT NULL,
  ip         inet,
  success    boolean NOT NULL,
  reason     text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX login_attempts_email_idx ON login_attempts (email, created_at DESC);
CREATE INDEX login_attempts_ip_idx ON login_attempts (ip, created_at DESC);

-- ---------------------------------------------------------------------------
-- 4. branches
-- ---------------------------------------------------------------------------
CREATE TABLE branches (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  name          text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  code          text,
  address_line  text,
  city          text,
  state         text,
  pincode       text,
  timezone      text NOT NULL DEFAULT 'Asia/Kolkata',
  contact_name  text,
  contact_phone text,
  is_active     boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, name)
);
CREATE TRIGGER branches_updated_at BEFORE UPDATE ON branches
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------------------
-- 16. subscription_plans (platform catalogue, editable by Super Admin)
-- ---------------------------------------------------------------------------
CREATE TABLE subscription_plans (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code                  text NOT NULL UNIQUE CHECK (code ~ '^[a-z0-9_]{2,40}$'),
  name                  text NOT NULL,
  description           text,
  camera_limit          integer CHECK (camera_limit IS NULL OR camera_limit > 0), -- NULL = custom
  price_monthly_paise   bigint CHECK (price_monthly_paise >= 0),
  price_quarterly_paise bigint CHECK (price_quarterly_paise >= 0),
  price_yearly_paise    bigint CHECK (price_yearly_paise >= 0),
  extra_camera_monthly_paise bigint CHECK (extra_camera_monthly_paise >= 0),
  currency              text NOT NULL DEFAULT 'INR',
  features              jsonb NOT NULL DEFAULT '[]',
  trial_days            integer NOT NULL DEFAULT 14 CHECK (trial_days >= 0),
  is_custom             boolean NOT NULL DEFAULT false,
  is_public             boolean NOT NULL DEFAULT true,
  is_active             boolean NOT NULL DEFAULT true,
  sort_order            integer NOT NULL DEFAULT 0,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER subscription_plans_updated_at BEFORE UPDATE ON subscription_plans
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Initial prices from the business brief. All editable in Super Admin → Plans.
-- Quarterly prices were not specified: left NULL (not offered) until set by the owner.
INSERT INTO subscription_plans (code, name, description, camera_limit, price_monthly_paise, price_yearly_paise, features, is_custom, sort_order) VALUES
  ('starter',      'Starter',      'For small shops and offices.',          4,  99900,  999000, '["live_monitoring","ai_person_detection","in_app_alerts","email_alerts","basic_reports"]', false, 1),
  ('growth',       'Growth',       'For growing businesses with more sites.', 8, 179900, 1799000, '["live_monitoring","ai_person_detection","ai_intrusion","in_app_alerts","email_alerts","reports","multi_branch"]', false, 2),
  ('professional', 'Professional', 'Advanced AI rules across many cameras.', 16, 299900, 2999000, '["live_monitoring","ai_person_detection","ai_vehicle_detection","ai_intrusion","ai_loitering","ai_tamper","in_app_alerts","email_alerts","reports","multi_branch","user_roles"]', false, 3),
  ('business',     'Business',     'For multi-location operations.',        32, 499900, 4999000, '["live_monitoring","ai_person_detection","ai_vehicle_detection","ai_intrusion","ai_loitering","ai_tamper","in_app_alerts","email_alerts","whatsapp_alerts","reports","multi_branch","user_roles","priority_support"]', false, 4),
  ('enterprise',   'Enterprise',   'Custom camera limits, pricing and features.', NULL, NULL, NULL, '["everything_in_business","custom_ai_rules","dedicated_support","sla"]', true, 5);

-- ---------------------------------------------------------------------------
-- 15. subscriptions
-- ---------------------------------------------------------------------------
CREATE TABLE subscriptions (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  plan_id                  uuid NOT NULL REFERENCES subscription_plans (id),
  status                   text NOT NULL CHECK (status IN ('trialing', 'active', 'past_due', 'suspended', 'cancelled', 'expired')),
  billing_cycle            text NOT NULL CHECK (billing_cycle IN ('monthly', 'quarterly', 'yearly', 'custom')),
  camera_limit             integer NOT NULL CHECK (camera_limit >= 0),
  extra_cameras            integer NOT NULL DEFAULT 0 CHECK (extra_cameras >= 0),
  price_paise              bigint NOT NULL DEFAULT 0 CHECK (price_paise >= 0),
  currency                 text NOT NULL DEFAULT 'INR',
  trial_ends_at            timestamptz,
  current_period_start     timestamptz NOT NULL,
  current_period_end       timestamptz NOT NULL,
  grace_period_ends_at     timestamptz,
  cancel_at_period_end     boolean NOT NULL DEFAULT false,
  cancelled_at             timestamptz,
  razorpay_subscription_id text UNIQUE,
  razorpay_customer_id     text,
  notes                    text,
  created_by               uuid REFERENCES tenant_users (id) ON DELETE SET NULL,
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now(),
  CHECK (current_period_end > current_period_start),
  UNIQUE (tenant_id, id)
);
-- At most one live subscription per tenant.
CREATE UNIQUE INDEX subscriptions_one_live_per_tenant ON subscriptions (tenant_id)
  WHERE status IN ('trialing', 'active', 'past_due', 'suspended');
CREATE INDEX subscriptions_period_end_idx ON subscriptions (current_period_end)
  WHERE status IN ('trialing', 'active', 'past_due');
CREATE TRIGGER subscriptions_updated_at BEFORE UPDATE ON subscriptions
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------------------
-- 22. system_settings
-- ---------------------------------------------------------------------------
CREATE TABLE system_settings (
  key         text PRIMARY KEY CHECK (key ~ '^[a-z0-9_.]{2,80}$'),
  value       jsonb NOT NULL,
  description text,
  updated_by  uuid REFERENCES tenant_users (id) ON DELETE SET NULL,
  updated_at  timestamptz NOT NULL DEFAULT now()
);
INSERT INTO system_settings (key, value, description) VALUES
  ('billing.default_trial_days',          '14',  'Default trial length for new clients (days).'),
  ('billing.grace_period_days',           '7',   'Days after a failed renewal before suspension.'),
  ('data.retention_days_after_expiry',    '90',  'Days customer data is kept after a subscription ends, before scheduled deletion.'),
  ('data.tenant_restore_window_days',     '30',  'Days a deleted client can be restored.'),
  ('security.session_absolute_hours',     '12',  'Maximum session lifetime (hours).'),
  ('security.session_idle_minutes',       '60',  'Session idle timeout (minutes).'),
  ('security.max_failed_logins',          '5',   'Failed logins before temporary account lock.'),
  ('security.lockout_minutes',            '15',  'Account lock duration (minutes).'),
  ('evidence.default_snapshot_retention_days', '30', 'Default retention for event snapshots (days).');

-- ---------------------------------------------------------------------------
-- 20. audit_logs (append-only: runtime role gets SELECT + INSERT only)
-- ---------------------------------------------------------------------------
CREATE TABLE audit_logs (
  id            bigserial PRIMARY KEY,
  tenant_id     uuid REFERENCES tenants (id) ON DELETE SET NULL,
  actor_user_id uuid REFERENCES tenant_users (id) ON DELETE SET NULL,
  actor_role    text,
  action        text NOT NULL,
  target_type   text,
  target_id     text,
  ip            inet,
  user_agent    text,
  metadata      jsonb NOT NULL DEFAULT '{}',
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_logs_tenant_idx ON audit_logs (tenant_id, created_at DESC);
CREATE INDEX audit_logs_created_idx ON audit_logs (created_at DESC);
