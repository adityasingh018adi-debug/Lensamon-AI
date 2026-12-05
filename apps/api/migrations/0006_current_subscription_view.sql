-- 0006 Latest subscription per tenant with an effective status.
-- security_invoker = true makes the view obey the caller's RLS policies (PG15+);
-- without it a view would run with the owner's rights and bypass tenant isolation.
CREATE VIEW current_subscriptions WITH (security_invoker = true) AS
SELECT DISTINCT ON (s.tenant_id)
  s.*,
  s.camera_limit + s.extra_cameras AS total_camera_limit,
  p.code AS plan_code,
  p.name AS plan_name,
  CASE
    WHEN s.status IN ('trialing', 'active', 'past_due') AND s.current_period_end < now() THEN 'expired'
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
