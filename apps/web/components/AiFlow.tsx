"use client";
/** "How your AI works": every step from camera to phone with its real state now. Each step opens the page where it is set up. */
import Link from "next/link";
import { useEffect } from "react";
import { useApi } from "@/lib/useApi";
import { Card, CardHeader, cx } from "@/components/ui";
import type { FlowNode } from "./three/flow";
import { Key, World } from "./three/World";

type Flow = { cameras: number; cameras_online: number; devices: number; devices_online: number; ai_on: number; ai_working: number; rules: number; alerts_24h: number; phones: number; my_phones: number;
  planActive: boolean; aiAvailable: boolean };
type Step = FlowNode & { href: string; about: string };
const STATE = { ok: ["Working", "var(--color-good)"], warn: ["Needs a look", "var(--color-warning)"], stop: ["Stopped", "var(--color-critical)"], idle: ["Not set up", "var(--color-ink-400)"] } as const;
const s = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** All, some or none of them work. */
const part = (on: number, all: number): "ok" | "warn" | "stop" | "idle" => (!all ? "idle" : on === all ? "ok" : on ? "warn" : "stop");

export function flowSteps(f: Flow): Step[] {
  return [
    { id: "camera", name: "Cameras", href: "/app/health", state: part(f.cameras_online, f.cameras), about: f.cameras ? `${f.cameras_online} of ${f.cameras} send video now` : "No cameras yet" },
    // Cameras that connect directly need no PC at the site.
    { id: "pc", name: "Kitchen PC", href: "/app/cameras/edge", state: f.devices ? part(f.devices_online, f.devices) : f.cameras_online ? "ok" : "idle",
      about: f.devices ? f.devices_online === f.devices ? "On, and sending video to Lensmon" : `${s(f.devices - f.devices_online, "PC")} not answering. Check that it is on and awake.` : "Not needed: cameras connect directly" },
    { id: "server", name: "Server", href: "/app/live", state: "ok", about: "Receives the video and keeps it private to your company" },
    { id: "ai", name: "AI", href: "/app/ai", state: !f.aiAvailable || !f.planActive || !f.ai_on ? "idle" : part(f.ai_working, f.ai_on),
      about: !f.aiAvailable ? "Not set up on this server" : !f.planActive ? "Not in your plan, or the plan has ended" : !f.ai_on ? "Turned off on all cameras" : `Checking ${f.ai_working} of ${s(f.ai_on, "camera")}, about 2 pictures a second each` },
    { id: "rules", name: "Your rules", href: "/app/ai/accuracy", state: f.rules ? "ok" : "idle", about: f.rules ? `${s(f.rules, "rule")} decide what is important. ${s(f.alerts_24h, "alert")} in 24 hours.` : "No rules yet, so nothing raises an alert" },
    { id: "phone", name: "Your phone", href: "/app/settings", state: f.my_phones ? "ok" : f.phones ? "warn" : "idle", about: f.my_phones ? "You get alerts on your phone" : f.phones ? "Others get phone alerts, but you do not. Turn them on." : "Phone alerts are off. Turn them on." },
  ];
}

export function AiFlow() {
  const { data, reload } = useApi<Flow>("/tenant/ai/flow");
  useEffect(() => { const t = setInterval(() => { if (document.visibilityState === "visible") void reload(); }, 30_000); return () => clearInterval(t); }, [reload]);
  const steps = data ? flowSteps(data) : null;
  const bad = steps?.filter((x) => x.state === "stop") ?? [];
  // With the PC off, everything after it stops too: name the cause.
  const cause = bad.find((x) => x.id === "pc") ?? bad[0];
  return (
    <Card className="mb-4">
      <CardHeader title="How your AI works now" description={!steps ? "Checking each step…" : bad.length ? `Stopped at: ${bad.map((b) => b.name).join(", ")}. ${cause!.about.replace(/\.$/, "")}.` : "From your cameras to your phone, 24 hours a day. Select a step to open it."} />
      <div className="p-4 sm:p-5">
        {!steps ? <div className="h-[26rem] rounded-lg bg-ink-800 sm:h-80" /> : <>
          <World items={steps} load={async () => (await import("./three/flow")).startFlow} className="min-h-[26rem] sm:min-h-80" label="Steps from camera to phone" hint="Moving pieces: this part works now"
            legend={(Object.keys(STATE) as (keyof typeof STATE)[]).filter((k) => steps.some((x) => x.state === k)).map((k) => <Key key={k} colour={STATE[k][1]}>{STATE[k][0]}</Key>)} fallback={null} />
          <ol className="mt-4 grid grid-cols-1 gap-px overflow-hidden rounded-lg border border-ink-700 bg-ink-700 sm:grid-cols-2 xl:grid-cols-3">
            {steps.map((x, i) => (
              <li key={x.id} className="bg-ink-900"><Link href={x.href} className="flex h-full items-start gap-3 p-3.5 hover:bg-ink-800">
                <span className="mt-1.5 size-2.5 shrink-0 rounded-full" style={{ background: STATE[x.state as keyof typeof STATE][1] }} aria-hidden />
                <span className="min-w-0"><span className="text-sm font-medium text-ink-100">{i + 1}. {x.name}</span> <span className={cx("text-xs", x.state === "stop" ? "text-critical" : "text-ink-400")}>{STATE[x.state as keyof typeof STATE][0]}</span>
                  <span className="block text-xs text-ink-300">{x.about}</span></span>
              </Link></li>
            ))}
          </ol>
        </>}
      </div>
    </Card>
  );
}
