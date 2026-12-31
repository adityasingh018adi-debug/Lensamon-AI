"""Measures the area check (lensmon_ai/area.py) on pictures of real places.

  python eval/evaluate_area.py --scenes a.jpg b.mp4 … --items c.jpg d.jpg … [--threshold 0.08]

For every scene it takes areas and makes 60 s of samples with camera noise, JPEG blocks, 1-2 px shake and
brightness changes, once with nothing added (should be "clear") and once with a cut-out of another
picture placed on the area (should be "changed"). For a video it also checks real frames with people
moving, against a clear background, with nothing added. Placed items are synthetic: this does not
replace a check on the customer's own camera.
"""
from __future__ import annotations

import argparse
import sys
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import cv2
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from lensmon_ai.area import SAMPLES, AreaCheck, _grey  # noqa: E402


def capture(img, rng, gain, bias):
    x = img.astype(np.float32) * gain + bias + rng.normal(0, 5, img.shape)
    dx, dy = rng.integers(-1, 2, 2)
    x = cv2.warpAffine(np.clip(x, 0, 255).astype(np.uint8), np.float32([[1, 0, dx], [0, 1, dy]]), img.shape[1::-1], borderMode=cv2.BORDER_REPLICATE)
    return cv2.imdecode(cv2.imencode(".jpg", x, [cv2.IMWRITE_JPEG_QUALITY, 45])[1], 1)


def run(ref, frames, zone):
    a = AreaCheck(ref, zone)
    a.samples.extend(_grey(f, a.size) for f in frames)
    return a._compare()


def shadow(img, x, y, zw, zh):
    """A soft shadow over the right half of the area, 35% darker."""
    H, W = img.shape[:2]
    m = np.zeros((H, W), np.float32); m[int(y * H):int((y + zh) * H), int((x + zw / 2) * W):int((x + zw) * W)] = 1
    return (img * (1 - 0.35 * cv2.GaussianBlur(m, (0, 0), W / 60))[..., None]).astype(np.uint8)


def scene(job):
    sc, seed, o = job
    cv2.setNumThreads(1)
    rng = np.random.default_rng(seed)
    items = [cv2.imread(i) for i in o.items]
    clear: dict = {}; found: dict = {}
    video = sc.endswith((".mp4", ".avi"))
    if video:
        cap = cv2.VideoCapture(sc); fps = cap.get(5) or 25; n = int(cap.get(7))
        fr = []
        for t in np.linspace(0, n - 1, 60):
            cap.set(1, int(t)); ok, f = cap.read()
            if ok: fr.append(f)
        ref = np.median(np.stack(fr), 0).astype(np.uint8)
    else:
        ref = cv2.imread(sc)
    ref = cv2.resize(ref, (704, round(704 * ref.shape[0] / ref.shape[1])), interpolation=cv2.INTER_AREA)
    H, W = ref.shape[:2]
    for _ in range(o.rounds):
        zw, zh = rng.uniform(.2, .45, 2); x, y = rng.uniform(0, 1 - zw), rng.uniform(0, 1 - zh)
        zone = [(x, y), (x + zw, y), (x + zw, y + zh), (x, y + zh)]
        for light, (g, b) in {"same light": (1, 0), "darker": (.7, -5), "brighter": (1.25, 8)}.items():
            r = run(ref, [capture(ref, rng, g, b) for _ in range(SAMPLES)], zone)
            clear.setdefault(light, []).append(r.state == "changed" and r.changed >= o.threshold)
        r = run(ref, [capture(shadow(ref, x, y, zw, zh), rng, 1, 0) for _ in range(SAMPLES)], zone)
        clear.setdefault("soft shadow on half of it", []).append(r.state == "changed" and r.changed >= o.threshold)
        for _ in range(5 if video else 0):
            k = rng.integers(0, len(fr) - SAMPLES)
            r = run(ref, fr[k:k + SAMPLES], zone)
            clear.setdefault("real video, people moving", []).append(r.state == "changed" and r.changed >= o.threshold)
        for share in (.1, .2, .4):
            it = items[rng.integers(len(items))]
            iw, ih = max(8, int(W * zw * share ** .5)), max(8, int(H * zh * share ** .5))
            sx, sy = rng.integers(0, max(1, it.shape[1] - iw)), rng.integers(0, max(1, it.shape[0] - ih))
            patch = cv2.resize(it[sy:sy + ih, sx:sx + iw], (iw, ih))
            q = ref.copy()
            px, py = int(rng.uniform(x * W, (x + zw) * W - iw)), int(rng.uniform(y * H, (y + zh) * H - ih))
            m = np.zeros((ih, iw), np.uint8); cv2.ellipse(m, (iw // 2, ih // 2), (iw // 2, ih // 2), 0, 0, 360, 1, -1)
            roi = q[py:py + ih, px:px + iw]; roi[m > 0] = patch[m > 0]
            r = run(ref, [capture(q, rng, 1, 0) for _ in range(SAMPLES)], zone)
            found.setdefault(f"item covering {round(share * 78)}% of the area", []).append(r.state == "changed" and r.changed >= o.threshold)
    return clear, found


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--scenes", nargs="+", required=True); p.add_argument("--items", nargs="+", required=True)
    p.add_argument("--threshold", type=float, default=0.10); p.add_argument("--rounds", type=int, default=12)
    o = p.parse_args()
    clear: dict = {}; found: dict = {}
    with ProcessPoolExecutor(4) as pool:
        for part in pool.map(scene, [(sc, i, o) for i, sc in enumerate(o.scenes)]):
            for total, d in zip((clear, found), part):
                for key, v in d.items():
                    total.setdefault(key, []).extend(v)
    print(f"| Case (alert level {o.threshold:.0%}) | Areas | Reported as changed |\n|---|---|---|")
    for d, t in ((clear, "nothing added, "), (found, "")):
        for k, v in d.items():
            print(f"| {t}{k} | {len(v)} | {sum(v)} ({np.mean(v):.0%}) |")


if __name__ == "__main__":
    main()
