-- 0026 Morning summary: when each person wants it. Only adds.
ALTER TABLE tenant_users
  -- 'HH:MM' India time, 'off', or NULL for the default: 08:00 for Client Admins, off for everyone else.
  ADD COLUMN summary_at text CHECK (summary_at = 'off' OR summary_at ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  ADD COLUMN summary_email boolean NOT NULL DEFAULT true;
