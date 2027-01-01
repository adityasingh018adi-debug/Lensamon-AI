/**
 * Clothing checks a company teaches itself (Kitchen hygiene -> Teach AI). The AI service learns one small classifier per
 * item from the marked photos and tests it on photos it has not seen; only an item that passed may raise alerts.
 */
import type pg from "pg";

/** What AI judges. Cap and hairnet are one question: is the head covered? */
export const CLOTHING = ["head", "uniform", "shoes", "mask", "gloves"] as const;
export type Clothing = (typeof CLOTHING)[number];
export const CLOTHING_NAME: Record<Clothing, string> = { head: "Cap or hairnet", uniform: "Uniform", shoes: "Kitchen shoes", mask: "Mask", gloves: "Gloves" };
export const isClothing = (x: string): x is Clothing => (CLOTHING as readonly string[]).includes(x);

/** SQL for one item's mark on a training photo: yes (worn), no (missing) or not_visible. */
export const markSql = (i: Clothing) => (i !== "head" ? i
  : "CASE WHEN cap = 'yes' OR hairnet = 'yes' THEN 'yes' WHEN cap = 'no' AND hairnet = 'no' THEN 'no' WHEN cap IS NOT NULL THEN 'not_visible' END");

/** Items whose newest test passed, in the caller's tenant (RLS). */
export async function passedClothing(c: pg.PoolClient): Promise<Set<string>> {
  return new Set((await c.query("SELECT item FROM clothing_models WHERE passed")).rows.map((r) => r.item as string));
}
/** Uses only items this company taught and tested itself: needs no separate module release or plan add-on. */
export const ownClothingRule = (type: string, params: { ppeItems?: string[] }, passed: { has(i: string): boolean }) =>
  type === "ppe" && !!params.ppeItems?.length && params.ppeItems.every((i) => passed.has(i));

export type Trained = { error: string } | { with: number; without: number; caughtPct: number; falseAlarmPct: number; passed: boolean; weights: unknown };
export type ClothingAi = {
  features(jpeg: Buffer): Promise<{ model: string; features: Buffer }>;
  train(d: { features: Buffer; groups: string[]; items: Partial<Record<Clothing, (string | null)[]>> }): Promise<Partial<Record<Clothing, Trained>>>;
};
/** Calls the AI service (private network). Null when it is not configured. */
export function createClothingAi(url: string | undefined, token: string | undefined): ClothingAi | null {
  if (!url || !token) return null;
  const post = async (path: string, type: string, body: Uint8Array | string, ms: number) => {
    const r = await fetch(`${url.replace(/\/$/, "")}${path}`, { method: "POST", body: body as never, headers: { authorization: `Bearer ${token}`, "content-type": type }, signal: AbortSignal.timeout(ms) });
    if (!r.ok) throw new Error(`AI service answered ${r.status}`);
    return r.json();
  };
  return {
    async features(jpeg) {
      const r = (await post("/v1/features", "image/jpeg", new Uint8Array(jpeg), 20_000)) as { model: string; features: string };
      return { model: r.model, features: Buffer.from(r.features, "base64") };
    },
    async train(d) {
      return ((await post("/v1/clothing/train", "application/json", JSON.stringify({ ...d, features: d.features.toString("base64") }), 240_000)) as { items: Partial<Record<Clothing, Trained>> }).items;
    },
  };
}
