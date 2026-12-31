import type { MetadataRoute } from "next";

const PAGES = ["", "/features", "/ai-monitoring", "/solutions", "/camera-compatibility", "/pricing", "/about", "/contact", "/register", "/privacy", "/terms"];

export default function sitemap(): MetadataRoute.Sitemap {
  return PAGES.map((p) => ({ url: `https://app.lensmonai.com${p}` }));
}
