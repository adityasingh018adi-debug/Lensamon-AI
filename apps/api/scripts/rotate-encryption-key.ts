/**
 * Re-encrypts stored camera passwords and two-factor secrets with the newest key in
 * CREDENTIALS_ENCRYPTION_KEYS (docs/operations/deployment.md, "Rotating the encryption key").
 *
 *   pnpm --filter @lensmon/api rotate-key -- --dry-run      # count what would change
 *   pnpm --filter @lensmon/api rotate-key                   # do it (one transaction)
 *   pnpm --filter @lensmon/api rotate-key -- --tenant <id>  # one client only
 *   docker compose -f docker-compose.prod.yml run --rm api node dist/scripts/rotate-encryption-key.js
 */
import { createDb } from "../src/db.js";
import { CredentialVault } from "../src/security/credentials.js";
import { rotateEncryptionKey } from "../src/security/rotate.js";
import { resolveFileSecrets } from "../src/config.js";
import { readFileSync } from "node:fs";

const env = resolveFileSecrets(process.env, (p) => readFileSync(p, "utf8"));
if (!env.DATABASE_URL || !env.CREDENTIALS_ENCRYPTION_KEYS) throw new Error("DATABASE_URL and CREDENTIALS_ENCRYPTION_KEYS must be set");
const db = createDb(env.DATABASE_URL);
const r = await rotateEncryptionKey(db, new CredentialVault(env.CREDENTIALS_ENCRYPTION_KEYS), {
  dryRun: process.argv.includes("--dry-run"),
  tenantId: process.argv.includes("--tenant") ? process.argv[process.argv.indexOf("--tenant") + 1] : undefined,
});
console.log(`${r.dryRun ? "Would re-encrypt" : "Re-encrypted"} ${r.cameraCredentials} camera credential(s) and ${r.twoFactorSecrets} two-factor secret(s) with key version ${r.keyVersion}.`);
if (!r.dryRun) console.log("When a dry run reports 0 and 0, older key versions can be removed from CREDENTIALS_ENCRYPTION_KEYS.");
await db.close();
