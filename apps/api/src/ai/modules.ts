/**
 * Add-on AI modules (PPE, hand hygiene). See docs/05-ppe-and-hygiene-plan.md.
 *
 * A module is 'planned' until a Super Admin releases it with a registered, licensed model and the
 * evaluation report that justified it. While planned, its rules cannot be created and the AI service
 * is never sent any. Nothing here detects anything: the suitability check only reads the video
 * details that the camera health checks already measured.
 */
import type pg from "pg";

export const MODULE_TYPES = ["ppe", "hand_hygiene"] as const;
export type ModuleType = (typeof MODULE_TYPES)[number];
export const isModuleType = (t: string): t is ModuleType => (MODULE_TYPES as readonly string[]).includes(t);

export const PLACEMENT_ROLES = ["entry", "sink", "work_table", "overview"] as const;
export type PlacementRole = (typeof PLACEMENT_ROLES)[number];

export const PPE_ITEMS = ["mask", "hairnet", "gloves", "uniform", "head", "shoes"] as const;

/** The model tasks a module may be released with. */
export const MODULE_MODEL_TASKS: Record<ModuleType, string[]> = {
  ppe: ["classification"],
  hand_hygiene: ["action_recognition"],
};

export type ModuleStatus = { code: ModuleType; name: string; status: "planned" | "released"; releasedAt: string | null };

export async function moduleStatuses(c: pg.PoolClient): Promise<Record<ModuleType, ModuleStatus>> {
  const rows = (await c.query("SELECT code, name, status, released_at FROM ai_modules")).rows;
  const out = {} as Record<ModuleType, ModuleStatus>;
  for (const code of MODULE_TYPES) {
    const r = rows.find((x) => x.code === code);
    out[code] = { code, name: r?.name ?? code, status: r?.status === "released" ? "released" : "planned", releasedAt: r?.released_at ?? null };
  }
  return out;
}

// ------------------------------------------------------------------ camera suitability

export type VideoFacts = {
  status: string;                // camera status from health checks
  width: number | null;          // the stream AI would analyse (sub-stream when there is one)
  height: number | null;
  fps: number | null;
  codec: string | null;
  usesSubStream: boolean;
  role: PlacementRole | null;    // from the site survey
};

export type Check = { id: string; ok: boolean | null; label: string; detail: string };
export type Suitability = { module: ModuleType; verdict: "suitable" | "check" | "unsuitable" | "unknown"; checks: Check[] };

/** What each module needs, from docs/05-ppe-and-hygiene-plan.md section 2. */
const NEEDS: Record<ModuleType, { roles: PlacementRole[]; minHeight: number; minFps: number; where: string }> = {
  ppe: { roles: ["entry", "work_table"], minHeight: 576, minFps: 8, where: "an entry to the clean or production area, or a work table" },
  hand_hygiene: { roles: ["sink"], minHeight: 576, minFps: 10, where: "directly above or in front of a sink" },
};

/**
 * Whether a camera's measured video can support a module. "unknown" means the camera has not reported
 * its video details yet (never checked or offline), not that it passed. This cannot see whether hands or
 * heads are large enough in the picture: the result always reminds the user to confirm that by eye.
 */
export function suitability(module: ModuleType, v: VideoFacts): Suitability {
  const need = NEEDS[module];
  const checks: Check[] = [];
  const measured = v.height != null && v.width != null;

  checks.push({
    id: "placement", ok: v.role == null ? null : need.roles.includes(v.role),
    label: "Where the camera points",
    detail: v.role == null ? `Mark this camera in the site survey. It should look at ${need.where}.`
      : need.roles.includes(v.role) ? "Placement matches this module." : `This module needs a camera at ${need.where}.`,
  });
  // Being offline is temporary and says nothing about the video, so it never makes a camera "unsuitable".
  const online = v.status === "online" ? true : ["offline", "auth_failed", "error"].includes(v.status) ? false : null;
  checks.push({
    id: "online", ok: online,
    label: "Camera is online",
    detail: online ? "Online." : v.status === "unstable" ? "The connection is unstable. Fix it before relying on AI."
      : online === false ? "The camera is not online right now." : "Not checked yet.",
  });
  checks.push({
    id: "resolution", ok: measured ? v.height! >= need.minHeight : null,
    label: `Resolution at least ${need.minHeight}p`,
    detail: measured ? `${v.width}×${v.height}${v.usesSubStream ? " (sub-stream)" : ""}.${v.height! < need.minHeight ? " Raise the sub-stream to 704×576 or 1280×720." : ""}`
      : "Not measured yet. It is measured once the camera has been online.",
  });
  checks.push({
    id: "fps", ok: v.fps != null ? v.fps >= need.minFps : null,
    label: `At least ${need.minFps} frames per second`,
    detail: v.fps != null ? `${v.fps} fps.${v.fps < need.minFps ? " Raise the frame rate in the camera's encoder settings." : ""}` : "Not measured yet.",
  });
  const codec = v.codec?.toLowerCase() ?? null;
  checks.push({
    id: "codec", ok: codec == null ? null : codec.includes("264") ? true : null,
    label: "H.264 video",
    detail: codec == null ? "Not measured yet." : codec.includes("264") ? "H.264." : `${v.codec}. H.264 is recommended for the sub-stream.`,
  });
  checks.push({
    id: "framing", ok: null, label: module === "hand_hygiene" ? "Hands and tap clearly visible" : "Heads and hands large enough",
    detail: module === "hand_hygiene" ? "Check by eye: both hands and the tap should fill a good part of the picture (hands at least about 40 px)."
      : "Check by eye: a person's head should be at least about 60 px tall at the point where they are checked.",
  });

  const hard = checks.filter((c) => c.id !== "framing");
  const lasting = hard.filter((c) => c.id !== "online");   // placement and video settings
  const verdict = lasting.some((c) => c.ok === false) ? "unsuitable"
    : !measured || v.role == null ? "unknown"
    : hard.every((c) => c.ok === true) ? "suitable" : "check";
  return { module, verdict, checks };
}

/** Parses "1280x720" / "1280×720" from cameras.resolution. */
export function parseResolution(s: string | null | undefined): { width: number; height: number } | null {
  const m = /^(\d{2,5})\s*[x×]\s*(\d{2,5})$/i.exec(s?.trim() ?? "");
  return m ? { width: Number(m[1]), height: Number(m[2]) } : null;
}
