import type { Metadata } from "next";
import { PageHero, Prose } from "@/components/marketing/blocks";

export const metadata: Metadata = { title: "Privacy Policy" };

const RETENTION: [string, string][] = [
  ["Raw camera health checks", "30 days"],
  ["AI detection events", "90 days"],
  ["Alert snapshots", "30 days"],
  ["Alerts and daily report summaries", "While the customer account is active"],
  ["Notifications (emails, in-app messages)", "180 days"],
  ["Login attempts", "90 days"],
  ["Audit log", "730 days (never less than 365)"],
  ["Removed users' name, email and phone", "Anonymised 30 days after removal"],
  ["Customer account after deletion", "Restorable for 30 days, then erased"],
  ["Invoices and payment records", "As long as tax law requires, also after deletion"],
];

export default function Privacy() {
  return (
    <>
      <PageHero eyebrow="Legal" title="Privacy & Surveillance Policy" />
      <Prose>
        <p className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <b>Draft, pending legal review.</b> This policy has not yet been reviewed by a lawyer. It must be reviewed against the
          Digital Personal Data Protection Act, 2023, the DPDP Rules and other applicable Indian law before Lensmon AI is offered commercially.
        </p>
        <h2>Two roles</h2>
        <p><b>For camera footage and our customers&apos; users</b>, the customer business decides what is recorded and why: it is the
          <i> Data Fiduciary</i>. Lensmon AI is its <i>Data Processor</i> and acts only on its instructions, under a data processing agreement.
          If you appear on a business&apos;s camera, contact that business first.</p>
        <p><b>For our website, demo requests, account sign-in, billing and support contacts</b>, Lensmon AI is the Data Fiduciary, as described below.</p>
        <h2>What we process</h2>
        <ul>
          <li><b>Account data:</b> names, work emails and phone numbers of customer users; company and billing details including GSTIN.</li>
          <li><b>Security data:</b> sign-in history, IP addresses, browser, and an audit trail of administrative actions.</li>
          <li><b>Camera data (as Processor):</b> camera metadata, encrypted camera passwords, health checks, and video frames sampled for AI analysis.</li>
          <li><b>Event data (as Processor):</b> AI detections (object type, confidence, position, time), snapshots attached to alerts, and alert actions.</li>
          <li><b>Phone alerts (only if you turn them on):</b> your browser&apos;s alert address. Messages are encrypted for your device and carried by your browser&apos;s maker (Google, Apple, Mozilla or Microsoft), who cannot read them.</li>
          <li><b>Voice commands (only if you tap the microphone):</b> your browser turns your speech into text. In some browsers its maker (for example Google or Apple) processes the sound to do this. We receive only the action you asked for, and never store the sound.</li>
          <li><b>Payments:</b> handled by Razorpay. We do not receive or store card numbers.</li>
        </ul>
        <h2>What we do not do</h2>
        <ul>
          <li>No facial recognition, biometric identification or emotion analysis.</li>
          <li>No audio recording.</li>
          <li>We do not sell personal data or use customer footage to advertise.</li>
          <li>We do not use customer footage to train models without the customer&apos;s explicit written agreement.</li>
        </ul>
        <h2>How long data is kept (defaults)</h2>
        <table>
          <tbody>{RETENTION.map(([k, v]) => <tr key={k}><td>{k}</td><td>{v}</td></tr>)}</tbody>
        </table>
        <h2>Security</h2>
        <p>Each company&apos;s data is separated inside the database and the separation is tested automatically on every change. Camera
          passwords and two-factor secrets are encrypted; account passwords are stored only as one-way hashes. Two-factor sign-in is
          available to every user and required for Lensmon AI staff. Access to evidence is permission-controlled and logged.</p>
        <h2>Customer obligations</h2>
        <ul>
          <li>Display clear CCTV notices where cameras operate and comply with applicable surveillance and labour laws.</li>
          <li>Do not place cameras where people have a reasonable expectation of privacy (washrooms, changing rooms, etc.).</li>
          <li>Grant access only to staff who need it, require two-factor sign-in, and review user access regularly.</li>
        </ul>
        <h2>Your rights and contact</h2>
        <p>You may ask for a summary of your personal data, its correction or erasure, nominate someone to act for you, and complain to
          our Grievance Officer and then to the Data Protection Board of India. Signed-in users can download their own data under
          <i> Settings → Your data</i>; Client Admins can export their company&apos;s data under <i>Privacy &amp; data</i>. The Grievance
          Officer&apos;s contact details will be published here before launch.</p>
        <h2>Cookies</h2>
        <p>One strictly necessary cookie keeps you signed in (HttpOnly, SameSite). No advertising or analytics cookies.</p>
      </Prose>
    </>
  );
}
