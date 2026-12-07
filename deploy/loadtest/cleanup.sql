-- Removes everything seed.sql created.  psql "$ADMIN_URL" -v confirm=<database name> -f deploy/loadtest/cleanup.sql
\set ON_ERROR_STOP on
SELECT current_database() = :'confirm' AS ok \gset
\if :ok
\else
  \echo 'Refusing: pass -v confirm=<this database name>.'
  \quit
\endif
BEGIN;
SELECT set_config('app.is_platform_admin', 'true', true);
DROP SCHEMA IF EXISTS loadtest CASCADE;
DELETE FROM tenants WHERE slug LIKE 'loadtest-%' AND name LIKE '[LOADTEST]%';
COMMIT;
