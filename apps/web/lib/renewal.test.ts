import assert from "node:assert/strict";
import { test } from "node:test";
import { renewedUntil } from "./renewal.ts";

test("renewal end date", () => {
  const now = new Date("2027-01-01T10:00:00Z"), end = (e: string | null, c: "monthly" | "quarterly" | "yearly", n = now) => renewedUntil(e, c, n).toISOString().slice(0, 10);
  assert.equal(end("2026-12-20T00:00:00Z", "monthly"), "2027-02-01", "ended: starts again today");
  assert.equal(end("2027-01-05T00:00:00Z", "yearly"), "2028-01-05", "days left are kept");
  assert.equal(end(null, "quarterly"), "2027-04-01");
  assert.equal(end(null, "monthly", new Date("2027-01-31T10:00:00Z")), "2027-02-28");
});
