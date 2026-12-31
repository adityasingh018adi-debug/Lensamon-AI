"use client";
/** Phone alerts in this browser: turning them on and off, and installing the app. */
import { api } from "./api";

const FLAG = "lm.push"; // who turned alerts on here, as which device: nobody else is signed up by accident
type Here = { user: string; device: string; endpoint: string };
const here = (userId: string): Here | null => {
  try { const h = JSON.parse(localStorage.getItem(FLAG) ?? "null") as Here | null; return h?.user === userId ? h : null; } catch { return null; }
};
/** This browser's entry in the person's device list. */
export const thisDevice = (userId: string) => here(userId)?.device ?? null;
type InstallEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> };
let install: InstallEvent | null = null;
const listeners = new Set<() => void>();
if (typeof window !== "undefined") {
  const set = (e: InstallEvent | null) => { install = e; listeners.forEach((l) => l()); };
  window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); set(e as InstallEvent); });
  window.addEventListener("appinstalled", () => set(null));
}
export const onInstallChange = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export const canInstall = () => !!install;
export async function installApp() { const e = install; install = null; await e?.prompt(); listeners.forEach((l) => l()); }

const isApple = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const isInstalled = () => matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;
export type PushState = "on" | "off" | "blocked" | "iphone-install" | "unsupported";

export async function pushState(userId: string): Promise<PushState> {
  if (isApple() && !isInstalled()) return "iphone-install";
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) return "unsupported";
  if (Notification.permission === "denied") return "blocked";
  return here(userId) && (await current()) ? "on" : "off";
}
const current = async () => (await navigator.serviceWorker.getRegistration("/"))?.pushManager.getSubscription() ?? null;

function deviceLabel() {
  const u = navigator.userAgent;
  const browser = /Edg/.test(u) ? "Edge" : /SamsungBrowser/.test(u) ? "Samsung Internet" : /Firefox|FxiOS/.test(u) ? "Firefox" : /Chrome|CriOS/.test(u) ? "Chrome" : /Safari/.test(u) ? "Safari" : "Browser";
  const os = isApple() ? (/iPad|MacIntel/.test(u + navigator.platform) ? "iPad" : "iPhone") : /Android/.test(u) ? "Android" : /Windows/.test(u) ? "Windows" : /Mac/.test(u) ? "Mac" : /Linux/.test(u) ? "Linux" : "this device";
  return `${browser} on ${os}`;
}
const send = async (userId: string, s: PushSubscription) => {
  const k = s.toJSON().keys ?? {};
  const { id } = await api<{ id: string }>("/tenant/push/devices", { method: "POST", body: { endpoint: s.endpoint, p256dh: k.p256dh, auth: k.auth, label: deviceLabel() } });
  localStorage.setItem(FLAG, JSON.stringify({ user: userId, device: id, endpoint: s.endpoint } satisfies Here));
};
const b64 = (b: ArrayBuffer | null | undefined) => (b ? btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "") : "");

async function subscribe(publicKey: string): Promise<PushSubscription> {
  const reg = await navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" });
  await navigator.serviceWorker.ready;
  const old = await reg.pushManager.getSubscription();
  if (old && b64(old.options.applicationServerKey) === publicKey) return old;
  await old?.unsubscribe(); // made for another server key
  return reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: publicKey });
}

/** Call from a button press: browsers only ask for permission then. */
export async function turnOn(userId: string, publicKey: string): Promise<void> {
  if ((await Notification.requestPermission()) !== "granted") throw new Error("Notifications are not allowed for this site yet. Allow them in your browser, then try again.");
  await current().then((s) => s?.unsubscribe()).catch(() => {}); // always a fresh address: the old one may have expired
  const sub = await subscribe(publicKey).catch(() => { throw new Error("This browser could not reach its notification service. Check the internet connection and try again."); });
  await send(userId, sub);
}

/** Stops alerts in this browser. Never blocks signing out. */
export async function turnOffHere() {
  localStorage.removeItem(FLAG);
  if (!("serviceWorker" in navigator)) return;
  await Promise.race([current().then((s) => s?.unsubscribe()).catch(() => {}), new Promise((r) => setTimeout(r, 1500))]);
}

/** After signing in again on a device where this person had alerts on: ties it to the new sign-in and picks up a changed
 * address. When the person removed this device from another one, it stays off. */
export async function keepAlertsOn(userId: string) {
  try {
    if ((await pushState(userId)) !== "on") return;
    const { publicKey, devices } = await api<{ publicKey: string; devices: { id: string }[] }>("/tenant/push");
    const h = here(userId)!, sub = await subscribe(publicKey);
    if (sub.endpoint === h.endpoint && !devices.some((d) => d.id === h.device)) await turnOffHere();
    else await send(userId, sub);
  } catch { /* the settings page shows the state; opening the app must not fail because of this */ }
}
