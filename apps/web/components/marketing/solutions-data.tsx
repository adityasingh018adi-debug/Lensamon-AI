import {
  Activity, Bell, Building2, Car, ChartColumn, ChefHat, Clock, EyeOff, Factory, Footprints, HandPlatter, HardHat,
  Hotel, ShieldAlert, ShoppingBag, Stethoscope, Truck, User, WifiOff, type LucideIcon,
} from "lucide-react";

export type UseCase = { icon: LucideIcon; title: string; body: string };
export type Solution = { id: string; label: string; outcome: string; status: "available" | "pilot"; cases: UseCase[] };

/**
 * Solutions grouped by the outcome a business buys, not by model. "pilot" marks work that is not generally available:
 * those modules stay locked in the product until a licensed model and its evaluation are released.
 */
export const SOLUTIONS: Solution[] = [
  {
    id: "security", label: "Security & intrusion", status: "available",
    outcome: "Know the moment someone or something is where it should not be, out of hours or inside a restricted zone.",
    cases: [
      { icon: ShieldAlert, title: "Restricted-area intrusion", body: "Draw a zone on the camera view, such as a store room, cash counter or roof, and get an alert when a person enters it." },
      { icon: User, title: "After-hours presence", body: "Person detection on a schedule, so a factory floor or shop after closing raises an alert, not a daytime crowd." },
      { icon: Footprints, title: "Loitering", body: "Alert when someone stays inside a zone longer than the time you set, at gates, ATMs or back doors." },
      { icon: Car, title: "Vehicles at gates and yards", body: "Cars, trucks, two-wheelers and buses at loading bays, gates and parking areas." },
    ],
  },
  {
    id: "uptime", label: "Camera health & uptime", status: "available",
    outcome: "Find a dead, covered or moved camera today, not on the day you need its footage.",
    cases: [
      { icon: WifiOff, title: "Offline and unstable cameras", body: "Every camera is checked for reachability and a working video stream, with a reason when it fails." },
      { icon: EyeOff, title: "Tampering and obstruction", body: "Detect a covered, blurred, moved or blacked-out camera view." },
      { icon: Activity, title: "Branch-wise health", body: "See which sites have problems at a glance, and get an email when a camera goes down." },
      { icon: ChartColumn, title: "Uptime reports", body: "Daily, weekly and monthly uptime per camera and branch, exportable to PDF, Excel and CSV." },
    ],
  },
  {
    id: "hygiene", label: "Food safety & hygiene", status: "pilot",
    outcome: "Hygiene and PPE checks for kitchens and food production, built from real footage before they are offered.",
    cases: [
      { icon: HardHat, title: "PPE at entry and work tables", body: "Hairnet, mask, gloves and uniform checks at the entry to clean areas and at prep tables." },
      { icon: HandPlatter, title: "Handwashing", body: "Recognises the handwashing action at a sink, not just someone standing near it." },
      { icon: ChefHat, title: "Camera placement check", body: "Lensmon tells you which cameras have the angle, resolution and frame rate these checks need." },
      { icon: ChartColumn, title: "Compliance reports", body: "Shift-wise and branch-wise hygiene summaries for audits and training." },
    ],
  },
  {
    id: "operations", label: "Multi-site operations", status: "available",
    outcome: "One secure view of every branch, with the right people seeing the right cameras.",
    cases: [
      { icon: Building2, title: "Every branch in one place", body: "Organise cameras by site. Live grids of 1, 4, 9 or 16 cameras with branch filters and favourites." },
      { icon: Bell, title: "Alerts your team can act on", body: "Each alert carries a snapshot and a confidence score. Staff verify or dismiss it, and every action is logged." },
      { icon: Clock, title: "No alert storms", body: "Cooldowns and event grouping turn one continuous event into one alert." },
      { icon: User, title: "Roles and permissions", body: "Admins manage everything. Viewers see only the cameras and alerts you allow." },
    ],
  },
];

export function PilotBadge() {
  return (
    <span className="inline-flex items-center rounded-full border border-amber-300 bg-amber-50 px-2.5 py-0.5 text-xs font-medium text-amber-800">
      In pilot, not yet generally available
    </span>
  );
}

export const INDUSTRIES: { icon: LucideIcon; name: string; body: string }[] = [
  { icon: Factory, name: "Factories & manufacturing", body: "Restricted zones, after-hours presence and cameras that stay working across every shed and gate." },
  { icon: ChefHat, name: "Restaurants & central kitchens", body: "One view of every outlet and kitchen. Hygiene and PPE checks are in pilot." },
  { icon: Truck, name: "Warehouses & logistics", body: "Loading bays, gates and yards: vehicles, intrusion and loitering." },
  { icon: ShoppingBag, name: "Retail stores", body: "Cash counters, stock rooms and closing time across every store." },
  { icon: Stethoscope, name: "Hospitals & clinics", body: "Pharmacy stores, records rooms and after-hours entries, with camera uptime across every wing." },
  { icon: Hotel, name: "Offices, campuses & public spaces", body: "Perimeters, server rooms, parking and multi-building camera health." },
];
