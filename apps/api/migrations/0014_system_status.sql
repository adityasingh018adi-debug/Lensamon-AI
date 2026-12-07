-- Phase 8: the Super Admin system status page shows which migration the database is at.
-- schema_migrations holds only file names, checksums and times; the runtime role may read it, not change it.
GRANT SELECT ON schema_migrations TO lensmon_app;
