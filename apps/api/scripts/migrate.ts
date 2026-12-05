/**
 * Applies SQL migrations in apps/api/migrations in filename order.
 * Uses DATABASE_MIGRATOR_URL (schema owner). Each file runs in its own transaction and
 * is recorded in schema_migrations with a checksum; a changed, already-applied file aborts.
 */
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

export async function migrate(connectionString: string, log = console.log): Promise<void> {
  // Works from source (scripts/) and from the compiled build (dist/scripts/).
  const here = path.dirname(fileURLToPath(import.meta.url));
  const dir = [path.join(here, "..", "migrations"), path.join(here, "..", "..", "migrations")].find((d) => existsSync(d))!;
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      filename text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())`);
    const applied = new Map<string, string>(
      (await client.query("SELECT filename, checksum FROM schema_migrations")).rows.map((r) => [r.filename, r.checksum]),
    );
    const files = (await readdir(dir)).filter((f) => /^\d{4}_.+\.sql$/.test(f)).sort();
    for (const file of files) {
      const sql = await readFile(path.join(dir, file), "utf8");
      const checksum = createHash("sha256").update(sql).digest("hex");
      const prior = applied.get(file);
      if (prior) {
        if (prior !== checksum) throw new Error(`Migration ${file} was modified after being applied. Create a new migration instead.`);
        continue;
      }
      log(`applying ${file}`);
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query("INSERT INTO schema_migrations (filename, checksum) VALUES ($1, $2)", [file, checksum]);
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK");
        throw new Error(`Migration ${file} failed: ${(err as Error).message}`);
      }
    }
    log("migrations up to date");
  } finally {
    await client.end();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const url = process.env.DATABASE_MIGRATOR_URL;
  if (!url) {
    console.error("DATABASE_MIGRATOR_URL is not set");
    process.exit(1);
  }
  migrate(url).catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
