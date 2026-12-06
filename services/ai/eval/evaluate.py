"""Measures detector precision and recall on a labelled image set.

Labels use the YOLO text format (one file per image: `class cx cy w h`, normalised, COCO class
ids), which CVAT, Label Studio and Roboflow can export. Frames extracted from site recordings work
the same way:   ffmpeg -i clip.mp4 -vf fps=1 frames/%05d.jpg

    python eval/evaluate.py --images DIR --labels DIR --models yolox_nano yolox_tiny yolox_s \
        --dataset-note "what the images are" --out report.md

Classes are scored the way rules use them: "person", and "vehicle" (car, motorcycle, bus, truck
merged, because a vehicle rule does not care which). A detection counts as correct when it overlaps an
unmatched labelled object of the same class with IoU >= 0.5.
"""
from __future__ import annotations

import argparse
import platform
import statistics
import sys
import time
from datetime import date
from pathlib import Path

import cv2
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from lensmon_ai.detector import Detector  # noqa: E402
from lensmon_ai.geometry import iou  # noqa: E402
from lensmon_ai.labels import COCO, VEHICLE  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
GROUPS = {"person": {"person"}, "vehicle": VEHICLE}
THRESHOLDS = (0.35, 0.5, 0.65)
SIZES = {"all": 0.0, "medium+ (≥1% of frame)": 0.01}


def group_of(label: str) -> str | None:
    return next((g for g, s in GROUPS.items() if label in s), None)


def load_labels(path: Path) -> list[tuple[str, tuple[float, float, float, float]]]:
    out = []
    if path.exists():
        for line in path.read_text().splitlines():
            parts = line.split()
            if len(parts) < 5:
                continue
            c, cx, cy, w, h = int(parts[0]), *map(float, parts[1:5])
            g = group_of(COCO[c]) if c < len(COCO) else None
            if g:
                out.append((g, (cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2)))
    return out


def score(gt, preds, thr: float, min_area: float):
    """Returns per-group (tp, fp, fn). Small objects below min_area are ignored on both sides."""
    area = lambda b: (b[2] - b[0]) * (b[3] - b[1])
    res = {}
    for g in GROUPS:
        gts = [b for gg, b in gt if gg == g]
        ign = [area(b) < min_area for b in gts]
        ps = sorted([(c, b) for gg, c, b in preds if gg == g and c >= thr], key=lambda x: -x[0])
        used = [False] * len(gts)
        tp = fp = 0
        for _, b in ps:
            best, bi = 0.5, -1
            for i, gb in enumerate(gts):
                if not used[i]:
                    v = iou(b, gb)
                    if v >= best:
                        best, bi = v, i
            if bi >= 0:
                used[bi] = True
                if not ign[bi]:
                    tp += 1
            elif area(b) >= min_area:
                fp += 1
        fn = sum(1 for i in range(len(gts)) if not used[i] and not ign[i])
        res[g] = (tp, fp, fn)
    return res


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--images", required=True, type=Path)
    ap.add_argument("--labels", required=True, type=Path)
    ap.add_argument("--models", nargs="+", default=["yolox_tiny"])
    ap.add_argument("--dataset-note", default="")
    ap.add_argument("--out", type=Path)
    a = ap.parse_args()

    images = sorted(p for p in a.images.iterdir() if p.suffix.lower() in (".jpg", ".jpeg", ".png"))
    gts = {p: load_labels(a.labels / (p.stem + ".txt")) for p in images}
    n_obj = {g: sum(1 for v in gts.values() for gg, _ in v if gg == g) for g in GROUPS}
    lines = [f"Images: **{len(images)}** · labelled people: **{n_obj['person']}** · labelled vehicles: **{n_obj['vehicle']}**", ""]

    for key in a.models:
        det = Detector(ROOT / "models" / f"{key}.onnx", score_floor=min(THRESHOLDS))
        preds, times = {}, []
        for p in images:
            img = cv2.imread(str(p))
            ds, ms = det.detect(img)
            times.append(ms)
            preds[p] = [(group_of(d.label), d.confidence, d.box) for d in ds if group_of(d.label)]
        i = det.info
        lines += [f"### {i.name} ({i.version}, {i.licence}, input {det.input_hw[0]}×{det.input_hw[1]})", "",
                  f"CPU inference: median **{statistics.median(times):.0f} ms**, p95 {np.percentile(times, 95):.0f} ms per image", "",
                  "| Objects | Class | Threshold | Precision | Recall | Correct | False alarms | Missed |", "|---|---|---|---|---|---|---|---|"]
        for size, min_area in SIZES.items():
            for g in GROUPS:
                for thr in THRESHOLDS:
                    tp = fp = fn = 0
                    for p in images:
                        t, f, n = score(gts[p], preds[p], thr, min_area)[g]
                        tp, fp, fn = tp + t, fp + f, fn + n
                    prec = f"{tp / (tp + fp):.1%}" if tp + fp else "—"
                    rec = f"{tp / (tp + fn):.1%}" if tp + fn else "—"
                    lines.append(f"| {size} | {g} | {thr} | {prec} | {rec} | {tp} | {fp} | {fn} |")
        lines.append("")

    head = [f"Run {date.today().isoformat()} on {platform.processor() or platform.machine()} ({platform.system()}), "
            f"Python {platform.python_version()}, ONNX Runtime CPU.", ""]
    if a.dataset_note:
        head += [f"**Dataset:** {a.dataset_note}", ""]
    text = "\n".join(head + lines)
    if a.out:
        a.out.write_text(text + "\n")
    print(text)


if __name__ == "__main__":
    t0 = time.time()
    main()
    print(f"\n(done in {time.time() - t0:.0f} s)", file=sys.stderr)
