/** Phone alerts (/api/tenant/push): the signed-in person's own devices and their own preference. */
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { dbContext, requireAuth, type Auth } from "../auth/context.js";
import { SYSTEM_CONTEXT } from "../db.js";
import { notifyInApp } from "../hygiene/service.js";
import { audit } from "../lib/audit.js";
import { badRequest, conflict, forbidden, notFound } from "../lib/errors.js";
import { pushKeys } from "../push/service.js";
import { isPushEndpoint, validPushKeys } from "../push/webpush.js";
import { randomUUID } from "node:crypto";

const MAX_DEVICES = 10;
const limit = { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } };

export default async function pushRoutes(app: FastifyInstance) {
  const { db, vault } = app.deps;
  const own = (req: FastifyRequest) => {
    const a = requireAuth(req);
    if (!a.tenantId || a.role === "super_admin") throw forbidden("This area is only available inside a client account");
    return a as Auth & { tenantId: string };
  };
  const meta = (req: FastifyRequest, a: Auth) => ({ tenantId: a.tenantId, actorUserId: a.userId, actorRole: a.role, ip: req.ip, userAgent: req.headers["user-agent"] ?? null });
  let publicKey: string | null = null;

  app.get("/", async (req) => {
    const a = own(req);
    publicKey ??= (await pushKeys(db, vault)).publicKey;
    return db.tx(dbContext(a), async (c) => ({
      publicKey,
      minPriority: (await c.query("SELECT push_min_priority FROM tenant_users WHERE id = $1", [a.userId])).rows[0].push_min_priority,
      devices: (await c.query("SELECT id, label, created_at, last_ok_at, last_error FROM push_subscriptions WHERE user_id = $1 ORDER BY created_at DESC", [a.userId])).rows,
    }));
  });

  app.post("/devices", limit, async (req) => {
    const a = own(req);
    const b = z.object({ endpoint: z.string().max(1000), p256dh: z.string().max(200), auth: z.string().max(60), label: z.string().trim().min(1).max(80) }).parse(req.body);
    if (!isPushEndpoint(b.endpoint) || !validPushKeys(b.p256dh, b.auth)) throw badRequest("This browser's alert address is not supported.", "bad_push_address");
    // The browser may have been used by someone else before, maybe of another company: it then belongs to this person only.
    // Whoever asks must also know the browser's secret, so nobody can switch off another person's device.
    await db.tx(SYSTEM_CONTEXT, (c) => c.query("DELETE FROM push_subscriptions WHERE endpoint = $1 AND auth_secret = $2 AND user_id <> $3", [b.endpoint, b.auth, a.userId]));
    return db.tx(dbContext(a), async (c) => {
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended('push:' || $1, 0))", [a.userId]);
      const known = (await c.query("SELECT 1 FROM push_subscriptions WHERE endpoint = $1", [b.endpoint])).rowCount;
      const n = (await c.query("SELECT count(*)::int AS n FROM push_subscriptions WHERE user_id = $1", [a.userId])).rows[0].n;
      if (!known && n >= MAX_DEVICES) throw conflict(`Alerts can be on for ${MAX_DEVICES} devices. Remove one first.`, "too_many_devices");
      const d = (await c.query(`
        INSERT INTO push_subscriptions (tenant_id, user_id, session_id, endpoint, p256dh, auth_secret, label) VALUES ($1, $2, $3, $4, $5, $6, $7)
        ON CONFLICT (endpoint) DO UPDATE SET session_id = EXCLUDED.session_id, p256dh = EXCLUDED.p256dh, auth_secret = EXCLUDED.auth_secret, label = EXCLUDED.label
          WHERE push_subscriptions.user_id = EXCLUDED.user_id
        RETURNING id`, [a.tenantId, a.userId, a.sessionId, b.endpoint, b.p256dh, b.auth, b.label])).rows[0];
      if (!d) throw conflict("This browser could not be added.", "device_in_use");
      if (!known) await audit(c, { ...meta(req, a), action: "user.phone_alerts_on", targetType: "user", targetId: a.userId, metadata: { device: b.label } });
      return { id: d.id };
    }).catch((e) => {
      // Row-level security hides (and refuses) an address that belongs to another company.
      if (["42501", "23505"].includes((e as { code?: string }).code ?? "")) throw conflict("This browser could not be added.", "device_in_use");
      throw e;
    });
  });

  app.delete("/devices/:id", async (req) => {
    const a = own(req);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    return db.tx(dbContext(a), async (c) => {
      const d = (await c.query("DELETE FROM push_subscriptions WHERE id = $1 AND user_id = $2 RETURNING label", [id, a.userId])).rows[0];
      if (!d) throw notFound("Device not found");
      await audit(c, { ...meta(req, a), action: "user.phone_alerts_off", targetType: "user", targetId: a.userId, metadata: { device: d.label } });
      return { ok: true };
    });
  });

  app.put("/preferences", async (req) => {
    const a = own(req);
    const { minPriority } = z.object({ minPriority: z.enum(["critical", "high", "medium", "low"]) }).parse(req.body);
    await db.tx(dbContext(a), (c) => c.query("UPDATE tenant_users SET push_min_priority = $2 WHERE id = $1", [a.userId, minPriority]));
    return { minPriority };
  });

  /** A real message through the same path as an alert, to all of the person's own devices. */
  app.post("/test", { config: { rateLimit: { max: 5, timeWindow: "1 minute" } } }, async (req) => {
    const a = own(req);
    return db.tx(dbContext(a), async (c) => {
      if (!(await c.query("SELECT 1 FROM push_subscriptions WHERE user_id = $1", [a.userId])).rowCount) throw badRequest("Turn on alerts on a device first.", "no_devices");
      await notifyInApp(c, a.tenantId, a.userId, "push.test", "Test alert from Lensmon AI", "Phone alerts work on this device.", `push-test:${randomUUID()}`);
      return { ok: true };
    });
  });
}
