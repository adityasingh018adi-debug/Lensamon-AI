/**
 * GST helpers: state codes, place of supply, tax split and financial-year invoice numbering.
 * Intra-state supply (seller state = place of supply) is taxed as CGST + SGST (half each);
 * inter-state supply as IGST. Amounts are integer paise.
 */

/** GST state / UT codes (first two digits of a GSTIN). */
export const GST_STATES: Record<string, string> = {
  "01": "Jammu and Kashmir", "02": "Himachal Pradesh", "03": "Punjab", "04": "Chandigarh", "05": "Uttarakhand",
  "06": "Haryana", "07": "Delhi", "08": "Rajasthan", "09": "Uttar Pradesh", "10": "Bihar", "11": "Sikkim",
  "12": "Arunachal Pradesh", "13": "Nagaland", "14": "Manipur", "15": "Mizoram", "16": "Tripura", "17": "Meghalaya",
  "18": "Assam", "19": "West Bengal", "20": "Jharkhand", "21": "Odisha", "22": "Chhattisgarh", "23": "Madhya Pradesh",
  "24": "Gujarat", "26": "Dadra and Nagar Haveli and Daman and Diu", "27": "Maharashtra", "29": "Karnataka", "30": "Goa",
  "31": "Lakshadweep", "32": "Kerala", "33": "Tamil Nadu", "34": "Puducherry", "35": "Andaman and Nicobar Islands",
  "36": "Telangana", "37": "Andhra Pradesh", "38": "Ladakh",
};

const norm = (s: string) => s.toLowerCase().replace(/&/g, "and").replace(/[^a-z]/g, "");
const BY_NAME = new Map(Object.entries(GST_STATES).map(([code, name]) => [norm(name), code]));
BY_NAME.set(norm("Orissa"), "21");
BY_NAME.set(norm("Pondicherry"), "34");
BY_NAME.set(norm("New Delhi"), "07");
BY_NAME.set(norm("NCT of Delhi"), "07");

/** State code from a state name or a 2-digit code; null when unknown. */
export function stateCode(state: string | null | undefined): string | null {
  if (!state) return null;
  const t = state.trim();
  if (/^[0-9]{2}$/.test(t)) return GST_STATES[t] ? t : null;
  return BY_NAME.get(norm(t)) ?? null;
}

/**
 * Place of supply for a B2B/B2C service: the buyer's GSTIN state, else their address state,
 * else (unknown recipient location) the supplier's state.
 */
export function placeOfSupply(buyer: { gstin?: string | null; state?: string | null }, sellerState: string): string {
  if (buyer.gstin && GST_STATES[buyer.gstin.slice(0, 2)]) return buyer.gstin.slice(0, 2);
  return stateCode(buyer.state) ?? sellerState;
}

export type TaxSplit = { cgst: number; sgst: number; igst: number; tax: number };

export function splitTax(taxablePaise: number, rateBp: number, sellerState: string, pos: string): TaxSplit {
  const tax = Math.round((taxablePaise * rateBp) / 10_000);
  if (pos === sellerState) {
    const cgst = Math.floor(tax / 2);
    return { cgst, sgst: tax - cgst, igst: 0, tax };
  }
  return { cgst: 0, sgst: 0, igst: tax, tax };
}

/** Indian financial year (April–March) for a date, in India time, e.g. "2026-27". */
export function financialYear(d: Date): string {
  const ist = new Date(d.getTime() + 330 * 60_000);
  const y = ist.getUTCFullYear();
  const start = ist.getUTCMonth() >= 3 ? y : y - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, "0")}`;
}

/** Invoice number, at most 16 characters as GST rules require, e.g. "LM2627-00042". */
export function invoiceNumber(prefix: string, fy: string, n: number): string {
  const num = `${prefix}${fy.slice(2, 4)}${fy.slice(5, 7)}-${String(n).padStart(5, "0")}`;
  if (num.length > 16) throw new Error("Invoice number longer than 16 characters");
  return num;
}
