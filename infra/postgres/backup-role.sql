-- Read-only role for backups (Phase 8). Runs once as a superuser / the managed database's admin user.
--   psql -v backup_password=... -d lensmon -f backup-role.sql
--
-- Why a separate role: every tenant table uses FORCE ROW LEVEL SECURITY, which also applies to the
-- table owner, so pg_dump as lensmon_migrator would stop with "query would be affected by row-level
-- security policy". This role may bypass RLS but can only read (pg_read_all_data, PostgreSQL 14+).
-- Use it for nothing else, and keep its password with the backup job only.
SELECT 'CREATE ROLE lensmon_backup LOGIN NOSUPERUSER BYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD ' || quote_literal(:'backup_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'lensmon_backup') \gexec
ALTER ROLE lensmon_backup SET default_transaction_read_only = on;
GRANT pg_read_all_data TO lensmon_backup;
