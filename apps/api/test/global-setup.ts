import pg from "pg";
import { migrate } from "../scripts/migrate.js";
import { TEST_MIGRATOR_URL } from "./env.js";

/**
 * Rebuilds the test database schema from zero on every run, so the suite also proves the
 * migrations apply cleanly to an empty database.
 */
export default async function setup() {
  if (!/test/.test(TEST_MIGRATOR_URL)) throw new Error("Refusing to run tests against a non-test database");
  const c = new pg.Client({ connectionString: TEST_MIGRATOR_URL });
  await c.connect();
  await c.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
  await c.end();
  await migrate(TEST_MIGRATOR_URL, () => {});
}
