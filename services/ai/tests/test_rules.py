from datetime import datetime, timezone

from lensmon_ai.detector import Detection
from lensmon_ai.rules import CameraRules, Rule
from lensmon_ai.schedule import is_active
from lensmon_ai.tamper import TamperResult
from lensmon_ai.tracker import Tracker

NOW = datetime(2026, 12, 7, 12, 0, tzinfo=timezone.utc)  # a Monday, 17:30 in India
ZONE = {"id": "z1", "name": "Loading bay", "polygon": [[0.5, 0.0], [1.0, 0.0], [1.0, 1.0], [0.5, 1.0]]}


def person(x: float, conf: float = 0.9, label: str = "person") -> Detection:
    return Detection(label, conf, (x - 0.05, 0.4, x + 0.05, 0.8))


def rule(**kw) -> Rule:
    d = {"id": "r1", "name": "Test", "type": "person", "confidence": 0.5, "minDurationSec": 0, "cooldownSec": 60}
    d.update(kw)
    return Rule.from_dict(d)


def run(engine: CameraRules, frames: list[list[Detection]], fps: float = 2.0, start: float = 1000.0, tamper=None):
    """Feeds frames at fps through a tracker and engine; returns [(time, trigger)]."""
    tr = Tracker()
    out = []
    for i, dets in enumerate(frames):
        ts = start + i / fps
        for t in engine.process(ts, NOW, tr.update(dets, ts), tamper[i] if tamper else None, None, dets):
            out.append((ts, t))
    return out


def test_person_needs_two_sightings_then_fires_once_within_cooldown():
    e = CameraRules([rule()])
    fired = run(e, [[person(0.3)]] * 20)  # 10 s of a person standing still
    assert len(fired) == 1
    assert fired[0][0] == 1000.5  # second frame: single-frame flickers never fire
    assert fired[0][1].message == "A person detected"


def test_cooldown_allows_repeat_after_it_expires():
    e = CameraRules([rule(cooldownSec=5)])
    fired = run(e, [[person(0.3)]] * 30)  # 15 s
    assert [round(t - 1000, 1) for t, _ in fired] == [0.5, 5.5, 10.5]


def test_min_duration_requires_continuous_presence_with_small_gaps_tolerated():
    e = CameraRules([rule(minDurationSec=5)])
    frames = [[person(0.3)]] * 6 + [[]] * 2 + [[person(0.3)]] * 10  # 1 s gap is tolerated
    fired = run(e, frames)
    assert len(fired) == 1 and round(fired[0][0] - 1000, 1) == 5.5  # clock starts at the 2nd sighting

    e2 = CameraRules([rule(minDurationSec=5)])
    frames2 = [[person(0.3)]] * 6 + [[]] * 10 + [[person(0.3)]] * 6  # 5 s gap resets the clock
    assert run(e2, frames2) == []


def test_confidence_threshold_and_class_filter():
    assert run(CameraRules([rule(confidence=0.8)]), [[person(0.3, 0.6)]] * 10) == []
    assert run(CameraRules([rule(type="vehicle")]), [[person(0.3)]] * 10) == []
    fired = run(CameraRules([rule(type="vehicle")]), [[person(0.3, label="truck")]] * 4)
    assert fired and fired[0][1].message == "A truck detected"


def test_zone_uses_feet_position_and_exclude_zones_win():
    r = rule(type="intrusion", zone=ZONE)
    assert run(CameraRules([r]), [[person(0.3)]] * 6) == []          # outside the zone
    fired = run(CameraRules([r]), [[person(0.7), person(0.9)]] * 6)  # two people inside
    assert fired and fired[0][1].count == 2 and fired[0][1].message == "Intrusion: 2 people entered Loading bay"
    exclude = [[(0.6, 0.0), (0.8, 0.0), (0.8, 1.0), (0.6, 1.0)]]
    fired = run(CameraRules([r], exclude), [[person(0.7)]] * 6)
    assert fired == []


def test_loitering_measures_one_person_dwelling_in_zone():
    r = rule(type="loitering", zone=ZONE, params={"dwellSec": 10})
    frames = [[person(0.7)]] * 30  # 15 s
    fired = run(CameraRules([r]), frames)
    assert len(fired) == 1 and round(fired[0][0] - 1000, 1) == 10.5  # dwell counts from the 2nd sighting
    assert "stayed in Loading bay for 10 s" in fired[0][1].message
    # a person walking through (6 s inside) does not count
    assert run(CameraRules([r]), [[person(0.7)]] * 12 + [[]] * 10) == []


def test_schedule_gates_rules():
    night = {"tz": "Asia/Kolkata", "windows": [{"days": [1, 2, 3, 4, 5], "start": "22:00", "end": "06:00"}]}
    assert not is_active(night, NOW)                                                     # Mon 17:30 IST
    assert is_active(night, datetime(2026, 12, 7, 17, 0, tzinfo=timezone.utc))            # Mon 22:30 IST
    assert is_active(night, datetime(2026, 12, 7, 23, 0, tzinfo=timezone.utc))            # Tue 04:30 IST, Mon's window
    assert not is_active(night, datetime(2026, 12, 12, 23, 0, tzinfo=timezone.utc))       # Sun 04:30, Sat not listed
    assert is_active(None, NOW)
    assert run(CameraRules([rule(schedule=night)]), [[person(0.3)]] * 10) == []


def test_tamper_rule_fires_after_min_duration():
    r = rule(id="t", type="tamper", minDurationSec=3, cooldownSec=600)
    cov = TamperResult("covered", 1.0)
    fired = run(CameraRules([r]), [[]] * 10, tamper=[None, None] + [cov] * 8)
    assert len(fired) == 1 and round(fired[0][0] - 1000, 1) == 4.0
    assert fired[0][1].label == "covered" and "blacked out" in fired[0][1].message
    obstruction = rule(id="o", type="obstruction", minDurationSec=0)
    assert run(CameraRules([obstruction]), [[]] * 4, tamper=[cov] * 4) == []


def test_rule_update_keeps_state_only_for_unchanged_rules():
    e = CameraRules([rule(cooldownSec=600)])
    run(e, [[person(0.3)]] * 4)
    e.update_rules([rule(cooldownSec=600)], [])
    assert run(e, [[person(0.3)]] * 4, start=1010) == []          # same rule: still cooling down
    e.update_rules([rule(cooldownSec=600, confidence=0.4)], [])
    assert len(run(e, [[person(0.3)]] * 4, start=1020)) == 1       # edited rule: fresh state


def test_worker_skips_rule_types_it_cannot_evaluate():
    """Add-on module rules (no model installed here) are skipped, not a crash of the camera loop."""
    from lensmon_ai.worker import CameraWorker

    rules, _ = CameraWorker._parse({"rules": [
        {"id": "a", "type": "intrusion", "zone": {"id": "z", "name": "Bay", "polygon": [[0, 0], [1, 0], [1, 1]]}},
        {"id": "b", "type": "hand_hygiene", "params": {"minWashSec": 20}},
        {"id": "c", "type": "ppe", "params": {"ppeItems": ["mask"]}},
    ]})
    assert [r.id for r in rules] == ["a"]
