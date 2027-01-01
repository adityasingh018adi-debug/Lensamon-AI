"""Picture quality of a camera: is it good enough for AI, and if not, why?

Classical measurements on a small copy of the picture, no learned model. One picture can be unlucky
(a person right in front of the lens), so a problem counts only when most of the last minute shows it.
"""
from __future__ import annotations

from collections import deque
from dataclasses import dataclass
from statistics import median

import cv2
import numpy as np

from .tamper import TamperAnalyzer

EVERY_SEC = 10.0
WINDOW = 6                  # pictures, one minute
DARK_MEAN, BRIGHT_SHARE, BLUR, FLAT = 45, 0.25, 45.0, 20.0
MIN_FPS_SHARE = 0.5


@dataclass(frozen=True)
class Look:
    brightness: float       # 0..255
    dark: float             # share of nearly black picture
    bright: float           # share of burnt-out picture
    sharpness: float
    contrast: float
    mono: bool              # no colour: the camera is in its night (infrared) mode


def look(frame: np.ndarray) -> Look:
    h, w = frame.shape[:2]
    small = cv2.resize(frame, (640, max(2, round(640 * h / w))), interpolation=cv2.INTER_AREA if w > 640 else cv2.INTER_LINEAR)
    g = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)
    # The sharpest quarter of the picture: a plain wall is not blur, but if nothing at all is sharp, it is.
    lap = cv2.Laplacian(cv2.GaussianBlur(g, (3, 3), 0), cv2.CV_32F)
    gh, gw = g.shape[0] // 6, g.shape[1] // 8
    cells = sorted(float(lap[r * gh:(r + 1) * gh, c * gw:(c + 1) * gw].var()) for r in range(6) for c in range(8))
    sat = cv2.cvtColor(small, cv2.COLOR_BGR2HSV)[:, :, 1]
    return Look(float(g.mean()), float((g < 25).mean()), float((g > 245).mean()), float(np.mean(cells[-12:])), float(g.std()), bool(sat.mean() < 8))


def issues(q: Look) -> list[str]:
    out = []
    if q.brightness < 8 or q.contrast < max(2.5, 0.04 * q.brightness):
        return ["covered"]                                   # black or one flat colour: nothing else can be judged
    if q.brightness < DARK_MEAN:
        out.append("dark")
    if q.bright > BRIGHT_SHARE:
        out.append("overexposed")
    if q.contrast < FLAT and "dark" not in out:
        out.append("low_contrast")                           # steam, fog, dirty cover
    if q.sharpness < BLUR * min(1.0, q.contrast / 45) ** 2:  # a dim picture has weaker edges without being blurred
        out.append("blurry")
    return out


class QualityMonitor:
    def __init__(self, sample_fps: float):
        self.fps = sample_fps
        self.looks: deque[Look] = deque(maxlen=WINDOW)
        self.scene: deque[str | None] = deque(maxlen=WINDOW)
        self.heights: deque[float] = deque(maxlen=200)
        self.people = 0
        self.size = (0, 0)
        self.tamper = TamperAnalyzer(warmup_frames=12)
        self._next = 0.0
        self._moved = 0
        self._marks: deque[tuple[float, int, int]] = deque(maxlen=12)   # time, pictures received, stream restarts

    def add(self, frame: np.ndarray, ts: float, received: int, restarts: int) -> None:
        if ts < self._next:
            return
        self._next = ts + EVERY_SEC
        self.size = (frame.shape[1], frame.shape[0])
        self.looks.append(look(frame))
        c = self.tamper.analyse(frame).condition
        self._moved = self._moved + 1 if c == "moved" else 0
        if self._moved > 360:                                # an hour at the new place: this is the scene now
            self.tamper.reset()
            self._moved = 0
        self.scene.append(c)
        self._marks.append((ts, received, restarts))

    def person(self, height_px: float) -> None:
        self.heights.append(height_px)
        self.people += 1

    def report(self, now: float) -> dict | None:
        if len(self.looks) < 2 or now - self._next > 120:
            return None
        found = [x for x in ("dark", "overexposed", "low_contrast", "blurry", "covered")
                 if sum(x in issues(q) for q in self.looks) * 2 > len(self.looks)]
        for x in ("obstructed", "moved"):
            if "covered" not in found and sum(c == x for c in self.scene) * 2 > len(self.scene):
                found.append(x)
        (t0, n0, r0), (t1, n1, r1) = self._marks[0], self._marks[-1]
        share = min(1.0, (n1 - n0) / max(1.0, (t1 - t0) * self.fps)) if t1 - t0 >= 50 else None
        if (share is not None and share < MIN_FPS_SHARE) or r1 - r0 >= 2:
            found.append("unstable")
        m = lambda k: float(median(getattr(q, k) for q in self.looks))  # noqa: E731
        return {"width": self.size[0], "height": self.size[1], "brightness": round(m("brightness"), 1), "dark": round(m("dark"), 3),
                "bright": round(m("bright"), 3), "sharpness": round(m("sharpness"), 1), "contrast": round(m("contrast"), 1),
                "mono": sum(q.mono for q in self.looks) * 2 > len(self.looks), "frameShare": None if share is None else round(share, 2),
                "personPx": round(median(self.heights)) if len(self.heights) >= 10 else None, "issues": found}


def one_picture(frame: np.ndarray) -> dict:
    """For cameras without AI: a single photo. Obstruction, movement and stream problems need video over time."""
    q = look(frame)
    return {"width": frame.shape[1], "height": frame.shape[0], "brightness": round(q.brightness, 1), "dark": round(q.dark, 3), "bright": round(q.bright, 3),
            "sharpness": round(q.sharpness, 1), "contrast": round(q.contrast, 1), "mono": q.mono, "frameShare": None, "personPx": None, "issues": issues(q)}
