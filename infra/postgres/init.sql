-- Creates the database roles. Runs once as a superuser (docker-compose does this
-- automatically). Passwords come from psql variables: never commit real ones.
--   psql -v migrator_password=... -v app_password=... -f init.sql
SELECT 'CREATE ROLE lensmon_migrator LOGIN PASSWORD ' || quote_literal(:'migrator_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'lensmon_migrator') \gexec
SELECT 'CREATE ROLE lensmon_app LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD ' || quote_literal(:'app_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'lensmon_app') \gexec
SELECT 'CREATE DATABASE lensmon OWNER lensmon_migrator'
WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'lensmon') \gexec
SELECT 'CREATE DATABASE lensmon_test OWNER lensmon_migrator'
WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'lensmon_test') \gexec
\c lensmon
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS citext;
\c lensmon_test
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS citext;
