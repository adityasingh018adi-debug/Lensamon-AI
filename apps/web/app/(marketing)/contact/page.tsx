import type { Metadata } from "next";
import { Mail, MapPin, MessageCircle, Phone } from "lucide-react";
import { PageHero } from "@/components/marketing/blocks";
import { DemoRequestForm } from "@/components/marketing/DemoRequestForm";
import { CONTACT } from "@/components/marketing/contact";

export const metadata: Metadata = { title: "Request a demo", description: "Tell us about your kitchens, outlets and cameras. We reply within one business day." };

export default function Contact() {
  const items = [
    CONTACT.phone && { icon: Phone, label: "Call us", value: CONTACT.phone, href: `tel:${CONTACT.phone.replace(/\s/g, "")}` },
    CONTACT.whatsapp && { icon: MessageCircle, label: "WhatsApp", value: "Chat with us", href: `https://wa.me/${CONTACT.whatsapp}` },
    CONTACT.email && { icon: Mail, label: "Email", value: CONTACT.email, href: `mailto:${CONTACT.email}` },
    CONTACT.address && { icon: MapPin, label: "Location", value: CONTACT.address.join(", "), href: null },
  ].filter(Boolean) as { icon: typeof Phone; label: string; value: string; href: string | null }[];

  return (
    <>
      <PageHero eyebrow="Contact" title="Request a demo">
        Tell us about your kitchens, outlets and cameras. We&apos;ll get back to you within one business day.
      </PageHero>
      <section className="mx-auto grid max-w-5xl gap-8 px-4 py-14 sm:px-6 lg:grid-cols-5">
        <div className="rounded-2xl bg-navy-900 p-6 text-white shadow-xl shadow-navy-900/20 sm:p-8 lg:col-span-3" style={{ colorScheme: "dark" }}><DemoRequestForm /></div>
        {items.length > 0 && (
          <ul className="space-y-4 lg:col-span-2">
            {items.map(({ icon: Icon, label, value, href }) => (
              <li key={label} className="flex items-start gap-4 lm-slab rounded-2xl border border-slate-200 bg-white p-5">
                <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-brand-50 text-brand-600"><Icon className="size-5" aria-hidden /></span>
                <span>
                  <span className="block text-xs font-medium uppercase tracking-wider text-slate-500">{label}</span>
                  {href
                    ? <a href={href} target={href.startsWith("http") ? "_blank" : undefined} rel="noopener noreferrer" className="mt-0.5 block break-all font-semibold text-navy-900 hover:text-brand-600">{value}</a>
                    : <span className="mt-0.5 block font-semibold text-navy-900">{value}</span>}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
