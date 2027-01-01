"""Rule engine: turns tracked detections and tamper analysis into rule triggers.

For every rule the engine checks whether its condition currently holds, for example "a person is
inside the Loading bay zone". A trigger is raised only when the condition has held continuously
for the rule's minimum duration, with short gaps from missed frames tolerated, and at least the
cooldown has passed since the rule last triggered. The API then groups triggers into alerts.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime

from .area import AreaResult
from .detector import Detection
from .geometry import point_in_polygon
from .labels import DEFAULT_CLASSES
from .schedule import is_active
from .tamper import MESSAGES as TAMPER_MESSAGES, TamperResult
from .tracker import Track

COUNT_TYPE = "people_count"
CLOTHING_TYPE = "ppe"
OBJECT_TYPES = {"person", "vehicle", "object", "intrusion", "loitering", COUNT_TYPE, CLOTHING_TYPE}
NOT_SEEN = {"head": "cap or hairnet", "uniform": "uniform", "shoes": "kitchen shoes", "mask": "mask", "gloves": "gloves"}
ABSENT_CONF = 0.35  # "nobody there" counts even people the detector is less sure about
TAMPER_TYPES = {"tamper": {"covered", "defocused", "moved"}, "obstruction": {"obstructed"}}
# Rule types this service can evaluate. Others (e.g. add-on modules whose models are not installed) are skipped.
AREA_TYPE = "area_check"
SUPPORTED_TYPES = OBJECT_TYPES | set(TAMPER_TYPES) | {AREA_TYPE}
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
    mode: str = "items"           # area_check: "items" (keep clear) or "clean"
    min_changed: float = 0.1      # area_check: share of the area that must look different
    count_mode: str = "above"     # people_count: alert "above" or "below" this many people
    people: int = 0
    items: tuple[str, ...] = ()   # ppe: clothing items that must be worn
    clothing: dict = field(default_factory=dict)  # ppe: item -> this company's classifier
    reference: str | None = None  # area_check: version of the approved photo, None when not taken yet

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
            mode=str(p.get("mode", "items")), min_changed=float(p.get("minChangedPct", 10)) / 100,
            count_mode=str(p.get("countMode", "above")), people=int(p.get("people", 0)),
            items=tuple(i for i in p.get("ppeItems", []) if i in (d.get("clothing") or {})), clothing=d.get("clothing") or {},
            reference=d.get("reference"),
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


def _span(sec: float) -> str:
    return f"{int(sec)} s" if sec < 60 else f"{int(sec // 60)} min"


class CameraRules:
    def __init__(self, rules: list[Rule], exclude_zones: list[list[tuple[float, float]]] | None = None, sample_fps: float = 2.0):
        self.rules = rules
        self.exclude = exclude_zones or []
        self.gap = max(2.0, 2.5 / max(sample_fps, 0.1))
        self.state: dict[str, _State] = {r.id: _State() for r in rules}
        self.counts: dict[str, int] = {}  # people_count rules: people seen in the newest frame
        self.holding: set[str] = set()  # rules whose condition held in the newest frame (live view)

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

    def matching(self, r: Rule, tracks: list[Track]) -> list[Track]:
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

    def _people(self, r: Rule, dets: list[Detection]) -> list[Detection]:
        """People in the area. Feet are often hidden behind a counter, so the middle of the body counts too."""
        conf = min(r.confidence, ABSENT_CONF) if r.count_mode == "below" else r.confidence
        out = []
        for d in dets:
            if d.label not in r.classes or d.confidence < conf or d.area < r.min_box_area:
                continue
            if any(point_in_polygon(d.anchor, z) for z in self.exclude):
                continue
            mid = ((d.box[0] + d.box[2]) / 2, (d.box[1] + d.box[3]) / 2)
            if r.zone is None or point_in_polygon(d.anchor, r.zone) or point_in_polygon(mid, r.zone):
                out.append(d)
        return out

    def _count(self, r: Rule, dets: list[Detection], lasted: float) -> Trigger | None:
        seen = self._people(r, dets)
        n = self.counts[r.id] = len(seen)
        where = r.zone_name or "this camera"
        if r.count_mode == "below":
            if n >= r.people:
                return None
            msg = f"No one seen at {where} for {_span(lasted)}" if n == 0 else f"Only {n} {'person' if n == 1 else 'people'} seen at {where} for {_span(lasted)}, {r.people} needed"
            return Trigger(r, "people_low", 1.0, None, [d.box for d in seen], None, msg, n)
        if n <= r.people:
            return None
        best = max(seen, key=lambda d: d.confidence)
        what = f"{n} {'person' if n == 1 else 'people'}"
        msg = f"Someone has been at {where} for {_span(lasted)}" if r.people == 0 else f"{what} at {where} for {_span(lasted)}, more than {r.people}"
        return Trigger(r, "people_long" if r.people == 0 else "people_many", best.confidence, best.box, [d.box for d in seen], None, msg, n)

    def process(self, ts: float, now: datetime, tracks: list[Track], tamper: TamperResult | None,
                areas: dict[str, AreaResult] | None = None, dets: list[Detection] | None = None) -> list[Trigger]:
        fired: list[Trigger] = []
        holding: set[str] = set()
        self.counts = {}
        for r in self.rules:
            st = self.state[r.id]
            if not is_active(r.schedule, now):
                st.since, st.last_true = None, None
                st.enter.clear()
                continue

            trig: Trigger | None = None
            absent = r.type == COUNT_TYPE and r.count_mode == "below"
            # A long condition survives a few missed frames; "nobody there" ends at the first person seen.
            gap = self.gap if r.type not in OBJECT_TYPES or absent else max(self.gap, min(10.0, r.min_duration * 0.1))
            if r.type == COUNT_TYPE:
                trig = self._count(r, dets if dets is not None else [t.det for t in tracks], ts - st.since if st.since is not None else 0)
                if trig is None and absent:
                    st.since = st.last_true = None
                    continue
            elif r.type in OBJECT_TYPES:
                m = self.matching(r, tracks)
                if r.type == "loitering":
                    ids = {t.id for t in m}
                    for tid in list(st.enter):
                        if tid not in ids:
                            del st.enter[tid]
                    for t in m:
                        st.enter.setdefault(t.id, ts)
                    m = [t for t in m if ts - st.enter[t.id] >= r.dwell]
                elif r.type == CLOTHING_TYPE:
                    m = [t for t in m if t.missing.intersection(r.items)]
                if m:
                    best = max(m, key=lambda t: t.det.confidence)
                    label = best.det.label
                    where = f" in {r.zone_name}" if r.zone_name else ""
                    if r.type == CLOTHING_TYPE:
                        gone = [i for i in r.items if i in best.missing]
                        label = gone[0]
                        msg = f"No {' and no '.join(NOT_SEEN[i] for i in gone)} seen on a person{where}"
                    elif r.type == "loitering":
                        msg = f"{_plural(label, 1)} has stayed{where} for {int(ts - st.enter[best.id])} s"
                    elif r.type == "intrusion":
                        msg = f"Intrusion: {_plural(label, len(m)).lower() if len(m) > 1 else _plural(label, 1).lower()} entered {r.zone_name or 'the restricted area'}"
                    else:
                        msg = f"{_plural(label, len(m))} detected{where}"
                    trig = Trigger(r, label, best.det.confidence, best.det.box, [t.det.box for t in m], best.id, msg, len(m))
            elif r.type == AREA_TYPE:
                a = (areas or {}).get(r.id)
                if a and a.state == "changed" and a.changed >= r.min_changed:
                    what = "does not look like the clean photo" if r.mode == "clean" else "is not clear: something looks different from the approved photo"
                    trig = Trigger(r, "area_changed", max(0.01, min(1.0, a.changed)), a.boxes[0], list(a.boxes), None,
                                   f"{r.zone_name or 'The area'} {what} (about {round(a.changed * 100)}% of it). Please check.")
            else:
                if tamper and tamper.condition in TAMPER_TYPES[r.type]:
                    trig = Trigger(r, tamper.condition, max(0.01, min(1.0, tamper.score)), None, [], None,
                                   TAMPER_MESSAGES[tamper.condition] + (f" ({tamper.detail})" if tamper.detail else ""))

            if trig is None:
                if st.since is not None and st.last_true is not None and ts - st.last_true > gap:
                    st.since = None
                continue
            if st.since is None or (st.last_true is not None and ts - st.last_true > gap):
                st.since = ts
            st.last_true = ts
            if r.type != COUNT_TYPE or ts - st.since >= r.min_duration:
                holding.add(r.id)
            if ts - st.since >= r.min_duration and (st.last_fired is None or ts - st.last_fired >= r.cooldown):
                st.last_fired = ts
                fired.append(trig)
        self.holding = holding
        return fired
