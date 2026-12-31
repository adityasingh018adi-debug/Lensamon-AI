"""Area check: clear, changed, hidden and cannot-compare states, and the worker around it."""
from datetime import datetime, timezone
from pathlib import Path

import cv2
import numpy as np

from lensmon_ai.area import AreaCheck, AreaResult
from lensmon_ai.detector import Detection, detect_zoomed, zoom_boxes
from lensmon_ai.rules import CameraRules, Rule

DOG = cv2.imread(str(Path(__file__).parent / "data" / "dog.jpg"))
ZONE = [(0.3, 0.3), (0.7, 0.3), (0.7, 0.7), (0.3, 0.7)]
RNG = np.random.default_rng(1)


def noisy(img, gain=1.0):
    return np.clip(img * gain + RNG.normal(0, 5, img.shape), 0, 255).astype(np.uint8)


def after(frames, people=(), zone=ZONE):
    a = AreaCheck(DOG, zone)
    for i, f in enumerate(frames):
        a.add(f, list(people), (i + 1) * 10.0)
    return a.result


def with_item():
    img = DOG.copy()
    h, w = img.shape[:2]
    cv2.rectangle(img, (int(.45 * w), int(.45 * h)), (int(.65 * w), int(.65 * h)), (40, 90, 230), -1)
    return img


def test_same_place_is_clear_even_when_darker():
    assert after([noisy(DOG)] * 2).state == "waiting"
    assert after([noisy(DOG) for _ in range(4)]).state == "clear"
    assert after([noisy(DOG, 0.7) for _ in range(4)]).changed < 0.03


def test_item_left_in_the_area_is_found_where_it_is():
    r = after([noisy(with_item()) for _ in range(4)])
    assert r.state == "changed" and 0.15 < r.changed < 0.45
    x1, y1, x2, y2 = r.boxes[0]
    assert x1 < 0.5 < x2 and y1 < 0.5 < y2


def test_item_outside_the_area_or_passing_by_does_not_count():
    away = [(0.02, 0.02), (0.25, 0.02), (0.25, 0.25), (0.02, 0.25)]
    assert after([noisy(with_item()) for _ in range(4)], zone=away).changed < 0.03
    assert after([noisy(DOG), noisy(with_item()), noisy(DOG), noisy(DOG), noisy(with_item())]).changed < 0.05


def test_people_are_left_out_and_a_blocked_area_is_not_judged():
    assert after([noisy(with_item()) for _ in range(4)], [(0.44, 0.44, 0.66, 0.66)]).state == "clear"
    assert after([noisy(DOG) for _ in range(4)], [(0.2, 0.2, 0.8, 0.8)]).state == "hidden"


def test_moved_camera_cannot_be_compared():
    assert after([noisy(cv2.flip(DOG, 1)) for _ in range(4)]).state == "cannot_compare"


def rule(**kw):
    return Rule.from_dict({"id": "r", "name": "Machine", "type": "area_check", "minDurationSec": 20, "cooldownSec": 600, "reference": "v1",
                           "params": {"mode": "items", "minChangedPct": 10}, "zone": {"id": "z", "name": "Machine", "polygon": ZONE}, **kw})


def test_rule_waits_then_alerts_once_with_a_plain_message():
    rules = CameraRules([rule()])
    now = datetime(2026, 6, 1, tzinfo=timezone.utc)
    seen = []
    for i in range(80):
        seen += rules.process(i / 2, now, [], None, {"r": AreaResult("changed", 0.2, ((0.4, 0.4, 0.6, 0.6),))})
    assert len(seen) == 1 and rules.holding == {"r"} and seen[0].label == "area_changed"
    assert seen[0].message == "Machine is not clear: something looks different from the approved photo (about 20% of it). Please check."
    assert not CameraRules([rule(minDurationSec=0)]).process(1.0, now, [], None, {"r": AreaResult("changed", 0.05, ((0, 0, 1, 1),))})
    assert not CameraRules([rule(minDurationSec=0)]).process(1.0, now, [], None, {"r": AreaResult("cannot_compare")})


def test_zoom_boxes_only_for_small_zones():
    assert zoom_boxes([[(0, 0), (1, 0), (1, 1), (0, 1)]]) == []
    x1, y1, x2, y2 = zoom_boxes([ZONE])[0]
    assert x1 < 0.3 and y1 < 0.3 and x2 > 0.7 and y2 > 0.7


def test_zoom_adds_small_people_once_and_in_the_right_place():
    class Fake:
        def detect(self, img, min_conf):
            if img.shape[1] == 1000:
                return [Detection("person", 0.5, (0.4, 0.4, 0.5, 0.6))], 1.0
            return [Detection("person", 0.8, (0.3, 0.3, 0.5, 0.7)), Detection("person", 0.7, (0.6, 0.3, 0.8, 0.7)), Detection("person", 0.9, (0.0, 0.3, 0.2, 0.7))], 1.0
    dets, ms = detect_zoomed(Fake(), np.zeros((1000, 1000, 3), np.uint8), [(0.25, 0.25, 0.75, 0.75)], 0.3)
    assert ms == 2.0
    assert [d.confidence for d in dets] == [0.8, 0.7]  # the 0.5 one is the same person; the cut-off one is dropped
    assert np.allclose(dets[0].box, (0.4, 0.4, 0.5, 0.6))


def test_worker_fetches_the_photo_alerts_and_reports_live_state():
    from lensmon_ai.worker import CameraWorker

    class Api:
        events, calls = [], 0
        def reference(self, zone_id):
            Api.calls += 1
            return cv2.imencode(".jpg", DOG)[1].tobytes()
        def send_event(self, ev, jpg):
            self.events.append(ev)

    class NoPeople:
        def detect(self, img, min_conf=None):
            return [], 1.0

    class S:
        rtsp_read_url, token, sample_fps, stale_after, snapshot_width = "rtsp://127.0.0.1:1", "x" * 32, 2.0, 15, 640

    cam = {"id": "c", "name": "Kitchen", "streamPath": "p", "rules": [
        {"id": "r", "name": "Machine", "type": "area_check", "minDurationSec": 0, "cooldownSec": 600, "reference": None, "params": {}, "zone": {"id": "z", "name": "Machine", "polygon": ZONE}}]}
    w = CameraWorker(cam, NoPeople(), Api(), "m", S(), "cv", "area")
    w.process(DOG, 1000.0)
    assert w.live["zones"][0]["state"] == "no_photo" and Api.calls == 0
    cam["rules"][0]["reference"] = "v1"
    w.update(cam); w.update(cam)
    assert Api.calls == 1
    img = with_item()
    for i in range(5):
        w.process(img, 1010.0 + 10 * i)
    z = w.live["zones"][0]
    assert z["state"] == "changed" and z["holding"] and z["boxes"] and w.live["looksForPeople"] is False
    assert len(Api.events) == 1 and Api.events[0]["modelId"] == "area" and Api.events[0]["detectionType"] == "area_check"
