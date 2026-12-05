import type { Metadata } from "next";
import { PageHero, Prose } from "@/components/marketing/blocks";

export const metadata: Metadata = { title: "Privacy Policy" };

export default function Privacy() {
  return (
    <>
      <PageHero eyebrow="Legal" title="Privacy & Surveillance Policy" />
      <Prose>
        <p className="rounded-lg border border-warning/40 bg-warning/10 px-4 py-3 text-sm text-[#fcd34d]">
          <b>Draft, pending legal review.</b> This policy has not yet been reviewed by a lawyer. It must be reviewed against the
          Digital Personal Data Protection Act, 2023 and other applicable Indian law before Lensmon AI is offered commercially.
        </p>
        <h2>Who is responsible for what</h2>
        <p>Our customers decide which cameras to connect and what to monitor; for that footage they act as the data fiduciary.
          Lensmon AI processes video, snapshots and alert data on their behalf, under their instructions, as described here.</p>
        <h2>What we process</h2>
        <ul>
          <li><b>Account data:</b> names, work emails and phone numbers of customer users; company and billing details including GSTIN.</li>
          <li><b>Camera data:</b> camera metadata, encrypted camera credentials, health checks, and video frames sampled for AI analysis.</li>
          <li><b>Event data:</b> AI detections, confidence scores, snapshots and clips where the customer enables them, and alert actions.</li>
          <li><b>Security logs:</b> sign-in history, IP addresses and an audit trail of administrative actions.</li>
        </ul>
        <h2>What we do not do</h2>
        <ul>
          <li>We do not perform facial recognition or biometric identification.</li>
          <li>We do not sell personal data or use customer footage to advertise.</li>
          <li>We do not use customer footage to train models without the customer&apos;s explicit written agreement.</li>
        </ul>
        <h2>Customer obligations</h2>
        <ul>
          <li>Display clear CCTV notices where cameras operate and comply with applicable surveillance and labour laws.</li>
          <li>Do not place cameras where people have a reasonable expectation of privacy (washrooms, changing rooms, etc.).</li>
          <li>Grant access only to staff who need it, and review user access regularly.</li>
        </ul>
        <h2>Retention and deletion</h2>
        <p>Customers configure retention for snapshots and clips. Data is deleted automatically when retention expires. When a
          subscription ends, data is kept for a limited reactivation period and then deleted. Customers may request deletion earlier.</p>
        <h2>Security</h2>
        <p>Company data is isolated at the database level, camera credentials are encrypted, connections use HTTPS, and access to
          evidence is permission-controlled and logged.</p>
        <h2>Your rights and contact</h2>
        <p>Individuals may request access, correction or erasure of their personal data by contacting the customer that operates
          the cameras, or us at the grievance contact to be published here before launch.</p>
      </Prose>
    </>
  );
}
