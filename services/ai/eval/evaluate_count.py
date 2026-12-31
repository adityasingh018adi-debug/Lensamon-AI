"""Measures how well people-count rules (queue, unattended station) see people on labelled images.

    python eval/evaluate_count.py --images DIR --labels DIR [--models yolox_tiny]

Labels are in the YOLO text format (see evaluate.py). Whole pictures are used, one frame each; a rule
also needs its condition to last for the time the customer set, so single misses matter less in use.
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

import cv2

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
sys.path.insert(0, str(Path(__file__).resolve().parent))
from evaluate import ROOT, load_labels  # noqa: E402
from lensmon_ai.detector import Detector  # noqa: E402
from lensmon_ai.rules import ABSENT_CONF  # noqa: E402


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--images", type=Path, required=True)
    ap.add_argument("--labels", type=Path, required=True)
    ap.add_argument("--models", nargs="+", default=["yolox_tiny"])
    a = ap.parse_args()
    for m in a.models:
        det = Detector(ROOT / "models" / f"{m}.onnx")
        rows = []
        for p in sorted(a.images.iterdir()):
            img = cv2.imread(str(p))
            if img is None:
                continue
            # Same smallest size as rules use, and the same "is anyone there" level.
            real = [b for g, b in load_labels(a.labels / f"{p.stem}.txt") if g == "person" and (b[2] - b[0]) * (b[3] - b[1]) >= 0.01]
            seen, _ = det.detect(img, min_conf=0.2)
            people = [d for d in seen if d.label == "person" and d.area >= 0.01]
            rows.append((len(real), sum(d.confidence >= ABSENT_CONF for d in people), sum(d.confidence >= 0.5 for d in people)))
        there, empty = [r for r in rows if r[0]], [r for r in rows if not r[0]]
        crowd = [r for r in rows if r[0] >= 4]
        print(f"{m}: {len(rows)} pictures")
        print(f"  someone there, seen as nobody: {sum(r[1] == 0 for r in there)}/{len(there)}")
        print(f"  nobody there, seen as someone: {sum(r[1] > 0 for r in empty)}/{len(empty)}")
        print(f"  4 or more people: counted fewer in {sum(r[2] < r[0] for r in crowd)}/{len(crowd)}, more in {sum(r[2] > r[0] for r in crowd)}/{len(crowd)};"
              f" average real {sum(r[0] for r in crowd) / max(1, len(crowd)):.1f}, counted {sum(r[2] for r in crowd) / max(1, len(crowd)):.1f}")


if __name__ == "__main__":
    main()
