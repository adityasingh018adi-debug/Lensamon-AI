/** Morning summary (/api/tenant/summary): the page, and the signed-in person's own time for it. */
import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { tenantAiPlan } from "../ai/plan.js";
import { dbContext, requireTenantPermission } from "../auth/context.js";
import { audit } from "../lib/audit.js";
import { badRequest } from "../lib/errors.js";
import { buildSummary, SEES_ALL, sendSummary, SUMMARY_AT, type Reader } from "../summary/service.js";
import { viewerOf } from "../tasks/service.js";
import { istDay } from "../workers/rollup.js";

export default async function summaryRoutes(app: FastifyInstance) {
  const { db, mailer, config } = app.deps;
  const who = (req: FastifyRequest) => requireTenantPermission(req, "reports.view");

  app.get("/", async (req) => {
    const a = who(req), today = istDay(new Date());
    const { day } = z.object({ day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((d) => !Number.isNaN(Date.parse(d)) && new Date(d).toISOString().slice(0, 10) === d, "Not a date")
      .refine((d) => d <= today && d >= "2020-01-01", "Choose a day up to today").default(istDay(new Date(), -1)) }).parse(req.query);
    return db.tx(dbContext(a), async (c) => ({ ...(await buildSummary(c, day, viewerOf(a))), today }));
  });

  app.get("/preferences", async (req) => {
    const a = who(req);
    return db.tx(dbContext(a), async (c) => {
      const u = (await c.query(`SELECT ${SUMMARY_AT} AS at, u.summary_email AS email FROM tenant_users u WHERE u.id = $1`, [a.userId])).rows[0];
      return { ...u, emailInPlan: (await tenantAiPlan(c)).email, emailDelivery: mailer.delivers };
    });
  });

  app.put("/preferences", async (req) => {
    const a = who(req);
    const b = z.object({ at: z.union([z.literal("off"), z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Choose a time")]), email: z.boolean() }).parse(req.body);
    return db.tx(dbContext(a), async (c) => {
      await c.query("UPDATE tenant_users SET summary_at = $2, summary_email = $3 WHERE id = $1", [a.userId, b.at, b.email]);
      await audit(c, { tenantId: a.tenantId, actorUserId: a.userId, actorRole: a.role, ip: req.ip, userAgent: req.headers["user-agent"] ?? null, action: "user.summary_preferences_updated", targetType: "user", targetId: a.userId, metadata: b });
      return b;
    });
  });

  /** Yesterday's summary to yourself, now. */
  app.post("/send", { config: { rateLimit: { max: 5, timeWindow: "1 minute" } } }, async (req) => {
    const a = who(req);
    return db.tx(dbContext(a), async (c) => {
      const u = (await c.query(`SELECT u.id, u.email, u.summary_email, ${SEES_ALL} AS sees_all FROM tenant_users u WHERE u.id = $1`, [a.userId])).rows[0] as Reader;
      if (!(await sendSummary(c, a.tenantId, u, istDay(new Date(), -1), `summary-now:${randomUUID()}`, config.APP_ORIGIN))) throw badRequest("There is nothing to summarise yet. Add a camera or a checklist first.", "summary_empty");
      return { ok: true };
    });
  });
}
