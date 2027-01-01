export type Cycle = "monthly" | "quarterly" | "yearly";
const MONTHS: Record<Cycle, number> = { monthly: 1, quarterly: 3, yearly: 12 };
/** New end date: days that are still left are kept; a plan that has ended starts again today. 31 Jan + 1 month = 28/29 Feb, as on the server. */
export function renewedUntil(currentEnd: string | null, cycle: Cycle, now = new Date()): Date {
  const from = new Date(Math.max(currentEnd ? new Date(currentEnd).getTime() : 0, now.getTime())), day = from.getUTCDate();
  from.setUTCMonth(from.getUTCMonth() + MONTHS[cycle]);
  if (from.getUTCDate() < day) from.setUTCDate(0);
  return from;
}
