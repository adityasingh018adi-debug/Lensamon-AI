"""One analysis loop per camera: newest frame -> detector -> tracker -> rules -> events."""
from __future__ import annotations

import logging
import threading
import time
import uuid
from datetime import datetime, timezone
from urllib.parse import quote

import cv2
import numpy as np

from .annotate import snapshot
from .api_client import ApiClient
from .detector import Detector
from .rules import SUPPORTED_TYPES, CameraRules, Rule, Trigger
from .sampler import FrameReader
from .tamper import TamperAnalyzer
from .tracker import Tracker

log = logging.getLogger("lensmon.worker")
RELEARN_AFTER_SEC = 600  # adopt a new scene after it has looked "moved" this long


def stream_url(base: str, path: str, token: str) -> str:
    scheme, rest = base.split("://", 1)
    return f"{scheme}://ai:{quote(token, safe='')}@{rest}/{path}"


class CameraWorker:
    def __init__(self, cam: dict, detector: Detector, api: ApiClient, model_id: str | None, settings, cv_model_id: str | None = None):
        self.cam_id = cam["id"]
        self.name = cam.get("name", self.cam_id)
        self.detector, self.api, self.model_id, self.cv_model_id, self.s = detector, api, model_id, cv_model_id, settings
        self.stream_path = cam["streamPath"]
        self.rules = CameraRules(*self._parse(cam), sample_fps=settings.sample_fps)
        self.tracker = Tracker()
        self.tamper = TamperAnalyzer()
        self.reader = FrameReader(stream_url(settings.rtsp_read_url, self.stream_path, settings.token), settings.sample_fps, self.cam_id[:8])
        self.frames = 0
        self.reported_frames = 0
        self.events = 0
        self.infer_ms = 0.0
        self.started = time.time()
        self.error: str | None = None
        self._moved_since: float | None = None
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._run, name=f"cam-{self.cam_id[:8]}", daemon=True)

    @staticmethod
    def _parse(cam: dict):
        rules = []
        for r in cam.get("rules", []):
            if r.get("type") not in SUPPORTED_TYPES:
                # Never crash a camera loop on a rule type this service has no model for.
                log.warning("skipping rule %s: type %r is not supported by this AI service", r.get("id"), r.get("type"))
                continue
            rules.append(Rule.from_dict(r))
        exclude = [[(float(x), float(y)) for x, y in z] for z in cam.get("excludeZones", [])]
        return rules, exclude

    def start(self) -> "CameraWorker":
        self.reader.start()
        self._thread.start()
        return self

    def stop(self) -> None:
        self._stop.set()
        self.reader.stop()

    def update(self, cam: dict) -> None:
        self.rules.update_rules(*self._parse(cam))
        self.name = cam.get("name", self.name)

    def status(self) -> dict:
        now = time.time()
        stale = now - (self.reader.last_frame_at or self.started) > self.s.stale_after
        if stale:
            msg = self.reader.last_error or "No video received from the camera"
            return {"id": self.cam_id, "status": "error", "message": f"AI cannot read the video: {msg}", "fps": 0, "inferenceMs": None}
        if self.error:
            return {"id": self.cam_id, "status": "error", "message": self.error, "fps": 0, "inferenceMs": None}
        up = max(1.0, now - self.started)
        return {"id": self.cam_id, "status": "active", "message": None, "fps": round(self.frames / up, 2),
                "inferenceMs": round(self.infer_ms, 1) if self.infer_ms else None}

    def _run(self) -> None:
        while not self._stop.is_set():
            got = self.reader.latest(timeout=1.0)
            if got is None:
                continue
            ts, jpg = got
            try:
                frame = cv2.imdecode(np.frombuffer(jpg, np.uint8), cv2.IMREAD_COLOR)
                if frame is None:
                    continue
                self.process(frame, ts)
                self.error = None
            except Exception as e:  # never let one bad frame kill the camera loop
                self.error = f"Analysis error: {e}"[:300]
                log.exception("camera %s: frame processing failed", self.cam_id)

    def process(self, frame: np.ndarray, ts: float) -> list[Trigger]:
        self.frames += 1
        tracks = []
        if self.rules.needs_detector:
            floor = min([r.confidence for r in self.rules.rules] + [0.5]) * 0.8
            dets, ms = self.detector.detect(frame, min_conf=max(0.2, floor))
            self.infer_ms = ms if not self.infer_ms else 0.9 * self.infer_ms + 0.1 * ms
            tracks = self.tracker.update(dets, ts)
        tamper = None
        if self.rules.needs_tamper:
            tamper = self.tamper.analyse(frame)
            if tamper.condition == "moved":
                self._moved_since = self._moved_since or ts
                if ts - self._moved_since > RELEARN_AFTER_SEC:
                    self.tamper.reset()
                    self._moved_since = None
            else:
                self._moved_since = None
        now = datetime.fromtimestamp(ts, timezone.utc)
        triggers = self.rules.process(ts, now, tracks, tamper)
        for t in triggers:
            self._emit(t, frame, now)
        return triggers

    def _emit(self, t: Trigger, frame: np.ndarray, now: datetime) -> None:
        tamper = t.rule.type in ("tamper", "obstruction")
        caption = f"{now.astimezone().strftime('%Y-%m-%d %H:%M:%S')}  {self.name}  {t.rule.name}"
        jpg = snapshot(frame, t.boxes, t.rule.zone, caption, self.s.snapshot_width)
        self.events += 1
        self.api.send_event({
            "eventId": str(uuid.uuid4()), "cameraId": self.cam_id, "ruleId": t.rule.id, "detectionType": t.rule.type,
            "label": t.label, "confidence": round(t.confidence, 4), "bbox": list(t.box) if t.box else None,
            "objectCount": t.count, "trackId": t.track_id, "message": t.message, "frameTs": now.isoformat(),
            "inferenceMs": None if tamper else round(self.infer_ms),
            "modelId": self.cv_model_id if tamper else self.model_id,
        }, jpg)
