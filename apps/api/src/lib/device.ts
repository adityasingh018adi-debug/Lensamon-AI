/** "Chrome on Windows": enough for a person to recognise their own device. Version numbers are left out on purpose. */
export function deviceName(ua: string | null | undefined): string {
  const s = ua ?? "";
  const os = /iPhone/.test(s) ? "iPhone" : /iPad/.test(s) ? "iPad" : /Android/.test(s) ? "Android" : /Windows/.test(s) ? "Windows"
    : /Mac OS X/.test(s) ? "Mac" : /CrOS/.test(s) ? "Chromebook" : /Linux/.test(s) ? "Linux" : null;
  const app = /Edg/.test(s) ? "Edge" : /OPR\//.test(s) ? "Opera" : /SamsungBrowser/.test(s) ? "Samsung Internet" : /Firefox|FxiOS/.test(s) ? "Firefox"
    : /Chrome|CriOS/.test(s) ? "Chrome" : /Safari/.test(s) ? "Safari" : null;
  return app && os ? `${app} on ${os}` : app ?? os ?? "Unknown device";
}
