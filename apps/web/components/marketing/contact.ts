/**
 * Public contact details shown on the website. Leave a value as null to hide it: nothing is shown until a real
 * number or address is filled in here.
 */
export const CONTACT = {
  /** WhatsApp business number in international format without "+" or spaces, e.g. "919800000000". */
  whatsapp: null as string | null,
  /** Phone number as it should be displayed, e.g. "+91 98000 00000". */
  phone: null as string | null,
  /** Public contact email, e.g. "hello@lensmonai.com". */
  email: null as string | null,
  /** Office address lines. */
  address: null as string[] | null,
};
