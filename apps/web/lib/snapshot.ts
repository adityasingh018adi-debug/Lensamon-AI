/** The video the person is looking at, once it shows a picture. While full quality starts, two videos exist and one is hidden. */
export const visibleVideo = (box: HTMLElement | null) => [...(box?.querySelectorAll("video") ?? [])]
  .filter((v) => v.videoWidth > 0 && v.readyState >= 2 && getComputedStyle(v).visibility === "visible").sort((a, b) => b.videoWidth - a.videoWidth)[0];

/** Saves the picture on screen as a JPEG, with the camera name and time written under it. Nothing is sent to a server. */
export async function saveSnapshot(box: HTMLElement | null, camera: string): Promise<boolean> {
  const video = visibleVideo(box);
  if (!video) return false;
  const w = video.videoWidth, h = video.videoHeight, bar = Math.max(22, Math.round(w / 34)), now = new Date();
  const canvas = document.createElement("canvas");
  canvas.width = w; canvas.height = h + bar;
  const g = canvas.getContext("2d")!;
  g.fillStyle = "#080d18"; g.fillRect(0, 0, w, h + bar);
  g.drawImage(video, 0, 0, w, h);
  g.fillStyle = "#f5f7fc"; g.textBaseline = "middle"; g.font = `600 ${Math.round(bar * 0.54)}px sans-serif`;
  const time = now.toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "medium" }), pad = bar * 0.4;
  g.textAlign = "right"; g.fillText(time, w - pad, h + bar / 2);
  g.textAlign = "left"; g.fillText(camera, pad, h + bar / 2, w - g.measureText(time).width - pad * 4);
  const blob = await new Promise<Blob | null>((ok) => canvas.toBlob(ok, "image/jpeg", 0.92));
  if (!blob) return false;
  const p = (n: number) => String(n).padStart(2, "0");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `${camera.replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "") || "camera"}-${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}.jpg`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  return true;
}
