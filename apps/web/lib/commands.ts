/** Turns a typed or spoken sentence into one of a few known actions. Nothing is guessed: what is not understood is said so. */
export type CommandCamera = { id: string; name: string; location: string | null; branch_name: string; status: string };
export type Command =
  | { kind: "camera"; camera: CommandCamera; check: boolean }
  | { kind: "choose"; cameras: CommandCamera[]; check: boolean }
  | { kind: "page"; href: string; label: string }
  | { kind: "task"; title: string; who: string | null }
  | { kind: "photos"; camera: CommandCamera | null }
  | { kind: "status" }
  | { kind: "unknown"; aboutCamera: boolean };

const PAGES: [href: string, label: string, phrases: string[]][] = [
  ["/app/live/check", "Camera round", ["camera round", "round", "all camera check", "check all camera", "check camera", "check all"]],
  ["/app/monitoring", "All-camera monitoring", ["monitoring", "all camera monitoring", "camera quality", "picture quality"]],
  ["/app/health", "Camera health", ["camera health", "health"]],
  ["/app/cameras/rules", "Standard rules", ["standard rule", "camera rule", "rule"]],
  ["/app/live", "Live monitoring", ["live", "live monitoring", "live camera", "live video", "all camera", "all live camera", "camera wall"]],
  ["/app/cameras", "Cameras", ["camera", "camera list"]],
  ["/app/alerts", "Violations and alerts", ["alert", "violation", "violation and alert"]],
  ["/app/ai", "AI detection", ["ai", "ai detection", "ai setup", "ai set up"]],
  ["/app/hygiene/teach", "Teach AI", ["teach ai"]],
  ["/app/hygiene", "Food safety", ["food safety", "kitchen hygiene", "hygiene", "checklist", "temperature"]],
  ["/app/summary", "Daily summary", ["daily summary", "summary", "morning summary"]],
  ["/app/tasks", "Fix-it tasks", ["task", "fix it task", "fix it"]],
  ["/app/compliance", "Hygiene compliance", ["compliance", "hygiene compliance", "score"]],
  ["/app/reports", "Analytics and reports", ["report", "analytic", "analytic and report"]],
  ["/app/branches", "Locations", ["location", "branch"]],
  ["/app/users", "Team and access", ["team", "user", "staff", "team and access"]],
  ["/app/subscription", "Subscription and billing", ["billing", "subscription", "bill", "plan"]],
  ["/app/settings", "Settings", ["setting"]],
  ["/app/support", "Help and support", ["help", "support"]],
];
const NUMBERS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen", "twenty"];
const VERBS = new Set(["please", "open", "opan", "show", "me", "go", "to", "the", "see", "watch", "view", "play", "start", "bring", "up", "display", "page", "my", "now", "can", "you", "i", "want", "hey", "lensmon", "kholo", "khol", "dikhao", "dikha", "dekho", "karo", "kar", "do", "wala", "ka", "ki", "ko", "on", "in", "at", "of", "a", "and", "for", "with"]);
const CAMERA = new Set(["camera", "cam", "channel", "cctv"]);
/** Changing or removing something is never done from here, and never mistaken for "open". */
const REFUSED = new Set(["delete", "remove", "switch", "turn", "stop", "disable", "off", "restart", "erase"]);
const CHECK = new Set(["check", "problem", "issue", "mark"]);

/** Lower case, digits apart from letters, number words as digits, and no plural "s". "Kitchens-02" = kitchen 2 */
export function wordsOf(text: string): string[] {
  const w = text.toLowerCase().normalize("NFKC").replace(/['’]/g, "").replace(/(\d)(\p{L})/gu, "$1 $2").replace(/(\p{L})(\d)/gu, "$1 $2").split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  return w.map((x, i) => {
    // Speech often hears "camera to" or "camera for" when a number is meant.
    if (i === w.length - 1 && CAMERA.has(w[i - 1] ?? "")) { if (x === "to" || x === "too") return "2"; if (x === "for") return "4"; }
    const n = NUMBERS.indexOf(x);
    return n >= 0 ? String(n) : /^\d+$/.test(x) ? String(Number(x)) : x.length > 3 && x.endsWith("s") && !x.endsWith("ss") ? x.slice(0, -1) : x;
  });
}
/** At most one letter wrong, only in longer words. */
function near(a: string, b: string): boolean {
  if (a === b) return true;
  if (/^\d/.test(a) || /^\d/.test(b) || Math.min(a.length, b.length) < 5 || Math.abs(a.length - b.length) > 1) return false;
  let i = 0; while (i < a.length && a[i] === b[i]) i++;
  let j = 0; while (j < Math.min(a.length, b.length) - i && a[a.length - 1 - j] === b[b.length - 1 - j]) j++;
  return Math.max(a.length, b.length) - i - j <= 1;
}
const has = (set: string[], w: string) => set.some((x) => near(x, w));

function findCameras(words: string[], cameras: CommandCamera[]): { exact: boolean; cameras: CommandCamera[] } {
  const ask = words.filter((w) => !CAMERA.has(w));
  if (!ask.length) return { exact: false, cameras: [] };
  const rows = cameras.map((c) => {
    const name = wordsOf(c.name).filter((w) => !CAMERA.has(w)), all = [...name, ...wordsOf(`${c.location ?? ""} ${c.branch_name}`)];
    if (name.length && name.join("") === ask.join("")) return { c, inName: ask.length, inAll: ask.length, extra: 0 };
    return { c, inName: ask.filter((w) => has(name, w)).length, inAll: ask.filter((w) => has(all, w)).length, extra: name.filter((w) => !has(ask, w)).length };
  });
  const full = rows.filter((r) => r.inAll === ask.length);
  if (full.length) {
    const same = full.filter((r) => r.inName === ask.length && r.extra === 0);
    const named = full.filter((r) => r.inName === ask.length);
    return { exact: true, cameras: (same.length ? same : named.length ? named : full).map((r) => r.c) };
  }
  // Partly understood: offered as a choice, never opened by itself.
  const best = Math.max(0, ...rows.map((r) => r.inName));
  return { exact: false, cameras: best ? rows.filter((r) => r.inName === best).slice(0, 5).map((r) => r.c) : [] };
}

const ALL_OK = /^(?:mark )?(?:(?:(?:it|this|that) (?:is |looks )?)?(?:all|everything)(?: is| looks)?(?: ok| okay| good| fine| clear)|ok|okay|sab theek(?: hai)?|theek hai)$/;
export type RoundCommand = { kind: "ok" } | { kind: "next" } | { kind: "previous" } | { kind: "problem"; reason: string };
/** What can be said while looking at one camera. null = not one of these. */
export function parseRound(text: string): RoundCommand | null {
  const t = text.toLowerCase().trim().replace(/[.!?,]+/g, " ").replace(/\s+/g, " ").trim();
  if (ALL_OK.test(t)) return { kind: "ok" };
  if (/^(?:go to |open |show )?(?:the )?next(?: camera| one)?(?: please)?$/.test(t)) return { kind: "next" };
  if (/^(?:go |go to |open |show )?(?:the )?(?:previous|last|back)(?: camera| one)?(?: please)?$/.test(t)) return { kind: "previous" };
  const p = /^\s*(?:there is an? |there's an? |mark (?:an? )?)?(?:problem|not ok(?:ay)?|issue)\b[\s:,.]*(.*)$/i.exec(text);
  return p ? { kind: "problem", reason: p[1]!.trim().replace(/[.!?]+$/, "") } : null;
}

export function parseCommand(text: string, cameras: CommandCamera[]): Command {
  const said = text.trim().replace(/[.!?]+$/, "").replace(/\s+/g, " ");
  const tell = /^(?:please )?(?:tell|ask) (.{1,60}?) (?:to|that) (.{2,})$/i.exec(said);
  const cap = (s: string) => (s.charAt(0).toUpperCase() + s.slice(1)).slice(0, 200);
  if (tell) return { kind: "task", title: cap(tell[2]!), who: tell[1]! };
  const task = /^(?:please )?(?:(?:new|create|add|make|give)(?: an?| new)* task|task)(?:\s*[:,]| to| for| that)? (.{2,})$/i.exec(said);
  if (task) return { kind: "task", title: cap(task[1]!), who: null };

  const all = wordsOf(said), rest = all.filter((w) => !VERBS.has(w) || CAMERA.has(w));
  const aboutCamera = all.some((w) => CAMERA.has(w)), check = all.some((w) => CHECK.has(w));
  if (all.some((w) => REFUSED.has(w))) return { kind: "unknown", aboutCamera: false };
  if (all.some((w) => ["take", "click", "capture"].includes(w)) && all.some((w) => ["photo", "picture", "pic", "snapshot"].includes(w))) {
    const about = rest.filter((w) => !["take", "click", "capture", "photo", "picture", "pic", "snapshot", "from", "all", "every", "each", "camera"].includes(w));
    if (!about.length) return { kind: "photos", camera: null };
    const f = findCameras(about, cameras);
    return f.exact && f.cameras.length === 1 ? { kind: "photos", camera: f.cameras[0]! } : { kind: "unknown", aboutCamera: true };
  }
  // "All OK" is about one camera, so it opens the round, where each camera is marked.
  if (ALL_OK.test(said.toLowerCase())) return { kind: "page", href: "/app/live/check", label: "Camera round" };
  if (/\b(how many|status|offline|any problems?|everything ok|all ok)\b/i.test(said)) return { kind: "status" };

  const phrase = rest.join(" ");
  const exactPage = PAGES.find(([, , p]) => p.includes(phrase));
  // A camera really called "Reports" still wins over the page when the word camera was said.
  const words = rest.filter((w) => !CHECK.has(w)), f = findCameras(words, cameras);
  if (exactPage && !(aboutCamera && f.exact)) return { kind: "page", href: exactPage[0], label: exactPage[1] };
  if (f.exact) return f.cameras.length === 1 ? { kind: "camera", camera: f.cameras[0]!, check } : { kind: "choose", cameras: f.cameras.slice(0, 8), check };
  if (f.cameras.length) return { kind: "choose", cameras: f.cameras, check };
  return { kind: "unknown", aboutCamera };
}
