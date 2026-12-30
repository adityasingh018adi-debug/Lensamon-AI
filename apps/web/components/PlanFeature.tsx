import { Check, Clock } from "lucide-react";
import { humanize } from "@/lib/format";

/** Plan features that are listed but not built yet. Remove a key here once the feature is released. */
const COMING_SOON = new Set(["whatsapp_alerts"]);

/** One line in a plan's feature list. Unreleased features get a clock and "coming soon" instead of a tick. */
export function PlanFeature({ feature, iconClass }: { feature: string; iconClass: string }) {
  const soon = COMING_SOON.has(feature);
  const Icon = soon ? Clock : Check;
  return (
    <li className="flex gap-2">
      <Icon className={`mt-0.5 size-4 shrink-0 ${soon ? "opacity-60" : iconClass}`} aria-hidden />
      <span>{humanize(feature)}{soon && <span className="opacity-75"> (coming soon)</span>}</span>
    </li>
  );
}
