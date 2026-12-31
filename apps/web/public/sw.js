/* Lensmon AI phone alerts. Shows messages and opens the right page. It stores no pages or data on the device. */
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

self.addEventListener("push", (e) => {
  let m = {};
  try { m = e.data.json(); } catch { /* a message we cannot read still has to show something */ }
  e.waitUntil(self.registration.showNotification(String(m.title || "Lensmon AI"), {
    body: String(m.body || "Open Lensmon to see what is new."), tag: String(m.tag || "lensmon"), data: { url: m.url },
    icon: "/icons/icon-192.png", badge: "/icons/badge-96.png",
  }));
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = String((e.notification.data && e.notification.data.url) || "");
  const target = new URL(/^\/app(\/|$)/.test(url) ? url : "/app", self.location.origin).href; // only pages of the app
  e.waitUntil((async () => {
    const open = (await self.clients.matchAll({ type: "window", includeUncontrolled: true })).find((c) => new URL(c.url).pathname.startsWith("/app"));
    if (open) { await open.focus(); if ("navigate" in open) { await open.navigate(target).catch(() => self.clients.openWindow(target)); return; } }
    await self.clients.openWindow(target);
  })());
});
