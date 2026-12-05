import pg from "pg";

// bigint (paise, byte counts) and numeric (confidence, fps) as JS numbers. Paise values stay far
// below Number.MAX_SAFE_INTEGER (≈ ₹90 trillion), so this is lossless for our data.
pg.types.setTypeParser(20, (v) => Number(v));
pg.types.setTypeParser(1700, (v) => Number(v));

export type DbContext = {
  tenantId: string | null;
  userId: string | null;
  isPlatformAdmin: boolean;
};

export const SYSTEM_CONTEXT: DbContext = { tenantId: null, userId: null, isPlatformAdmin: true };
export const ANON_CONTEXT: DbContext = { tenantId: null, userId: null, isPlatformAdmin: false };

export type Db = {
  pool: pg.Pool;
  /** Runs fn in a transaction with the tenant/RLS context set. Context only lives for this transaction. */
  tx<T>(ctx: DbContext, fn: (c: pg.PoolClient) => Promise<T>): Promise<T>;
  close(): Promise<void>;
};

export function createDb(connectionString: string): Db {
  const pool = new pg.Pool({ connectionString, max: 20, idleTimeoutMillis: 30_000 });
  return {
    pool,
    async tx(ctx, fn) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query(
          `SELECT set_config('app.tenant_id', $1, true),
                  set_config('app.user_id', $2, true),
                  set_config('app.is_platform_admin', $3, true)`,
          [ctx.tenantId ?? "", ctx.userId ?? "", ctx.isPlatformAdmin ? "true" : "false"],
        );
        const result = await fn(client);
        await client.query("COMMIT");
        return result;
      } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
  };
}
