import type { z } from "zod";

/**
 * Parses a partial update. `.partial()` alone is not enough: a field with a default is filled in when the caller
 * left it out, so changing one setting would quietly reset the others. Only fields that were sent are returned.
 */
export function parsePatch<S extends z.ZodObject>(schema: S, body: unknown): Partial<z.infer<S>> {
  const parsed = schema.partial().parse(body ?? {}) as Record<string, unknown>;
  const sent = (body ?? {}) as Record<string, unknown>;
  return Object.fromEntries(Object.entries(parsed).filter(([k]) => Object.hasOwn(sent, k))) as Partial<z.infer<S>>;
}
