import type { MetadataRoute } from "next";

/** Lets people install Lensmon on a phone or computer. On iPhone this is also needed for alerts. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/app", name: "Lensmon AI", short_name: "Lensmon", description: "Camera alerts, food safety checks and tasks for your kitchens.",
    start_url: "/app", scope: "/", display: "standalone", background_color: "#111215", theme_color: "#111215", lang: "en-IN",
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
      { src: "/icons/maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
