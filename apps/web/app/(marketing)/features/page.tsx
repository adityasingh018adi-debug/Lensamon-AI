import type { Metadata } from "next";
import { Bell, Building2, ChartColumn, FileLock2, HeartPulse, LayoutGrid, Receipt, ScanEye, ShieldCheck, Users, Video, Wrench } from "lucide-react";
import { FeatureGrid, PageHero } from "@/components/marketing/blocks";

export const metadata: Metadata = { title: "Features" };

export default function Features() {
  return (
    <>
      <PageHero eyebrow="Features" title="One platform for cameras, AI and your team">
        From connecting your first camera to exporting monthly reports, Lensmon AI covers the whole monitoring workflow.
      </PageHero>
      <section className="mx-auto max-w-7xl px-4 py-16 sm:px-6 lg:px-8">
        <FeatureGrid items={[
          { icon: Wrench, title: "Camera connection wizard", body: "Guided setup for RTSP, ONVIF and NVR channels, with clear error messages when a camera is unreachable, the password is wrong, or the stream URL is invalid." },
          { icon: LayoutGrid, title: "Live monitoring grids", body: "Switch between 1, 4, 9 and 16-camera layouts. Search, filter by branch or status, mark favourites, and go full-screen." },
          { icon: ScanEye, title: "Per-camera AI rules", body: "Each camera has its own detection rules, zones, schedules, confidence thresholds, minimum durations and cooldowns." },
          { icon: Bell, title: "Alerts centre", body: "Every alert carries camera, branch, time, confidence, priority and a snapshot. Acknowledge, resolve or mark false positives." },
          { icon: HeartPulse, title: "Camera health", body: "Green, yellow, red and grey status from real reachability, authentication and stream checks, never from guesswork." },
          { icon: Building2, title: "Branches & sites", body: "Group cameras by branch, assign schedules per site, and compare branch-wise health." },
          { icon: Users, title: "Users & permissions", body: "Client Admins manage the company account. Viewers get read-only access to authorised cameras only." },
          { icon: ChartColumn, title: "Reports & exports", body: "Activity, uptime, offline duration, detections and alert history, with PDF, Excel and CSV export." },
          { icon: Receipt, title: "Subscription & billing", body: "Transparent plans, GST invoices, and online payment through Razorpay." },
          { icon: ShieldCheck, title: "Audit trail", body: "Sign-ins, configuration changes and alert actions are recorded in a tamper-resistant audit log." },
          { icon: FileLock2, title: "Evidence controls", body: "Configurable retention for snapshots and clips, with download permissions and access history." },
          { icon: Video, title: "Works with your hardware", body: "Use existing IP cameras and NVRs. No proprietary cameras required." },
        ]} />
      </section>
    </>
  );
}
