import type { Metadata } from "next";
import { PageHero, Prose } from "@/components/marketing/blocks";

export const metadata: Metadata = { title: "Terms & Conditions" };

export default function Terms() {
  return (
    <>
      <PageHero eyebrow="Legal" title="Terms & Conditions" />
      <Prose>
        <p className="rounded-lg border border-warning/40 bg-warning/10 px-4 py-3 text-sm text-[#fcd34d]">
          <b>Draft, pending legal review.</b> These terms are a working draft and are not yet a binding agreement.
        </p>
        <h2>1. The service</h2>
        <p>Lensmon AI provides software for connecting cameras, viewing video, configuring AI-assisted detection and receiving alerts.
          Features available depend on the subscribed plan.</p>
        <h2>2. AI limitations</h2>
        <p>AI detections are probabilistic and can be wrong, both by missing events and by raising false alerts. Lensmon AI is a
          monitoring aid and is not a substitute for security personnel, certified fire or intrusion alarm systems, or emergency services.
          A detection is not evidence of wrongdoing and must be verified by a person.</p>
        <h2>3. Customer responsibilities</h2>
        <p>Customers are responsible for lawful installation and use of cameras, for notices and consents required by law, for keeping
          account credentials secure, and for the actions of their users.</p>
        <h2>4. Subscriptions and payment</h2>
        <p>Plans are billed in advance, monthly, quarterly or yearly, in Indian Rupees plus GST. Camera usage is limited by the plan.
          Unpaid subscriptions enter a grace period, after which access may be suspended. Data is retained for a reactivation period
          as described in the Privacy Policy.</p>
        <h2>5. Availability</h2>
        <p>We aim for high availability but do not guarantee uninterrupted service unless agreed in a written service-level agreement.
          Live video and AI depend on the customer&apos;s cameras, network and power.</p>
        <h2>6. Liability</h2>
        <p>To the extent permitted by law, our liability is limited to the fees paid in the twelve months before the claim.</p>
      </Prose>
    </>
  );
}
