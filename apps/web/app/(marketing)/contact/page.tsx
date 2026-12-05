import type { Metadata } from "next";
import { PageHero } from "@/components/marketing/blocks";
import { DemoRequestForm } from "@/components/marketing/DemoRequestForm";

export const metadata: Metadata = { title: "Contact" };

export default function Contact() {
  return (
    <>
      <PageHero eyebrow="Contact" title="Request a demo">
        Tell us about your sites and cameras. We&apos;ll get back to you within one business day.
      </PageHero>
      <section className="mx-auto max-w-2xl px-4 py-14 sm:px-6"><DemoRequestForm /></section>
    </>
  );
}
