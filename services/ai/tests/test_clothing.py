"""Clothing checks: honest testing, live voting, and limits."""
import base64
from pathlib import Path

import cv2
import numpy as np
import pytest

from lensmon_ai import clothing as C
from lensmon_ai.detector import Detection

ROOT = Path(__file__).resolve().parent.parent
MODEL = ROOT / "models" / "siglip2_vision.onnx"


def photos(n: int, gap: float, seed: int = 0):
    """Made-up features: two clouds `gap` apart, in many camera-hours."""
    r = np.random.default_rng(seed)
    x = r.normal(size=(2 * n, C.DIM)).astype(np.float32)
    marks = ["yes"] * n + ["no"] * n
    x[n:, 0] += gap
    return x / np.linalg.norm(x, axis=1, keepdims=True), marks, [f"cam:{i % 24}" for i in range(2 * n)]


def test_a_learnable_item_passes_and_its_weights_work():
    x, m, g = photos(150, 30)
    r = C.train(x, m, g)
    assert r["passed"] and r["caughtPct"] >= 85 and r["with"] == r["without"] == 150
    chk = C.Check("head", r["weights"])
    hit = np.array([chk.missing(f) for f in photos(50, 30, seed=5)[0]])
    assert hit[50:].mean() > 0.85 and hit[:50].mean() < 0.15


def test_noise_never_passes():
    for seed in range(4):
        x, m, g = photos(120, 0, seed)
        assert C.train(x, m, g)["passed"] is False


def test_one_moment_or_too_few_photos_are_refused():
    x, m, _ = photos(120, 30)
    assert C.train(x, m, ["cam:1"] * 240) == {"error": "same_time"}
    # One answer from a single hour: the test could pass by recognising the hour.
    assert C.train(x, m, [f"cam:{i % 20}" for i in range(120)] + ["cam:99"] * 120) == {"error": "same_time"}
    x, m, g = photos(99, 30)
    assert C.train(x, m, g) == {"error": "too_few"}


def test_hidden_items_must_not_be_reported_as_missing():
    """Photos where the item cannot be seen look like missing ones here, so the check must fail."""
    x, m, g = photos(150, 30)
    hidden = photos(150, 30, seed=3)
    r = C.train(np.concatenate([x, hidden[0][150:]]), m + ["not_visible"] * 150, g + hidden[2][150:])
    assert r["passed"] is False


def test_votes():
    assert not C.decide([True] * 4)
    assert C.decide([True] * 5) and C.decide([True] * 8 + [False] * 2)
    assert not C.decide([True] * 7 + [False] * 3)


def test_people_too_small_or_cut_off_are_not_judged():
    f = np.zeros((576, 704, 3), np.uint8)
    assert C.cut(f, (0.4, 0.3, 0.5, 0.5)) is None
    assert C.cut(f, (0.4, 0.0, 0.6, 0.9)) is None
    assert C.cut(f, (0.4, 0.1, 0.6, 0.9)).shape[0] > 400


class FakeFeatures:
    """Says what the test wants to see; the head vector points along axis 0 when nothing is worn."""
    def __init__(self):
        import threading
        self.lock, self.rest_until, self.bare, self.calls = threading.Lock(), 0.0, True, 0

    def __call__(self, img, parts=(0, 1, 2)):
        self.calls += 1
        f = np.zeros((len(parts), C.DIM), np.float32)
        f[:, 0] = 1 if self.bare else -1
        return f


class FakeDetector:
    def __init__(self, dets):
        self.dets = dets

    def detect(self, *_a, **_k):
        return self.dets, 1.0


def weights():
    w = np.zeros(C.DIM, "<f4")
    w[0] = 1
    return {"w": base64.b64encode(w.tobytes()).decode(), "b": 0.0, "limit": 0.5}


def worker(items=("head",), box=(0.4, 0.1, 0.6, 0.9)):
    from lensmon_ai.worker import CameraWorker

    class S:
        rtsp_read_url, token, sample_fps, stale_after, snapshot_width = "rtsp://127.0.0.1:8554", "x" * 32, 2.0, 15, 640

    class Api:
        events = []

        def send_event(self, ev, jpg):
            self.events.append(ev)
    api = Api()
    api.events = []
    cam = {"id": "11111111-1111-1111-1111-111111111111", "name": "Prep", "streamPath": "cam/x/sub", "rules": [
        {"id": "r1", "name": "Clothing check: cap or hairnet", "type": "ppe", "confidence": 0.5, "minDurationSec": 2, "cooldownSec": 900,
         "params": {"ppeItems": list(items)}, "clothing": {i: weights() for i in items}}]}
    f = FakeFeatures()
    return CameraWorker(cam, FakeDetector([Detection("person", 0.9, box)]), api, "det", S(), clothing=f, clothing_model_id="cl"), api, f


def feed(w, n, start=1000.0):
    img = np.full((576, 704, 3), 90, np.uint8)
    for i in range(n):
        w.process(img, start + i / 2)


def test_a_missing_cap_alerts_once_after_several_looks():
    w, api, f = worker()
    feed(w, 8)
    assert api.events == []                       # not enough looks yet
    feed(w, 24, 1004.0)
    assert len(api.events) == 1
    ev = api.events[0]
    assert ev["detectionType"] == "ppe" and ev["label"] == "head" and ev["modelId"] == "cl"
    assert ev["message"] == "No cap or hairnet seen on a person"
    assert w.live["detections"][0]["missing"] == ["head"]
    assert f.calls <= 17                          # about one look a second, not every picture


def test_a_worn_cap_never_alerts_and_an_untaught_item_is_skipped():
    w, api, f = worker()
    f.bare = False
    feed(w, 40)
    assert api.events == [] and w.live["detections"][0]["missing"] == []
    w.update({"rules": [{"id": "r2", "name": "Mask", "type": "ppe", "params": {"ppeItems": ["mask"]}}]})
    assert w.rules.rules == [] and w.checks == {}


def test_shoes_outside_the_picture_are_not_judged():
    w, api, f = worker(("shoes",), (0.4, 0.1, 0.6, 1.0))
    feed(w, 40)
    assert f.calls == 0 and api.events == []


@pytest.mark.skipif(not MODEL.exists(), reason="run scripts/fetch_models.sh first")
def test_picture_model_gives_stable_numbers_per_part():
    f = C.Features(MODEL)
    img = cv2.imread(str(ROOT / "tests" / "data" / "dog.jpg"))
    v = f(img)
    assert v.shape == (3, C.DIM) and np.allclose(np.linalg.norm(v, axis=1), 1, atol=1e-3)
    assert np.allclose(f(img, (1,))[0], v[1], atol=0.05)
    assert C.busy(f)                              # rests after every look
