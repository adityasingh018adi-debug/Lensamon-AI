import {
  Activity, Bell, Building2, Car, ChartColumn, ChefHat, Clock, EyeOff, Footprints, HandPlatter, HardHat,
  ShieldAlert, User, WifiOff, type LucideIcon,
} from "lucide-react";

export type UseCase = { icon: LucideIcon; title: string; body: string };
export type Solution = { id: string; label: string; outcome: string; status: "available" | "pilot"; cases: UseCase[] };

/**
 * Solutions grouped by the outcome a business buys, not by model. "pilot" marks the hygiene
 * group: people do the checks today, and its AI modules stay locked until a licensed model and evaluation are released.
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
    outcome: "Scheduled kitchen photos, checklists and temperature logs today. Automatic PPE and hand-wash detection is in development.",
    cases: [
      { icon: HardHat, title: "PPE photo checks", body: "Lensmon takes photos from your cameras on schedule. Your team marks a missing hairnet, mask, gloves or apron." },
      { icon: HandPlatter, title: "Opening, cleaning and closing checklists", body: "Each task has a time and can ask for a photo. Missed and late tasks are shown clearly." },
      { icon: ChefHat, title: "Temperature logs", body: "Fridge, freezer, cooking and hot-holding readings, flagged when they are outside your limits." },
      { icon: ChartColumn, title: "Hygiene reports", body: "A daily summary for each location, in PDF or Excel." },
    ],
  },
  {
    id: "operations", label: "Multi-site operations", status: "available",
    outcome: "One secure view of every branch, with the right people seeing the right cameras.",
    cases: [
      { icon: Building2, title: "Every branch in one place", body: "Organise cameras by site. Live grids of 1, 4, 9 or 16 cameras with branch filters and favourites." },
      { icon: Bell, title: "Alerts your team can act on", body: "Each alert carries a snapshot and a confidence score. Staff verify or dismiss it, and every action is logged." },
      { icon: Clock, title: "No alert storms", body: "Cooldowns and event grouping turn one continuous event into one alert." },
      { icon: User, title: "Roles and permissions", body: "Admins manage everything. Location Managers, Supervisors and Viewers see only the locations and cameras you allow." },
    ],
  },
];

export function PilotBadge() {
  return (
    <span className="inline-flex items-center rounded-full border border-amber-300 bg-amber-50 px-2.5 py-0.5 text-xs font-medium text-amber-800">
      Staff checks now, AI in development
    </span>
  );
}
