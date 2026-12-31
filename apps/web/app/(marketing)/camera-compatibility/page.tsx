import type { Metadata } from "next";
import { Check, Router, Server, Wifi } from "lucide-react";
import { PageHero } from "@/components/marketing/blocks";

export const metadata: Metadata = { title: "Camera Compatibility" };

const rows: [string, string, string][] = [
  ["RTSP (H.264 / H.265)", "Most IP cameras and NVRs", "Supported via gateway"],
  ["ONVIF Profile S / T", "Discovery, stream URLs, device info", "Supported"],
  ["NVR / DVR channels", "Per-channel RTSP from the recorder", "Supported"],
  ["Analog (CVBS / AHD / TVI)", "Through a DVR that exposes RTSP", "Via DVR"],
  ["Cloud-only consumer cameras", "No open stream interface", "Not supported"],
];

export default function Compatibility() {
  return (
    <>
      <PageHero eyebrow="Camera compatibility" title="Works with the cameras you already have">
        If your camera or recorder provides an RTSP stream or supports ONVIF, Lensmon AI can almost certainly connect to it.
      </PageHero>
      <section className="mx-auto max-w-5xl px-4 py-16 sm:px-6">
        <div className="overflow-hidden rounded-xl border border-slate-200">
          <table className="w-full text-left text-sm">
            <thead className="bg-brand-50 text-xs uppercase tracking-wide text-slate-700">
              <tr><th className="px-5 py-3">Interface</th><th className="px-5 py-3">Typical source</th><th className="px-5 py-3">Status</th></tr>
            </thead>
            <tbody>
              {rows.map(([a, b, c]) => (
                <tr key={a} className="border-t border-slate-200">
                  <td className="px-5 py-3 font-medium text-navy-text">{a}</td><td className="px-5 py-3 text-slate-600">{b}</td>
                  <td className="px-5 py-3 text-slate-700">{c}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <h2 className="mt-16 text-xl font-semibold text-navy-900">Two ways to connect</h2>
        <div className="mt-6 grid gap-6 md:grid-cols-2">
          <div className="rounded-xl border border-brand-100 bg-brand-600/5 p-6">
            <Router className="size-6 text-brand-600" aria-hidden />
            <h3 className="mt-3 font-semibold text-navy-900">Lensmon Edge (recommended)</h3>
            <p className="mt-2 text-sm leading-relaxed text-slate-600">A small gateway device on your premises connects to cameras on your local network and
              sends video securely out to Lensmon AI. No port forwarding, no public IP, and AI can run on-site to save bandwidth.</p>
          </div>
          <div className="lm-slab rounded-xl border border-slate-200 bg-white p-6">
            <Server className="size-6 text-brand-600" aria-hidden />
            <h3 className="mt-3 font-semibold text-navy-900">Direct connection</h3>
            <p className="mt-2 text-sm leading-relaxed text-slate-600">For cameras or NVRs with a public, static address. For security, Lensmon AI
              never connects to private network addresses directly.</p>
          </div>
        </div>
        <h2 className="mt-16 text-xl font-semibold text-navy-900">Before you start</h2>
        <ul className="mt-4 space-y-2 text-sm text-slate-700">
          {["Camera or NVR username and password (stored encrypted)", "RTSP enabled in the camera's network settings", "Stable upload bandwidth: roughly 0.5–1 Mbps per camera sub-stream for cloud monitoring",
            "Permission from the premises owner, and visible CCTV notices where required"].map((x) => (
            <li key={x} className="flex gap-2"><Check className="mt-0.5 size-4 shrink-0 text-good" aria-hidden />{x}</li>
          ))}
        </ul>
        <p className="mt-8 flex items-center gap-2 text-xs text-slate-500"><Wifi className="size-3.5" aria-hidden /> Not sure about your cameras? Send us the make and model and we&apos;ll check.</p>
      </section>
    </>
  );
}
