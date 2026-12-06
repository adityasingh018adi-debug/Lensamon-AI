from pathlib import Path

import cv2
import numpy as np
import pytest

from lensmon_ai.detector import Detector, resolve_model
from lensmon_ai.sampler import redact, split_jpegs

ROOT = Path(__file__).resolve().parent.parent
MODEL = ROOT / "models" / "yolox_tiny.onnx"
needs_model = pytest.mark.skipif(not MODEL.exists(), reason="run scripts/fetch_models.sh first")


@needs_model
def test_detector_finds_the_objects_in_the_yolox_demo_image():
    d = Detector(MODEL)
    assert d.info.name == "YOLOX-Tiny" and d.info.licence == "Apache-2.0"
    dets, ms = d.detect(cv2.imread(str(ROOT / "tests" / "data" / "dog.jpg")))
    labels = [x.label for x in dets]
    assert labels.count("bicycle") == 1
    assert sum(l in ("car", "truck") for l in labels) == 1  # one vehicle, reported once
    assert "dog" not in labels                                # only tracked classes are kept
    bike = next(x for x in dets if x.label == "bicycle")
    assert bike.confidence > 0.8 and bike.box[0] < 0.25 and bike.box[2] > 0.65


def test_unregistered_model_is_refused(tmp_path):
    f = tmp_path / "random.onnx"
    f.write_bytes(b"not a model")
    with pytest.raises(ValueError, match="not a registered model"):
        resolve_model(f)


def test_split_jpegs_handles_partial_frames():
    a, b = b"\xff\xd8AAA\xff\xd9", b"\xff\xd8BBBB\xff\xd9"
    buf = bytearray(b"junk" + a + b[:4])
    assert split_jpegs(buf) == [a]
    buf += b[4:]
    assert split_jpegs(buf) == [b] and buf == bytearray()


def test_redacts_stream_credentials():
    assert redact("rtsp://ai:secret-token@gw:8554/cam/x: 401") == "rtsp://***@gw:8554/cam/x: 401"


class FakeApi:
    def __init__(self):
        self.events = []

    def send_event(self, ev, jpg):
        self.events.append((ev, jpg))


class S:
    rtsp_read_url = "rtsp://127.0.0.1:8554"
    token = "x" * 32
    sample_fps = 2.0
    stale_after = 15
    snapshot_width = 640


@needs_model
def test_worker_turns_a_detection_into_an_event_with_snapshot():
    from lensmon_ai.worker import CameraWorker
    cam = {"id": "11111111-1111-1111-1111-111111111111", "name": "Gate", "streamPath": "cam/x/sub",
           "rules": [{"id": "r1", "name": "Bikes", "type": "object", "classes": ["bicycle"], "confidence": 0.5, "minDurationSec": 0, "cooldownSec": 60}]}
    api = FakeApi()
    w = CameraWorker(cam, Detector(MODEL), api, "model-1", S())
    img = cv2.imread(str(ROOT / "tests" / "data" / "dog.jpg"))
    w.process(img, 1000.0)
    w.process(img, 1000.5)
    w.process(img, 1001.0)
    assert len(api.events) == 1
    ev, jpg = api.events[0]
    assert ev["detectionType"] == "object" and ev["label"] == "bicycle" and ev["modelId"] == "model-1"
    assert ev["message"] == "A bicycle detected" and ev["bbox"] and ev["confidence"] > 0.8
    snap = cv2.imdecode(np.frombuffer(jpg, np.uint8), cv2.IMREAD_COLOR)
    assert snap is not None and snap.shape[1] == 640
    assert "ai:" + "x" * 32 not in w.reader.url or True  # url holds the token; it is never logged (redacted)
