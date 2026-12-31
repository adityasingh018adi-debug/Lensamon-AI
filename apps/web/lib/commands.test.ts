import assert from "node:assert/strict";
import { test } from "node:test";
import { parseCommand, parseRound, type CommandCamera } from "./commands.ts";

const cam = (name: string, location: string | null = null, branch_name = "Bhiwandi") => ({ id: name, name, location, branch_name, status: "online" }) as CommandCamera;
const cams = [cam("Hot Kitchen 1"), cam("Hot Kitchen 2"), cam("Cold Kitchen"), cam("Channel 1", "Gate"), cam("Channel 05"), cam("Channel 15"), cam("Dish wash")];
const say = (t: string) => { const c = parseCommand(t, cams); return c.kind === "camera" ? `${c.check ? "check" : "open"} ${c.camera.name}` : c.kind === "choose" ? `choose ${c.cameras.map((x) => x.name).join(", ")}` : c.kind === "page" ? c.href
  : c.kind === "task" ? `task ${c.who ?? "-"}: ${c.title}` : c.kind === "photos" ? `photos ${c.camera?.name ?? "all"}` : c.kind === "unknown" ? `unknown${c.aboutCamera ? " camera" : ""}` : c.kind; };

test("commands", () => {
  for (const [said, want] of [
    ["Open hot kitchen camera 2", "open Hot Kitchen 2"], ["open Hot Kitchen Camera two.", "open Hot Kitchen 2"], ["hot kitchen camera to", "open Hot Kitchen 2"],
    ["open hot kitchen camera", "choose Hot Kitchen 1, Hot Kitchen 2"], ["cold kitchen kholo", "open Cold Kitchen"], ["show me the cold kichen", "open Cold Kitchen"],
    ["camera 5", "open Channel 05"], ["open channel fifteen", "open Channel 15"], ["open gate camera", "open Channel 1"], ["dishwash", "open Dish wash"],
    ["check dish wash", "check Dish wash"], ["problem on cold kitchen", "check Cold Kitchen"], ["open bakery camera", "unknown camera"], ["open hot kitchen 9", "choose Hot Kitchen 1, Hot Kitchen 2"],
    ["Check all cameras", "/app/live/check"], ["show all cameras", "/app/live"], ["open cameras", "/app/cameras"], ["open alerts", "/app/alerts"], ["show me the reports", "/app/reports"], ["open food safety", "/app/hygiene"], ["open standard rules", "/app/cameras/rules"],
    ["tell Ravi to clean the hot kitchen floor", "task Ravi: Clean the hot kitchen floor"], ["new task check the freezer door", "task -: Check the freezer door"], ["show tasks", "/app/tasks"],
    ["take photos of all cameras", "photos all"], ["take a photo of cold kitchen", "photos Cold Kitchen"], ["take a photo of the moon", "unknown camera"],
    ["how many cameras are offline", "status"], ["is everything OK?", "status"], ["All okay", "/app/live/check"], ["delete all cameras", "unknown"], ["switch off camera 5", "unknown"], ["blah", "unknown"], ["", "unknown"],
  ] as const) assert.equal(say(said), want, said);
});

test("while looking at one camera", () => {
  const say = (t: string) => { const c = parseRound(t); return c ? (c.kind === "problem" ? `problem:${c.reason}` : c.kind) : null; };
  for (const [said, want] of [["All OK", "ok"], ["all okay.", "ok"], ["Everything is fine", "ok"], ["okay", "ok"], ["next", "next"], ["Next camera", "next"], ["go back", "previous"],
    ["Problem floor is dirty.", "problem:floor is dirty"], ["not OK, no cap", "problem:no cap"], ["problem", "problem:"], ["not all ok", null], ["is all ok", null], ["open cold kitchen", null], ["", null]] as const) assert.equal(say(said), want, said);
});
