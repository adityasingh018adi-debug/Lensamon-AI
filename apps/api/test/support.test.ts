/** Phase 6 support tickets: client and staff flows, internal notes, isolation, emails. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SYSTEM_CONTEXT } from "../src/db.js";
import { ConsoleMailer } from "../src/lib/mailer.js";
import { sendDueEmails } from "../src/workers/notifications.js";
import { Agent, createSuperAdmin, createTenant, makeApp, type TestCtx } from "./helpers.js";

let ctx: TestCtx;
let A: Awaited<ReturnType<typeof createTenant>>, B: Awaited<ReturnType<typeof createTenant>>;
let adminA: Agent, viewerA: Agent, adminB: Agent, owner: Agent;
let ownerEmail: string, ownerId: string, ticketId: string;

const mails = async (where: string, params: unknown[]) =>
  (await ctx.db.tx(SYSTEM_CONTEXT, (c) => c.query(`SELECT recipient, user_id, subject, body, status FROM notifications WHERE template = 'support' AND ${where} ORDER BY created_at`, params))).rows;

beforeAll(async () => {
  ctx = await makeApp();
  A = await createTenant(ctx.db, "SupA");
  B = await createTenant(ctx.db, "SupB");
  ownerEmail = await createSuperAdmin(ctx.db);
  ownerId = (await ctx.db.tx(SYSTEM_CONTEXT, (c) => c.query("SELECT id FROM tenant_users WHERE email = $1", [ownerEmail]))).rows[0].id;
  adminA = await new Agent(ctx.app).login(A.adminEmail);
  viewerA = await new Agent(ctx.app).login(A.viewerEmail);
  adminB = await new Agent(ctx.app).login(B.adminEmail);
  owner = await new Agent(ctx.app).login(ownerEmail);
});

afterAll(async () => { await ctx.app.close(); await ctx.db.close(); });

describe("client tickets", () => {
  it("a Client Admin opens a ticket; Super Admins are emailed", async () => {
    const r = await adminA.post("/api/tenant/support/tickets", { subject: "Camera 3 keeps dropping", category: "camera", priority: "high", body: "Since Monday the dock camera goes offline every hour." });
    expect(r.statusCode).toBe(201);
    const t = r.json().ticket;
    ticketId = t.id;
    expect(t.ticket_no).toBeGreaterThan(1000);
    expect(t.status).toBe("open");
    const m = await mails("recipient = $1 AND tenant_id = $2", [ownerEmail, A.id]);
    expect(m).toHaveLength(1);
    expect(m[0].user_id).toBeNull();
    expect(m[0].subject).toContain(`#${t.ticket_no}`);
    expect(m[0].body).toContain("dock camera goes offline");
    expect(m[0].body).toContain(`/admin/support/${t.id}`);
  });

  it("the worker delivers platform emails that have no tenant user", async () => {
    const mailer = new ConsoleMailer();
    await sendDueEmails(ctx.db, mailer, { info: () => {}, warn: () => {} }, 500);
    expect(mailer.outbox.some((x) => x.to === ownerEmail && x.subject.includes("Camera 3 keeps dropping"))).toBe(true);
  });

  it("validates input", async () => {
    const r = await adminA.post("/api/tenant/support/tickets", { subject: "x", body: "" });
    expect(r.statusCode).toBe(400);
    expect((await adminA.post("/api/tenant/support/tickets", { subject: "Hello there", body: "hi", category: "sales" })).statusCode).toBe(400);
  });

  it("Viewers need the support permission", async () => {
    expect((await viewerA.get("/api/tenant/support/tickets")).statusCode).toBe(403);
    expect((await viewerA.post("/api/tenant/support/tickets", { subject: "Help me", body: "x" })).statusCode).toBe(403);
    await ctx.db.tx(SYSTEM_CONTEXT, (c) => c.query(`UPDATE tenant_users SET extra_permissions = '["support.manage"]' WHERE id = $1`, [A.viewerId]));
    const v = await new Agent(ctx.app).login(A.viewerEmail);
    const list = (await v.get("/api/tenant/support/tickets")).json();
    expect(list.tickets.map((t: { id: string }) => t.id)).toContain(ticketId);
    await ctx.db.tx(SYSTEM_CONTEXT, (c) => c.query(`UPDATE tenant_users SET extra_permissions = '[]' WHERE id = $1`, [A.viewerId]));
  });

  it("another tenant cannot see, reply to or close the ticket", async () => {
    expect((await adminB.get(`/api/tenant/support/tickets/${ticketId}`)).statusCode).toBe(404);
    expect((await adminB.post(`/api/tenant/support/tickets/${ticketId}/messages`, { body: "hi" })).statusCode).toBe(404);
    expect((await adminB.post(`/api/tenant/support/tickets/${ticketId}/close`)).statusCode).toBe(404);
    expect((await adminB.get("/api/tenant/support/tickets?status=all")).json().tickets).toHaveLength(0);
  });

  it("Super Admins cannot use client routes, clients cannot use staff routes", async () => {
    expect((await owner.get("/api/tenant/support/tickets")).statusCode).toBe(403);
    expect((await adminA.get("/api/platform/support/tickets")).statusCode).toBe(403);
    expect((await adminA.patch(`/api/platform/support/tickets/${ticketId}`, { assignedTo: null })).statusCode).toBe(403);
  });
});

describe("staff handling", () => {
  it("lists the queue with the client's name", async () => {
    const r = (await owner.get("/api/platform/support/tickets")).json();
    const t = r.tickets.find((x: { id: string }) => x.id === ticketId);
    expect(t.tenant_name).toBe("SupA Co");
    expect(r.counts.awaiting_staff).toBeGreaterThanOrEqual(1);
    const found = (await owner.get(`/api/platform/support/tickets?q=%23${t.ticket_no}`)).json().tickets;
    expect(found.map((x: { id: string }) => x.id)).toEqual([ticketId]);
  });

  it("internal notes are hidden from the client, even from the database in client context", async () => {
    const n = await owner.post(`/api/platform/support/tickets/${ticketId}/messages`, { body: "Customer on old firmware, check RTSP timeout", internal: true });
    expect(n.statusCode).toBe(201);
    const client = (await adminA.get(`/api/tenant/support/tickets/${ticketId}`)).json();
    expect(client.messages).toHaveLength(1);
    expect(JSON.stringify(client)).not.toContain("old firmware");
    expect(client.ticket.status).toBe("open");                    // a note does not change status
    const staff = (await owner.get(`/api/platform/support/tickets/${ticketId}`)).json();
    expect(staff.messages).toHaveLength(2);
    expect(staff.messages[1]).toMatchObject({ is_internal: true, author_kind: "staff" });
    const rows = (await ctx.db.tx({ tenantId: A.id, userId: A.adminId, isPlatformAdmin: false }, (c) =>
      c.query("SELECT body FROM support_ticket_messages WHERE ticket_id = $1", [ticketId]))).rows;
    expect(rows).toHaveLength(1);
  });

  it("a staff reply waits on the client and emails the ticket's author", async () => {
    const r = await owner.post(`/api/platform/support/tickets/${ticketId}/messages`, { body: "Please update the camera firmware to 5.7 and tell us if it helps." });
    expect(r.statusCode).toBe(201);
    const t = (await owner.get(`/api/platform/support/tickets/${ticketId}`)).json().ticket;
    expect(t.status).toBe("pending");
    expect(t.first_response_at).not.toBeNull();
    expect(t.last_message_by).toBe("staff");
    const m = await mails("recipient = $1", [A.adminEmail]);
    expect(m.at(-1).body).toContain("firmware to 5.7");
    expect(m.at(-1).user_id).toBe(A.adminId);
    const client = (await adminA.get(`/api/tenant/support/tickets/${ticketId}`)).json();
    expect(client.messages.at(-1)).toMatchObject({ author_kind: "staff", author_name: "Lensmon AI support" });
  });

  it("a client reply reopens the ticket and emails the assignee only", async () => {
    const other = await createSuperAdmin(ctx.db);
    expect((await owner.patch(`/api/platform/support/tickets/${ticketId}`, { assignedTo: ownerId, priority: "urgent" })).statusCode).toBe(200);
    const r = await adminA.post(`/api/tenant/support/tickets/${ticketId}/messages`, { body: "Updated, still dropping." });
    expect(r.statusCode).toBe(201);
    const t = (await adminA.get(`/api/tenant/support/tickets/${ticketId}`)).json().ticket;
    expect(t).toMatchObject({ status: "open", priority: "urgent" });
    const msgs = await mails("body LIKE '%still dropping%'", []);
    expect(msgs.map((x) => x.recipient)).toEqual([ownerEmail]);
    expect(msgs.map((x) => x.recipient)).not.toContain(other);
  });

  it("assignment is limited to active Super Admins", async () => {
    const r = await owner.patch(`/api/platform/support/tickets/${ticketId}`, { assignedTo: A.adminId });
    expect(r.statusCode).toBe(400);
  });

  it("the database refuses client-context changes to staff-only fields", async () => {
    const tctx = { tenantId: A.id, userId: A.adminId, isPlatformAdmin: false };
    await expect(ctx.db.tx(tctx, (c) => c.query("UPDATE support_tickets SET assigned_to = NULL WHERE id = $1", [ticketId]))).rejects.toThrow(/managed by Lensmon AI staff/);
    await expect(ctx.db.tx(tctx, (c) => c.query("UPDATE support_tickets SET priority = 'low' WHERE id = $1", [ticketId]))).rejects.toThrow(/managed by Lensmon AI staff/);
    await expect(ctx.db.tx(tctx, (c) => c.query(
      "INSERT INTO support_ticket_messages (tenant_id, ticket_id, body, is_internal) VALUES ($1, $2, 'fake note', true)", [A.id, ticketId]))).rejects.toThrow(/row-level security/);
    await expect(ctx.db.tx(tctx, (c) => c.query(
      "INSERT INTO support_ticket_messages (tenant_id, ticket_id, body, author_kind) VALUES ($1, $2, 'pretend staff', 'staff')", [A.id, ticketId]))).rejects.toThrow(/row-level security/);
    await expect(ctx.db.tx(tctx, (c) => c.query("DELETE FROM support_ticket_messages WHERE ticket_id = $1", [ticketId]))).resolves.toMatchObject({ rowCount: 0 });
  });

  it("resolving emails the client; closing stops replies", async () => {
    const r = await owner.patch(`/api/platform/support/tickets/${ticketId}`, { status: "resolved" });
    expect(r.json().ticket.status).toBe("resolved");
    expect((await mails("recipient = $1 AND subject LIKE 'Resolved:%'", [A.adminEmail])).length).toBe(1);
    expect((await adminA.post(`/api/tenant/support/tickets/${ticketId}/close`)).statusCode).toBe(200);
    const reply = await adminA.post(`/api/tenant/support/tickets/${ticketId}/messages`, { body: "one more thing" });
    expect(reply.statusCode).toBe(409);
    expect((await owner.post(`/api/platform/support/tickets/${ticketId}/messages`, { body: "late reply" })).statusCode).toBe(409);
    const audit = (await ctx.db.tx(SYSTEM_CONTEXT, (c) => c.query(
      "SELECT action FROM audit_logs WHERE target_id = $1 ORDER BY created_at", [ticketId]))).rows.map((x) => x.action);
    expect(audit).toEqual(expect.arrayContaining(["support.ticket_opened", "support.internal_note", "support.staff_reply", "support.ticket_updated", "support.ticket_closed"]));
  });
});
