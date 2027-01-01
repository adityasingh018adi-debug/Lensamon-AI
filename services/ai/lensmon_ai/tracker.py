"""Small IoU tracker (greedy, two-pass like ByteTrack): keeps identities across sampled frames so
rules can measure how long one person stays and avoid counting the same person twice."""
from __future__ import annotations

from dataclasses import dataclass, field
from itertools import count

from .detector import Detection
from .geometry import iou


@dataclass
class Track:
    id: int
    label: str
    det: Detection
    first_seen: float
    last_seen: float
    hits: int = 1
    zone_enter: dict[str, float] = field(default_factory=dict)  # zone id -> time it entered
    votes: dict[str, list[bool]] = field(default_factory=dict)  # clothing item -> newest looks, True = missing
    missing: frozenset[str] = frozenset()  # clothing items judged missing
    looked_at: float = 0.0


class Tracker:
    def __init__(self, iou_threshold: float = 0.3, max_age_sec: float = 3.0, high_conf: float = 0.5):
        self.iou_threshold = iou_threshold
        self.max_age = max_age_sec
        self.high = high_conf
        self.tracks: list[Track] = []
        self._ids = count(1)

    def update(self, dets: list[Detection], ts: float) -> list[Track]:
        """Returns the tracks matched or created in this frame."""
        unmatched = list(self.tracks)
        current: list[Track] = []
        for group in ([d for d in dets if d.confidence >= self.high], [d for d in dets if d.confidence < self.high]):
            for d in group:
                best, best_iou = None, self.iou_threshold
                for t in unmatched:
                    if t.label != d.label:
                        continue
                    v = iou(t.det.box, d.box)
                    if v > best_iou:
                        best, best_iou = t, v
                if best is not None:
                    unmatched.remove(best)
                    best.det, best.last_seen, best.hits = d, ts, best.hits + 1
                    current.append(best)
                elif d.confidence >= self.high:
                    t = Track(next(self._ids), d.label, d, ts, ts)
                    self.tracks.append(t)
                    current.append(t)
        self.tracks = [t for t in self.tracks if ts - t.last_seen <= self.max_age]
        return current
