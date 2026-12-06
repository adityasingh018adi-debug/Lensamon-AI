-- 0010 Phase 5 billing: checkout orders, GST invoices with a gap-free number series, coupon
-- redemptions, the seller's billing profile, renewal reminders and scheduled plan changes.
--
-- Money is always integer paise. Clients may READ their own orders and invoices; every write goes
-- through the API in platform context (see 0008), so a bug in a client route can never mark an
-- order paid or change a subscription.

-- The migrator is also subject to FORCE RLS; seed rows below need platform context.
SELECT set_config('app.is_platform_admin', 'true', true);

-- ---------------------------------------------------------------------------
-- Seller billing profile (single row). Invoices copy these details when issued, so a later edit
-- never changes an invoice already sent.
-- ---------------------------------------------------------------------------
CREATE TABLE billing_profile (
  id             boolean PRIMARY KEY DEFAULT true CHECK (id),
  legal_name     text CHECK (legal_name IS NULL OR length(legal_name) BETWEEN 2 AND 160),
  gstin          text CHECK (gstin IS NULL OR gstin ~ '^[0-9]{2}[A-Z0-9]{13}$'),
  address        text CHECK (address IS NULL OR length(address) <= 400),
  state_code     text CHECK (state_code IS NULL OR state_code ~ '^[0-9]{2}$'),
  email          text,
  phone          text,
  sac_code       text CHECK (sac_code IS NULL OR sac_code ~ '^[0-9]{4,8}$'),
  invoice_prefix text NOT NULL DEFAULT 'LM' CHECK (invoice_prefix ~ '^[A-Z0-9]{1,6}$'),
  gst_rate_bp    integer NOT NULL DEFAULT 1800 CHECK (gst_rate_bp BETWEEN 0 AND 2800), -- basis points: 1800 = 18%
  updated_by     uuid REFERENCES tenant_users (id) ON DELETE SET NULL,
  updated_at     timestamptz NOT NULL DEFAULT now()
);
INSERT INTO billing_profile (id) VALUES (true);

-- Gap-free invoice numbers per Indian financial year (April–March). A row is locked while an
-- invoice is numbered, so two payments can never get the same or a skipped number.
CREATE TABLE invoice_series (
  financial_year text PRIMARY KEY CHECK (financial_year ~ '^[0-9]{4}-[0-9]{2}$'),
  last_number    integer NOT NULL DEFAULT 0
);

-- ---------------------------------------------------------------------------
-- Checkout orders: one per purchase attempt. Amounts are fixed when the order is created and
-- are what Razorpay is asked to collect.
-- ---------------------------------------------------------------------------
CREATE TABLE billing_orders (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  subscription_id     uuid,            -- the live subscription when the order was made (if any)
  kind                text NOT NULL CHECK (kind IN ('purchase', 'renewal', 'upgrade')),
  plan_id             uuid NOT NULL REFERENCES subscription_plans (id),
  billing_cycle       text NOT NULL CHECK (billing_cycle IN ('monthly', 'quarterly', 'yearly')),
  camera_limit        integer NOT NULL CHECK (camera_limit >= 0),
  extra_cameras       integer NOT NULL DEFAULT 0 CHECK (extra_cameras >= 0),
  plan_price_paise    bigint NOT NULL CHECK (plan_price_paise >= 0),
  extras_price_paise  bigint NOT NULL DEFAULT 0 CHECK (extras_price_paise >= 0),
  credit_paise        bigint NOT NULL DEFAULT 0 CHECK (credit_paise >= 0),   -- unused value of the current period (upgrades)
  coupon_id           uuid REFERENCES coupons (id) ON DELETE SET NULL,
  discount_paise      bigint NOT NULL DEFAULT 0 CHECK (discount_paise >= 0),
  subtotal_paise      bigint NOT NULL CHECK (subtotal_paise >= 0),           -- taxable value
  cgst_paise          bigint NOT NULL DEFAULT 0,
  sgst_paise          bigint NOT NULL DEFAULT 0,
  igst_paise          bigint NOT NULL DEFAULT 0,
  total_paise         bigint NOT NULL CHECK (total_paise >= 0),
  currency            text NOT NULL DEFAULT 'INR',
  place_of_supply     text,            -- GST state code of the buyer
  provider            text NOT NULL CHECK (provider IN ('razorpay', 'manual')),
  provider_order_id   text UNIQUE,
  idempotency_key     text NOT NULL CHECK (length(idempotency_key) BETWEEN 8 AND 100),
  status              text NOT NULL DEFAULT 'created' CHECK (status IN ('created', 'paid', 'failed', 'expired', 'cancelled')),
  failure_reason      text,
  expires_at          timestamptz NOT NULL,
  paid_at             timestamptz,
  created_by          uuid REFERENCES tenant_users (id) ON DELETE SET NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, idempotency_key),
  CHECK (total_paise = subtotal_paise + cgst_paise + sgst_paise + igst_paise),
  FOREIGN KEY (tenant_id, subscription_id) REFERENCES subscriptions (tenant_id, id)
);
CREATE INDEX billing_orders_tenant_idx ON billing_orders (tenant_id, created_at DESC);
CREATE INDEX billing_orders_open_idx ON billing_orders (created_at) WHERE status = 'created';
CREATE TRIGGER billing_orders_updated_at BEFORE UPDATE ON billing_orders
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

ALTER TABLE payments ADD COLUMN billing_order_id uuid;
ALTER TABLE payments ADD FOREIGN KEY (tenant_id, billing_order_id) REFERENCES billing_orders (tenant_id, id);
ALTER TABLE payments ADD COLUMN reference text;  -- manual payments: bank / UPI reference
CREATE INDEX payments_order_idx ON payments (billing_order_id) WHERE billing_order_id IS NOT NULL;

ALTER TABLE invoices ADD COLUMN billing_order_id uuid UNIQUE;
ALTER TABLE invoices ADD FOREIGN KEY (tenant_id, billing_order_id) REFERENCES billing_orders (tenant_id, id);
ALTER TABLE invoices ADD COLUMN seller jsonb;     -- copy of billing_profile at issue time
ALTER TABLE invoices ADD COLUMN buyer jsonb;      -- copy of the client's name/address/GSTIN at issue time
ALTER TABLE invoices ADD COLUMN gst_rate_bp integer;
ALTER TABLE invoices ADD COLUMN credit_paise bigint NOT NULL DEFAULT 0;

-- ---------------------------------------------------------------------------
-- Coupons
-- ---------------------------------------------------------------------------
ALTER TABLE coupons ADD COLUMN description text;
ALTER TABLE coupons ADD COLUMN once_per_tenant boolean NOT NULL DEFAULT true;
ALTER TABLE coupons ADD CONSTRAINT coupons_percent_range CHECK (discount_type <> 'percent' OR discount_value <= 100);

CREATE TABLE coupon_redemptions (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  coupon_id        uuid NOT NULL REFERENCES coupons (id) ON DELETE CASCADE,
  tenant_id        uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  billing_order_id uuid NOT NULL UNIQUE,
  discount_paise   bigint NOT NULL CHECK (discount_paise >= 0),
  created_at       timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, billing_order_id) REFERENCES billing_orders (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX coupon_redemptions_coupon_idx ON coupon_redemptions (coupon_id, tenant_id);

-- ---------------------------------------------------------------------------
-- Renewal reminders: one row per (subscription, kind, period) so a reminder is sent once.
-- ---------------------------------------------------------------------------
CREATE TABLE billing_reminders (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  subscription_id uuid NOT NULL,
  kind            text NOT NULL CHECK (kind IN ('renewal_7d', 'renewal_1d', 'trial_3d', 'past_due', 'suspended', 'expired')),
  period_end      timestamptz NOT NULL,
  recipients      integer NOT NULL DEFAULT 0,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (subscription_id, kind, period_end),
  FOREIGN KEY (tenant_id, subscription_id) REFERENCES subscriptions (tenant_id, id) ON DELETE CASCADE
);

-- A downgrade (or a shorter cycle) takes effect at the end of the paid period:
-- {plan_id, billing_cycle, camera_limit, extra_cameras, price_paise, requested_by, requested_at}
ALTER TABLE subscriptions ADD COLUMN scheduled_change jsonb;

-- ---------------------------------------------------------------------------
-- RLS + grants
-- ---------------------------------------------------------------------------
ALTER TABLE billing_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing_orders FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_read ON billing_orders FOR SELECT
  USING (app_is_platform_admin() OR (tenant_id IS NOT NULL AND tenant_id = app_current_tenant()));
CREATE POLICY platform_write ON billing_orders FOR ALL USING (app_is_platform_admin()) WITH CHECK (app_is_platform_admin());

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['billing_profile', 'invoice_series', 'coupon_redemptions', 'billing_reminders']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY platform_only ON %I USING (app_is_platform_admin()) WITH CHECK (app_is_platform_admin())', t);
  END LOOP;
END $$;

GRANT SELECT, UPDATE ON billing_profile TO lensmon_app;
GRANT SELECT, INSERT, UPDATE ON invoice_series TO lensmon_app;
GRANT SELECT, INSERT, UPDATE ON billing_orders TO lensmon_app;
GRANT SELECT, INSERT ON coupon_redemptions TO lensmon_app;
GRANT SELECT, INSERT ON billing_reminders TO lensmon_app;

-- ---------------------------------------------------------------------------
-- current_subscriptions: add the grace period. A paid subscription whose period has ended stays
-- 'past_due' (service continues, renewal requested) until grace_period_ends_at, then 'suspended'.
-- Subscriptions without a grace date (trials, manual ones made before Phase 5) end as before.
-- ---------------------------------------------------------------------------
DROP VIEW current_subscriptions;
CREATE VIEW current_subscriptions WITH (security_invoker = true) AS
SELECT DISTINCT ON (s.tenant_id)
  s.*,
  s.camera_limit + s.extra_cameras AS total_camera_limit,
  p.code AS plan_code,
  p.name AS plan_name,
  CASE
    WHEN s.status = 'trialing' AND s.current_period_end < now() THEN 'expired'
    WHEN s.status IN ('active', 'past_due') AND s.current_period_end < now() THEN
      CASE
        WHEN s.cancel_at_period_end THEN 'expired'
        WHEN s.grace_period_ends_at IS NULL THEN 'expired'
        WHEN s.grace_period_ends_at > now() THEN 'past_due'
        ELSE 'suspended'
      END
    ELSE s.status
  END AS effective_status,
  CASE s.billing_cycle
    WHEN 'monthly'   THEN s.price_paise
    WHEN 'quarterly' THEN s.price_paise / 3
    WHEN 'yearly'    THEN s.price_paise / 12
    ELSE (s.price_paise * 30 / greatest(1, extract(epoch FROM s.current_period_end - s.current_period_start) / 86400))::bigint
  END AS monthly_value_paise
FROM subscriptions s
JOIN subscription_plans p ON p.id = s.plan_id
ORDER BY s.tenant_id, s.created_at DESC;

GRANT SELECT ON current_subscriptions TO lensmon_app;

INSERT INTO system_settings (key, value, description) VALUES
  ('billing.checkout_expiry_hours', '24', 'Hours an unpaid checkout order stays payable before it expires.'),
  ('billing.renewal_reminder_days', '7', 'Days before a paid period ends that the first renewal reminder is emailed.')
ON CONFLICT (key) DO NOTHING;
