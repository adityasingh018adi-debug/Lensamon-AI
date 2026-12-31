/**
 * Ready-made AI checks for kitchens and hotels. Each one uses only what the AI can really do: find people and
 * vehicles, count people in an area, and compare an area with an approved photo.
 */
export type Ask = "people" | "minutes" | "hours" | "peopleNeeded";
export type AiPreset = {
  key: string; group: "kitchen" | "hotel"; label: string; zone: string; rule: string; help: string;
  type: "intrusion" | "area_check" | "people_count" | "vehicle"; priority: "high" | "medium" | "low";
  ask: Ask[]; people?: number; minutes?: number; hours?: { start: string; end: string } | null; params?: Record<string, unknown>;
};

const items = { mode: "items", minChangedPct: 10 }, clean = { mode: "clean", minChangedPct: 10 };

export const AI_PRESETS: AiPreset[] = [
  { key: "danger", group: "kitchen", label: "Danger zone", zone: "Danger zone", rule: "Person in danger zone", type: "intrusion", priority: "high", ask: [],
    help: "Alert when a person steps into it. Draw it on the floor: AI looks at where the feet are." },
  { key: "items", group: "kitchen", label: "Keep machine clear", zone: "Machine", rule: "Item left on machine", type: "area_check", priority: "high", ask: [], params: items,
    help: "Alert when something is left there. Draw it around the machine top only." },
  { key: "clean", group: "kitchen", label: "Cleanliness check", zone: "Table", rule: "Area needs cleaning", type: "area_check", priority: "medium", ask: ["hours"], params: clean,
    help: "Alert when it does not look like its clean photo. Draw it around the table or floor. A table in use always looks different: choose the hours it should be clean." },
  { key: "station", group: "kitchen", label: "Station without staff", zone: "Cooking station", rule: "No staff at station", type: "people_count", priority: "high", ask: ["peopleNeeded", "minutes", "hours"],
    people: 1, minutes: 5, params: { countMode: "below" }, help: "Alert when nobody is seen at a station, for example a stove in use. Draw it around the place where staff stand." },
  { key: "cold", group: "kitchen", label: "Too long in cold room", zone: "Cold room", rule: "Someone too long in cold room", type: "people_count", priority: "high", ask: ["minutes"],
    people: 0, minutes: 10, params: { countMode: "above" }, help: "Alert when someone is seen inside for too long. For a camera inside the cold room. It is an extra check, not a safety alarm." },
  { key: "night", group: "kitchen", label: "Entry after closing", zone: "Kitchen", rule: "Person after closing", type: "intrusion", priority: "high", ask: ["hours"],
    hours: { start: "23:30", end: "08:30" }, help: "Alert when a person is in the kitchen, store or office during the closed hours you choose." },
  { key: "crowd", group: "kitchen", label: "Too many people", zone: "Work area", rule: "Too many people", type: "people_count", priority: "medium", ask: ["people", "minutes"],
    people: 5, minutes: 2, params: { countMode: "above" }, help: "Alert when more people than you allow are in a small work area." },
  { key: "exit", group: "kitchen", label: "Keep exit clear", zone: "Exit", rule: "Exit blocked", type: "area_check", priority: "high", ask: [], params: items,
    help: "Alert when boxes or trolleys are left in front of an exit or in a passage. Draw it on the floor in front of the door." },

  { key: "reception", group: "hotel", label: "Reception without staff", zone: "Reception desk", rule: "No staff at reception", type: "people_count", priority: "high", ask: ["peopleNeeded", "minutes", "hours"],
    people: 1, minutes: 5, params: { countMode: "below" }, help: "Alert when nobody is seen behind the desk. Draw it only on the staff side, so guests are not counted." },
  { key: "queue", group: "hotel", label: "Queue at reception", zone: "Reception queue", rule: "Long queue", type: "people_count", priority: "medium", ask: ["people", "minutes"],
    people: 5, minutes: 3, params: { countMode: "above" }, help: "Alert when more people than you choose wait at the desk, buffet or lift. AI often counts too few in a crowd, so choose a lower number." },
  { key: "pool", group: "hotel", label: "Pool closed hours", zone: "Pool", rule: "Person at pool when closed", type: "intrusion", priority: "high", ask: ["hours"],
    hours: { start: "21:00", end: "06:00" }, help: "Alert when a person is at the pool or gym floor during closed hours. It is not a drowning alarm and does not replace a lifeguard." },
  { key: "staffonly", group: "hotel", label: "Staff-only area", zone: "Staff only", rule: "Person in staff-only area", type: "intrusion", priority: "medium", ask: ["hours"],
    help: "Alert when any person enters a store, roof or service area. AI cannot tell staff from guests, so choose hours when nobody should be there." },
  { key: "fireexit", group: "hotel", label: "Fire exit clear", zone: "Fire exit", rule: "Fire exit blocked", type: "area_check", priority: "high", ask: [], params: items,
    help: "Alert when luggage, trolleys or furniture are left in front of a fire exit. Draw it on the floor in front of the door." },
  { key: "buffet", group: "hotel", label: "Table or lobby reset", zone: "Dining table", rule: "Area not reset", type: "area_check", priority: "medium", ask: ["hours"], params: clean,
    help: "Alert when tables, a banquet hall or the lobby do not look like their ready photo. Choose the hours they should be ready." },
  { key: "entrance", group: "hotel", label: "Vehicle blocks entrance", zone: "Entrance", rule: "Vehicle at entrance too long", type: "vehicle", priority: "medium", ask: ["minutes"],
    minutes: 10, help: "Alert when a car, bike, bus or truck stands at the porch, gate or loading bay too long." },
];
