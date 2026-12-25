"""Rule engine: turns tracked detections and tamper analysis into rule triggers.

For every rule the engine checks whether its condition currently holds, for example "a person is
inside the Loading bay zone". A trigger is raised only when the condition has held continuously
for the rule's minimum duration, with short gaps from missed frames tolerated, and at least the
cooldown has passed since the rule last triggered. The API then groups triggers into alerts.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime

from .geometry import point_in_polygon
from .labels import DEFAULT_CLASSES
from .schedule import is_active
from .tamper import MESSAGES as TAMPER_MESSAGES, TamperResult
from .tracker import Track

OBJECT_TYPES = {"person", "vehicle", "object", "intrusion", "loitering"}
TAMPER_TYPES = {"tamper": {"covered", "defocused", "moved"}, "obstruction": {"obstructed"}}
# Rule types this service can evaluate. Others (e.g. add-on modules whose models are not installed) are skipped.
SUPPORTED_TYPES = OBJECT_TYPES | set(TAMPER_TYPES)
NOUN = {"person": ("person", "people"), "car": ("car", "cars"), "truck": ("truck", "trucks"), "bus": ("bus", "buses"),
        "motorcycle": ("motorcycle", "motorcycles"), "bicycle": ("bicycle", "bicycles")}


@dataclass
class Rule:
    id: str
    name: str
    type: str
    classes: set[str]
    confidence: float
    min_duration: float
    cooldown: float
    schedule: dict | None = None
    zone_id: str | None = None
    zone_name: str | None = None
    zone: list[tuple[float, float]] | None = None
    dwell: float = 60.0
    min_box_area: float = 0.0005
    min_hits: int = 2

    @staticmethod
    def from_dict(d: dict) -> "Rule":
        t = d["type"]
        p = d.get("params") or {}
        zone = d.get("zone")
        return Rule(
            id=d["id"], name=d.get("name") or t, type=t,
            classes=set(d.get("classes") or DEFAULT_CLASSES.get(t, set())),
            confidence=float(d.get("confidence", 0.5)),
            min_duration=float(d.get("minDurationSec", 0)), cooldown=float(d.get("cooldownSec", 300)),
            schedule=d.get("schedule"),
            zone_id=zone["id"] if zone else None, zone_name=zone.get("name") if zone else None,
            zone=[(float(x), float(y)) for x, y in zone["polygon"]] if zone else None,
            dwell=float(p.get("dwellSec", 60)), min_box_area=float(p.get("minBoxArea", 0.0005)),
            min_hits=int(p.get("minHits", 2)),
        )


@dataclass
class Trigger:
    rule: Rule
    label: str
    confidence: float
    box: tuple[float, float, float, float] | None
    boxes: list[tuple[float, float, float, float]]
    track_id: int | None
    message: str
    count: int = 1


@dataclass
class _State:
    since: float | None = None
    last_true: float | None = None
    last_fired: float | None = None
    enter: dict[int, float] = field(default_factory=dict)  # loitering: track id -> time it entered


def _plural(label: str, n: int) -> str:
    one, many = NOUN.get(label, (label, label + "s"))
    return f"{n} {many}" if n > 1 else f"{'An' if one[0] in 'aeiou' else 'A'} {one}"


class CameraRules:
    def __init__(self, rules: list[Rule], exclude_zones: list[list[tuple[float, float]]] | None = None, sample_fps: float = 2.0):
        self.rules = rules
        self.exclude = exclude_zones or []
        self.gap = max(2.0, 2.5 / max(sample_fps, 0.1))
        self.state: dict[str, _State] = {r.id: _State() for r in rules}

    @property
    def needs_detector(self) -> bool:
        return any(r.type in OBJECT_TYPES for r in self.rules)

    @property
    def needs_tamper(self) -> bool:
        return any(r.type in TAMPER_TYPES for r in self.rules)

    def update_rules(self, rules: list[Rule], exclude_zones: list[list[tuple[float, float]]]) -> None:
        """Replaces the rules while keeping timing state of rules that still exist unchanged."""
        old = {r.id: r for r in self.rules}
        self.state = {r.id: (self.state[r.id] if r.id in self.state and old.get(r.id) == r else _State()) for r in rules}
        self.rules, self.exclude = rules, exclude_zones

    def _matches(self, r: Rule, tracks: list[Track]) -> list[Track]:
        out = []
        for t in tracks:
            d = t.det
            if d.label not in r.classes or d.confidence < r.confidence or d.area < r.min_box_area or t.hits < r.min_hits:
                continue
            a = d.anchor
            if any(point_in_polygon(a, z) for z in self.exclude):
                continue
            if r.zone is not None and not point_in_polygon(a, r.zone):
                continue
            out.append(t)
        return out

    def process(self, ts: float, now: datetime, tracks: list[Track], tamper: TamperResult | None) -> list[Trigger]:
        fired: list[Trigger] = []
        for r in self.rules:
            st = self.state[r.id]
            if not is_active(r.schedule, now):
                st.since, st.last_true = None, None
                st.enter.clear()
                continue

            trig: Trigger | None = None
            if r.type in OBJECT_TYPES:
                m = self._matches(r, tracks)
                if r.type == "loitering":
                    ids = {t.id for t in m}
                    for tid in list(st.enter):
                        if tid not in ids:
                            del st.enter[tid]
                    for t in m:
                        st.enter.setdefault(t.id, ts)
                    m = [t for t in m if ts - st.enter[t.id] >= r.dwell]
                if m:
                    best = max(m, key=lambda t: t.det.confidence)
                    label = best.det.label
                    where = f" in {r.zone_name}" if r.zone_name else ""
                    if r.type == "loitering":
                        msg = f"{_plural(label, 1)} has stayed{where} for {int(ts - st.enter[best.id])} s"
                    elif r.type == "intrusion":
                        msg = f"Intrusion: {_plural(label, len(m)).lower() if len(m) > 1 else _plural(label, 1).lower()} entered {r.zone_name or 'the restricted area'}"
                    else:
                        msg = f"{_plural(label, len(m))} detected{where}"
                    trig = Trigger(r, label, best.det.confidence, best.det.box, [t.det.box for t in m], best.id, msg, len(m))
            else:
                if tamper and tamper.condition in TAMPER_TYPES[r.type]:
                    trig = Trigger(r, tamper.condition, max(0.01, min(1.0, tamper.score)), None, [], None,
                                   TAMPER_MESSAGES[tamper.condition] + (f" ({tamper.detail})" if tamper.detail else ""))

            if trig is None:
                if st.since is not None and st.last_true is not None and ts - st.last_true > self.gap:
                    st.since = None
                continue
            if st.since is None or (st.last_true is not None and ts - st.last_true > self.gap):
                st.since = ts
            st.last_true = ts
            if ts - st.since >= r.min_duration and (st.last_fired is None or ts - st.last_fired >= r.cooldown):
                st.last_fired = ts
                fired.append(trig)
        return fired
