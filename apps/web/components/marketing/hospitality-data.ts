import {
  BellRing, Clock, Croissant, DoorOpen, Droplets, Flame, Hand, HardHat, PackageCheck, PackageOpen, Salad, Shirt,
  ShieldAlert, Snowflake, Drumstick, ThermometerSnowflake, Truck, Users, VenetianMask, WifiOff, type LucideIcon,
} from "lucide-react";

/**
 * What the public site says each feature can do today. Keep this in step with the product:
 *  - live     runs now on customers' cameras
 *  - review   people check scheduled photos in Kitchen hygiene today; the AI version is not released
 *             (apps/api/src/ai/modules.ts, docs/05-ppe-and-hygiene-plan.md)
 *  - planned  not built
 */
export type FeatureStatus = "live" | "review" | "planned";
export const STATUS_LABEL: Record<FeatureStatus, string> = {
  live: "Available now",
  review: "Staff photo checks now, AI in development",
  planned: "Planned",
};

/** Boxes are percentages of the 3:2 photo. */
export type Box = { x: number; y: number; w: number; h: number; tone: "red" | "green" | "blue"; label: string };
export type Feature = {
  id: string; icon: LucideIcon; title: string; body: string; status: FeatureStatus;
  photo: string; boxes: Box[]; offline?: boolean; alert: { title: string; meta: string };
};

const P = "/hospitality";
export const FEATURES: Feature[] = [
  {
    id: "hand-wash", icon: Droplets, title: "Hand-wash compliance", status: "review", photo: `${P}/handwash.jpg`,
    body: "Today, your team reviews scheduled photos and ticks hand-wash checks. The AI being developed recognises the washing action itself, not someone standing near a sink.",
    boxes: [{ x: 45, y: 48, w: 24, h: 43, tone: "green", label: "Washing" }],
    alert: { title: "Hand-wash check missed", meta: "Prep entry sink · due 1:00 pm" },
  },
  {
    id: "hairnet", icon: HardHat, title: "Hairnet detection", status: "review", photo: `${P}/hero.jpg`,
    body: "Mark “No hairnet” on scheduled kitchen photos and keep a record for each outlet. Automatic detection is in development.",
    boxes: [{ x: 66, y: 24.5, w: 11, h: 11.5, tone: "green", label: "Hairnet" }, { x: 87, y: 33, w: 7.5, h: 12.5, tone: "red", label: "No hairnet" }],
    alert: { title: "No hairnet", meta: "Main kitchen · Prep line" },
  },
  {
    id: "mask", icon: VenetianMask, title: "Mask detection", status: "review", photo: `${P}/central.jpg`,
    body: "Check masks at packing and prep tables from scheduled photos. Automatic detection is in development.",
    boxes: [{ x: 60, y: 46.5, w: 8.5, h: 13, tone: "green", label: "Mask" }, { x: 33, y: 33.5, w: 6.5, h: 11, tone: "green", label: "Mask" }],
    alert: { title: "No mask", meta: "Central kitchen · Packing" },
  },
  {
    id: "apron", icon: Shirt, title: "Apron detection", status: "review", photo: `${P}/hero.jpg`,
    body: "Confirm aprons and uniform at the start of each shift from a photo. Automatic detection is in development.",
    boxes: [{ x: 57.5, y: 35, w: 15, h: 39, tone: "green", label: "Apron" }],
    alert: { title: "No apron", meta: "Outlet 02 · Kitchen" },
  },
  {
    id: "gloves", icon: Hand, title: "Gloves detection", status: "review", photo: `${P}/hero.jpg`,
    body: "See whether food is handled with gloves at each table. Automatic detection is in development.",
    boxes: [{ x: 68, y: 58.5, w: 12, h: 9.5, tone: "green", label: "Gloves" }, { x: 87, y: 56, w: 8, h: 7, tone: "red", label: "No gloves" }],
    alert: { title: "No gloves", meta: "Main kitchen · Prep line" },
  },
  {
    id: "restricted-area", icon: ShieldAlert, title: "Restricted area entry", status: "live", photo: `${P}/coldroom.jpg`,
    body: "Draw a zone on the camera view, such as a store room, cash office or cold room, and get an alert when someone enters it.",
    boxes: [{ x: 20, y: 5, w: 57, h: 93, tone: "blue", label: "Restricted zone" }, { x: 23, y: 41, w: 19, h: 56, tone: "red", label: "Person" }],
    alert: { title: "Person in restricted zone", meta: "Central kitchen · Cold room" },
  },
  {
    id: "unauthorised-access", icon: Clock, title: "Unauthorised access", status: "live", photo: "/hero-warehouse.jpg",
    body: "Know when anyone is inside after closing, or in an area outside its working hours. Lensmon detects a person, never who the person is.",
    boxes: [{ x: 58.5, y: 43.5, w: 6.5, h: 15, tone: "red", label: "Person, after hours" }],
    alert: { title: "Person detected after hours", meta: "Loading bay · 1:05 am" },
  },
  {
    id: "cold-room-door", icon: DoorOpen, title: "Cold room door monitoring", status: "planned", photo: `${P}/coldroom.jpg`,
    body: "An alert when a cold room door stays open too long. Until it is ready, you can already get alerts for people entering the cold room zone.",
    boxes: [{ x: 46, y: 5, w: 31, h: 75, tone: "red", label: "Door open" }],
    alert: { title: "Cold room door left open", meta: "Central kitchen · Cold room" },
  },
  {
    id: "staff-activity", icon: Users, title: "Staff activity monitoring", status: "live", photo: `${P}/central.jpg`,
    body: "See when people are present in an area or stay in a zone longer than expected. It works by area and never scores individual staff.",
    boxes: [{ x: 28.5, y: 33, w: 13, h: 31, tone: "blue", label: "Person" }, { x: 57, y: 46, w: 15, h: 38, tone: "blue", label: "Person" }],
    alert: { title: "Person stayed in zone 10 min", meta: "Outlet 04 · Store room" },
  },
  {
    id: "production-area", icon: Flame, title: "Production area monitoring", status: "live", photo: `${P}/kitchenhall.jpg`,
    body: "Watch production lines live, and set person and zone rules with the hours that match each shift.",
    boxes: [{ x: 21, y: 29, w: 50, h: 68, tone: "blue", label: "Production zone" }],
    alert: { title: "Person in production zone", meta: "Central kitchen · outside shift hours" },
  },
  {
    id: "dispatch-area", icon: Truck, title: "Dispatch area monitoring", status: "live", photo: `${P}/dispatch.jpg`,
    body: "Detect vehicles and people at loading bays, with a schedule and priority for each bay.",
    boxes: [{ x: 40, y: 1, w: 53, h: 71, tone: "blue", label: "Vehicle" }, { x: 51, y: 33.5, w: 12.5, h: 36, tone: "blue", label: "Person" }],
    alert: { title: "Vehicle at dispatch bay", meta: "Central kitchen · Bay 2 · 4:40 am" },
  },
  {
    id: "camera-offline", icon: WifiOff, title: "Camera offline alerts", status: "live", photo: `${P}/restaurant.jpg`, offline: true,
    body: "Every camera is checked automatically. When one stops working you get an alert with the reason, before you need the footage.",
    boxes: [], alert: { title: "Camera offline", meta: "Outlet 03 · Kitchen · no video" },
  },
];

export const INDUSTRY_CARDS: { id: string; name: string; photo: string; body: string; points: string[] }[] = [
  { id: "cafes", name: "Cafés & coffee shops", photo: `${P}/cafe.jpg`, body: "Keep a small team consistent from opening to close.",
    points: ["Counter monitoring", "Food preparation monitoring", "Staff hygiene checks", "Kitchen compliance checklists"] },
  { id: "restaurants", name: "Restaurants & QSR chains", photo: `${P}/restaurant.jpg`, body: "Hold every outlet to the same standard.",
    points: ["Kitchen hygiene checks", "PPE photo checks", "Food preparation monitoring", "Multi-outlet visibility"] },
  { id: "hotels", name: "Hotels & hospitality", photo: `${P}/hotel.jpg`, body: "One view across every kitchen and department.",
    points: ["Main kitchen monitoring", "Bakery monitoring", "Stewarding areas", "Food production areas", "Multiple departments"] },
  { id: "central-kitchens", name: "Commercial central kitchens", photo: `${P}/kitchenhall.jpg`, body: "For central kitchens and food processing units.",
    points: ["Production monitoring", "Hygiene checkpoints", "Staff hygiene checks", "Packing and dispatch monitoring", "Cold room access monitoring"] },
];

export type AreaState = "ok" | "alert" | "due";
export const KITCHEN_AREAS: { icon: LucideIcon; name: string; watch: string; state: AreaState; note: string }[] = [
  { icon: PackageOpen, name: "Receiving area", watch: "Vehicles and people at the bay", state: "ok", note: "All clear" },
  { icon: Salad, name: "Vegetable preparation", watch: "Hygiene photo checks", state: "ok", note: "4 of 4 checks done" },
  { icon: Drumstick, name: "Meat preparation", watch: "Restricted zone, hygiene checks", state: "ok", note: "All clear" },
  { icon: Croissant, name: "Bakery", watch: "After-hours presence", state: "ok", note: "All clear" },
  { icon: Flame, name: "Hot kitchen", watch: "Hygiene photo checks", state: "due", note: "1 check due at 3:00 pm" },
  { icon: Salad, name: "Cold kitchen", watch: "Hygiene checks, temperature log", state: "ok", note: "All clear" },
  { icon: PackageCheck, name: "Packing", watch: "Hygiene checks, production zone", state: "ok", note: "3 of 3 checks done" },
  { icon: Truck, name: "Dispatch", watch: "Vehicles and people at the bay", state: "ok", note: "All clear" },
  { icon: Snowflake, name: "Cold room", watch: "Restricted zone entry", state: "alert", note: "Person entered at 2:14 pm" },
];

export const KITCHEN_ALERTS: { icon: LucideIcon; title: string; status: FeatureStatus }[] = [
  { icon: ShieldAlert, title: "Restricted area entry", status: "live" },
  { icon: Clock, title: "Unauthorised access after hours", status: "live" },
  { icon: Users, title: "Unusual activity: staying too long in a zone", status: "live" },
  { icon: BellRing, title: "Hygiene checks missed or failed", status: "review" },
  { icon: HardHat, title: "PPE violations", status: "review" },
  { icon: DoorOpen, title: "Cold room door left open", status: "planned" },
];

export const TEMPERATURE_ICON = ThermometerSnowflake;
