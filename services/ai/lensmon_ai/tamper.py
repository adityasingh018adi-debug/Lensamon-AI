"""Camera tamper and obstruction detection with classical image analysis (no learned model).

The analyser learns what the scene normally looks like (brightness, sharpness and where the edges
are) during a warm-up, then flags frames that differ in a way people usually cause:

* covered / blacked out: the picture is almost uniform (lens covered, cable cut to black, sprayed)
* defocused: sharpness collapses compared with normal (lens smeared or turned out of focus)
* moved: the edge structure no longer matches the learned scene (camera pointed elsewhere)
* obstructed: a large part of the picture lost its detail while the rest is normal

Lighting changes (lights switched on or off, day to night) change brightness but mostly keep
the edge structure, so they are not reported as "moved". Each condition must last for the rule's
minimum duration before an event is raised.
"""
from __future__ import annotations

from dataclasses import dataclass

import cv2
import numpy as np

W, H = 160, 88  # divisible by GRID
GRID = 4  # 4 x 4 cells for obstruction


@dataclass(frozen=True)
class TamperResult:
    condition: str | None  # covered | defocused | moved | obstructed | None
    score: float           # 0..1, how strongly the condition holds
    detail: str = ""


MESSAGES = {
    "covered": "Camera view is blacked out or covered",
    "defocused": "Camera image is out of focus or the lens is smeared",
    "moved": "Camera appears to have been moved or turned",
    "obstructed": "Part of the camera view is blocked",
}


def _features(frame_bgr: np.ndarray):
    g = cv2.cvtColor(cv2.resize(frame_bgr, (W, H), interpolation=cv2.INTER_AREA), cv2.COLOR_BGR2GRAY)
    edges = cv2.Canny(cv2.GaussianBlur(g, (3, 3), 0), 50, 150)
    ch, cw = H // GRID, W // GRID
    density = np.array([[edges[r * ch:(r + 1) * ch, c * cw:(c + 1) * cw].mean() / 255 for c in range(GRID)] for r in range(GRID)])
    lap = float(cv2.Laplacian(g, cv2.CV_64F).var())
    return g, edges, density, lap, float(g.mean()), float(g.std())


def _corr(x: np.ndarray, y: np.ndarray) -> float:
    x = x - x.mean(); y = y - y.mean()
    return float((x * y).sum() / (np.sqrt((x * x).sum() * (y * y).sum()) + 1e-9))


class TamperAnalyzer:
    def __init__(self, warmup_frames: int = 20, adapt: float = 0.02):
        self.warmup = warmup_frames
        self.adapt = adapt
        self.n = 0
        self.edges_ref: np.ndarray | None = None  # float edge map, averaged
        self.density_ref: np.ndarray | None = None
        self.lap_ref = 0.0

    @property
    def ready(self) -> bool:
        return self.n >= self.warmup

    def reset(self) -> None:
        self.__init__(self.warmup, self.adapt)

    def _learn(self, edges: np.ndarray, density: np.ndarray, lap: float, rate: float) -> None:
        e = edges.astype(np.float32) / 255
        if self.edges_ref is None:
            self.edges_ref, self.density_ref, self.lap_ref = e, density, lap
        else:
            self.edges_ref = (1 - rate) * self.edges_ref + rate * e
            self.density_ref = (1 - rate) * self.density_ref + rate * density
            self.lap_ref = (1 - rate) * self.lap_ref + rate * lap

    def analyse(self, frame_bgr: np.ndarray) -> TamperResult:
        g, edges, density, lap, mean, std = _features(frame_bgr)
        # Uniform picture: obvious regardless of what was learned.
        if std < 6 or mean < 10:
            return TamperResult("covered", 1.0 if std < 3 else 0.8, f"brightness {mean:.0f}, contrast {std:.1f}")
        if not self.ready:
            self.n += 1
            self._learn(edges, density, lap, 1 / self.n)
            return TamperResult(None, 0.0, "learning")

        assert self.edges_ref is not None and self.density_ref is not None
        # Structure similarity: correlation of (slightly blurred) edge maps. Robust to brightness
        # changes; drops sharply when the camera points somewhere else.
        cur = cv2.GaussianBlur(edges.astype(np.float32) / 255, (0, 0), 1.5)
        ref = cv2.GaussianBlur(self.edges_ref, (0, 0), 1.5)
        structure = _corr(cur, ref)

        if self.lap_ref > 30 and lap < 0.2 * self.lap_ref and structure < 0.6:
            return TamperResult("defocused", float(min(1.0, 1.2 - lap / self.lap_ref)), f"sharpness {lap:.0f} vs normal {self.lap_ref:.0f}")

        textured = self.density_ref > 0.02
        if textured.sum() >= 4:
            lost = (density < 0.3 * self.density_ref) & textured
            lost_frac = float(lost.sum()) / float(textured.sum())
            visible = textured & (density >= 0.7 * self.density_ref)  # cells that look normal
            if lost_frac >= 0.35 and visible.any():
                mask = np.kron(visible, np.ones((H // GRID, W // GRID))).astype(bool)
                if _corr(cur[mask], ref[mask]) >= 0.6:  # what is still visible is the usual scene
                    return TamperResult("obstructed", float(min(1.0, lost_frac)), f"{lost_frac:.0%} of the detailed area blocked")
        if structure < 0.45:
            return TamperResult("moved", float(min(1.0, 1 - structure)), f"scene similarity {structure:.2f}")

        # Normal frame: keep adapting slowly to gradual changes (lighting, seasons).
        self._learn(edges, density, lap, self.adapt)
        return TamperResult(None, 0.0)
