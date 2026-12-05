export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL ?? "postgres://lensmon_app:dev_app_pw@localhost:5432/lensmon_test";
export const TEST_MIGRATOR_URL = process.env.TEST_DATABASE_MIGRATOR_URL ?? "postgres://lensmon_migrator:dev_migrator_pw@localhost:5432/lensmon_test";
