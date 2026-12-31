import type { Metadata } from "next";
import { Prose, PageHero } from "@/components/marketing/blocks";

export const metadata: Metadata = { title: "About us", description: "Why we built Lensmon AI: honest camera monitoring for cafés, restaurants, hotels and central kitchens in India." };

export default function About() {
  return (
    <>
      <PageHero eyebrow="About us" title="See. Detect. Protect." />
      <Prose>
        <p>Most kitchens and outlets already have CCTV, but almost nobody watches it. Footage gets reviewed after something has gone wrong,
          and cameras that stopped working weeks ago go unnoticed.</p>
        <p>Lensmon AI turns existing cameras into an active monitoring system. We connect securely to the cameras and recorders
          businesses already own, apply AI to spot the events they care about, and put a clear, verifiable alert in front of
          the right person.</p>
        <h2>What we believe</h2>
        <ul>
          <li><b>Honest technology.</b> AI makes mistakes. We show confidence, support human review, and never overstate what the system can do.</li>
          <li><b>Privacy by design.</b> Each customer&apos;s data is isolated and encrypted, retention is configurable, and we do not perform facial recognition.</li>
          <li><b>Built for India.</b> Pricing in rupees, GST invoicing, and support for the camera brands common in Indian kitchens and outlets.</li>
        </ul>
      </Prose>
    </>
  );
}
