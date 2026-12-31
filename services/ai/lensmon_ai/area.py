"""Area check: does a marked area still look like the photo a person approved as "clear and clean"?

Classical image comparison (no learned model). It reports that an area looks different; it does not
know what the difference is, so it must never be described as recognising dirt or a kind of object.

* Frames are sampled every few seconds and combined with a per-pixel median, and people the detector
  found are left out, so somebody working or walking past does not count as a change.
* Overall brightness changes are removed first. When most of the picture outside the area also looks
  different (camera moved, lights off, night mode), the result is "cannot_compare", never "changed".
"""
from __future__ import annotations

import collections
from dataclasses import dataclass

import cv2
import numpy as np

Box = tuple[float, float, float, float]
WIDTH = 400          # both pictures are compared at this width
SAMPLE_SEC = 10.0    # one sample this often ...
SAMPLES = 6          # ... and the median of this many
MIN_SAMPLES = 3
CONTRAST = 60.0      # grey-level variance treated as camera noise
OFFSET = 32.0        # grey levels a plain surface must differ by
EDGE = 8.0           # edge pixels needed per square root of a changed patch's size
SIMILAR = 0.5        # local structure similarity below this counts as different


@dataclass(frozen=True)
class AreaResult:
    state: str                      # clear | changed | waiting | hidden | cannot_compare
    changed: float = 0.0            # share of the visible area that looks different, 0..1
    boxes: tuple[Box, ...] = ()     # where, largest first


WAITING = AreaResult("waiting")


def _grey(img: np.ndarray, size: tuple[int, int]) -> np.ndarray:
    small = cv2.resize(img, size, interpolation=cv2.INTER_AREA)
    if small.ndim == 3:
        small = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)
    return cv2.GaussianBlur(small.astype(np.float32), (3, 3), 0)


def _mask(size: tuple[int, int], poly: list[tuple[float, float]]) -> np.ndarray:
    m = np.zeros((size[1], size[0]), np.uint8)
    cv2.fillPoly(m, [np.array([[round(x * (size[0] - 1)), round(y * (size[1] - 1))] for x, y in poly], np.int32)], 1)
    return m.astype(bool)


def _similarity(a: np.ndarray, b: np.ndarray) -> np.ndarray:
    """Local contrast-and-structure similarity (the SSIM term without brightness)."""
    def f(x): return cv2.GaussianBlur(x, (0, 0), 2.5)
    ma, mb = f(a), f(b)
    return (2 * (f(a * b) - ma * mb) + CONTRAST) / (f(a * a) - ma * ma + f(b * b) - mb * mb + CONTRAST)


def difference(ref: np.ndarray, cur: np.ndarray, level_on: np.ndarray) -> np.ndarray:
    """Boolean map of pixels that look different. level_on: pixels used to match overall brightness."""
    a, b = ref[level_on], cur[level_on]
    if a.size < 500:
        a, b = ref.ravel(), cur.ravel()
    qa, qb = np.percentile(a, (20, 50, 80)), np.percentile(b, (20, 50, 80))
    gain = float(np.clip((qa[2] - qa[0] + 5) / (qb[2] - qb[0] + 5), 0.5, 2.0))
    blown = cv2.dilate(((cur >= 246) & (ref >= 170)).astype(np.uint8), np.ones((9, 9), np.uint8)) > 0  # white-out: detail lost to light, not to an item
    cur = (cur - qb[1]) * gain + qa[1]
    best = np.full(ref.shape, -1.0, np.float32)
    for dx, dy in ((0, 0), (2, 0), (-2, 0), (0, 2), (0, -2)):  # tolerate slight camera shake
        best = np.maximum(best, _similarity(ref, cv2.warpAffine(cur, np.float32([[1, 0, dx], [0, 1, dy]]), ref.shape[::-1], borderMode=cv2.BORDER_REPLICATE)))
    structure = ((best < SIMILAR) & ~blown).astype(np.uint8)
    # A plain item differs only in brightness inside, and has a sharp edge all round. A soft shadow does not,
    # so a brightness change counts only together with enough edge for its size.
    level = (np.abs(cv2.GaussianBlur(cur - ref, (0, 0), 2)) > OFFSET).astype(np.uint8) * ~blown
    n, lab = cv2.connectedComponents(cv2.dilate(level, np.ones((3, 3), np.uint8)) | structure)
    size, edge = np.bincount(lab.ravel(), minlength=n), np.bincount(lab[structure > 0], minlength=n)
    has_edge = edge >= EDGE * np.sqrt(size)
    has_edge[0] = False
    level = level * has_edge[lab]
    out = ((level | structure) > 0).astype(np.uint8)
    return cv2.morphologyEx(out, cv2.MORPH_OPEN, np.ones((3, 3), np.uint8)) > 0


class AreaCheck:
    def __init__(self, reference_bgr: np.ndarray, zone: list[tuple[float, float]]):
        h, w = reference_bgr.shape[:2]
        self.size = (WIDTH, max(60, round(WIDTH * h / w)))
        self.ref = _grey(reference_bgr, self.size)
        self.zone = _mask(self.size, zone)
        self.samples: collections.deque[np.ndarray] = collections.deque(maxlen=SAMPLES)
        self.last_at = 0.0
        self.result = WAITING

    def due(self, ts: float) -> bool:
        return ts - self.last_at >= SAMPLE_SEC

    def add(self, frame: np.ndarray, people: list[Box], ts: float) -> AreaResult:
        self.last_at = ts
        g = _grey(frame, self.size)
        for x1, y1, x2, y2 in people:
            px, py = 0.1 * (x2 - x1) + 0.01, 0.1 * (y2 - y1) + 0.01
            w, h = self.size
            g[max(0, int((y1 - py) * h)):int((y2 + py) * h) + 1, max(0, int((x1 - px) * w)):int((x2 + px) * w) + 1] = np.nan
        self.samples.append(g)
        self.result = self._compare() if len(self.samples) >= MIN_SAMPLES else WAITING
        return self.result

    def _compare(self) -> AreaResult:
        s = np.stack(self.samples)
        seen = (~np.isnan(s)).sum(0) >= 2
        visible = self.zone & seen
        if visible.sum() < 0.4 * self.zone.sum() or visible.sum() < 60:
            return AreaResult("hidden")
        cur = np.where(seen, np.nanmedian(np.where(seen, s, 0.0), axis=0), self.ref).astype(np.float32)
        outside = seen & ~self.zone
        diff = difference(self.ref, cur, outside) & seen
        if outside.sum() > 0.1 * seen.size and diff[outside].mean() > 0.45:
            return AreaResult("cannot_compare")
        inside = (diff & visible).astype(np.uint8)
        n, _, stats, _ = cv2.connectedComponentsWithStats(inside)
        keep = sorted((st for st in stats[1:] if st[4] >= max(12, 0.004 * visible.sum())), key=lambda st: -st[4])
        area = float(sum(st[4] for st in keep)) / float(visible.sum())
        if area > 0.9 and outside.sum() <= 0.1 * seen.size:
            return AreaResult("cannot_compare")
        w, h = self.size
        boxes = tuple((float(x / w), float(y / h), float((x + bw) / w), float((y + bh) / h)) for x, y, bw, bh, _ in keep[:8])
        return AreaResult("changed" if keep else "clear", area, boxes)
