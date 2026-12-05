-- 0003 Billing, notifications, support, usage. Schema now; logic in Phases 4–6.

-- 18. invoices
CREATE TABLE invoices (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  subscription_id uuid,
  invoice_number  text NOT NULL UNIQUE,
  status          text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'issued', 'paid', 'void')),
  period_start    timestamptz,
  period_end      timestamptz,
  subtotal_paise  bigint NOT NULL CHECK (subtotal_paise >= 0),
  discount_paise  bigint NOT NULL DEFAULT 0,
  cgst_paise      bigint NOT NULL DEFAULT 0,
  sgst_paise      bigint NOT NULL DEFAULT 0,
  igst_paise      bigint NOT NULL DEFAULT 0,
  total_paise     bigint NOT NULL CHECK (total_paise >= 0),
  currency        text NOT NULL DEFAULT 'INR',
  buyer_gstin     text,
  place_of_supply text,
  line_items      jsonb NOT NULL DEFAULT '[]',
  issued_at       timestamptz,
  due_at          timestamptz,
  paid_at         timestamptz,
  pdf_object_key  text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, subscription_id) REFERENCES subscriptions (tenant_id, id)
);
CREATE INDEX invoices_tenant_idx ON invoices (tenant_id, created_at DESC);

-- 17. payments
CREATE TABLE payments (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  subscription_id     uuid,
  invoice_id          uuid,
  provider            text NOT NULL DEFAULT 'razorpay' CHECK (provider IN ('razorpay', 'manual')),
  provider_order_id   text,
  provider_payment_id text UNIQUE,
  amount_paise        bigint NOT NULL CHECK (amount_paise >= 0),
  refunded_paise      bigint NOT NULL DEFAULT 0,
  currency            text NOT NULL DEFAULT 'INR',
  status              text NOT NULL CHECK (status IN ('created', 'authorized', 'captured', 'failed', 'refunded', 'partially_refunded')),
  method              text,
  failure_reason      text,
  captured_at         timestamptz,
  raw                 jsonb,
  recorded_by         uuid REFERENCES tenant_users (id) ON DELETE SET NULL, -- for manual payments
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, subscription_id) REFERENCES subscriptions (tenant_id, id),
  FOREIGN KEY (tenant_id, invoice_id) REFERENCES invoices (tenant_id, id)
);
CREATE INDEX payments_tenant_idx ON payments (tenant_id, created_at DESC);
CREATE INDEX payments_status_idx ON payments (status, created_at DESC);
CREATE TRIGGER payments_updated_at BEFORE UPDATE ON payments
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- 18a. webhook_events: idempotency store (platform only)
CREATE TABLE webhook_events (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider         text NOT NULL,
  event_id         text NOT NULL,
  event_type       text NOT NULL,
  signature_valid  boolean NOT NULL,
  payload          jsonb NOT NULL,
  received_at      timestamptz NOT NULL DEFAULT now(),
  processed_at     timestamptz,
  processing_error text,
  UNIQUE (provider, event_id)
);

CREATE TABLE coupons (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code             citext NOT NULL UNIQUE,
  discount_type    text NOT NULL CHECK (discount_type IN ('percent', 'fixed')),
  discount_value   bigint NOT NULL CHECK (discount_value > 0),
  valid_from       timestamptz,
  valid_until      timestamptz,
  max_redemptions  integer,
  redemptions      integer NOT NULL DEFAULT 0,
  applicable_plans text[] NOT NULL DEFAULT '{}',
  is_active        boolean NOT NULL DEFAULT true,
  created_at       timestamptz NOT NULL DEFAULT now()
);

-- 19. notifications + rules
CREATE TABLE notification_rules (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  priority    text NOT NULL CHECK (priority IN ('critical', 'high', 'medium', 'low')),
  channels    text[] NOT NULL DEFAULT '{in_app}',
  recipients  jsonb NOT NULL DEFAULT '[]',
  quiet_hours jsonb,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, priority)
);

CREATE TABLE notifications (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  user_id       uuid,
  alert_id      uuid,
  channel       text NOT NULL CHECK (channel IN ('in_app', 'email', 'whatsapp')),
  template      text NOT NULL,
  recipient     text,
  subject       text,
  body          text,
  status        text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'delivered', 'failed', 'read')),
  attempts      integer NOT NULL DEFAULT 0,
  last_error    text,
  dedup_key     text,
  next_retry_at timestamptz,
  sent_at       timestamptz,
  read_at       timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, user_id) REFERENCES tenant_users (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, alert_id) REFERENCES alerts (tenant_id, id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX notifications_dedup_uniq ON notifications (tenant_id, dedup_key) WHERE dedup_key IS NOT NULL;
CREATE INDEX notifications_user_idx ON notifications (tenant_id, user_id, created_at DESC);
CREATE INDEX notifications_retry_idx ON notifications (next_retry_at) WHERE status IN ('pending', 'failed');

-- 21. support tickets
CREATE TABLE support_tickets (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  created_by  uuid,
  subject     text NOT NULL CHECK (length(subject) BETWEEN 3 AND 200),
  category    text NOT NULL DEFAULT 'general' CHECK (category IN ('general', 'camera', 'billing', 'ai', 'account', 'bug')),
  priority    text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
  status      text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'pending', 'resolved', 'closed')),
  assigned_to uuid REFERENCES tenant_users (id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES tenant_users (tenant_id, id) ON DELETE SET NULL (created_by)
);
CREATE INDEX support_tickets_tenant_idx ON support_tickets (tenant_id, status, created_at DESC);
CREATE TRIGGER support_tickets_updated_at BEFORE UPDATE ON support_tickets
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE support_ticket_messages (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL,
  ticket_id      uuid NOT NULL,
  author_user_id uuid REFERENCES tenant_users (id) ON DELETE SET NULL,
  body           text NOT NULL,
  is_internal    boolean NOT NULL DEFAULT false,  -- platform staff notes, hidden from client
  created_at     timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, ticket_id) REFERENCES support_tickets (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX support_ticket_messages_idx ON support_ticket_messages (tenant_id, ticket_id, created_at);

-- 23. usage_records (daily rollups)
CREATE TABLE usage_records (
  id        bigserial PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  day       date NOT NULL,
  metric    text NOT NULL CHECK (metric IN ('cameras_connected', 'ai_frames', 'ai_events', 'storage_bytes', 'stream_minutes', 'notifications_sent')),
  quantity  bigint NOT NULL DEFAULT 0,
  UNIQUE (tenant_id, day, metric)
);
