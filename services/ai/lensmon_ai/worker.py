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
from .area import AreaCheck, AreaResult
from .detector import Detection, Detector, detect_zoomed, zoom_boxes
from .clothing import WINDOW, Check, busy, cut, decide
from .labels import PERSON
from .rules import AREA_TYPE, CLOTHING_TYPE, COUNT_TYPE, OBJECT_TYPES, SUPPORTED_TYPES, CameraRules, Rule, Trigger
from .quality import QualityMonitor
from .sampler import FrameReader
from .schedule import is_active
from .tamper import TamperAnalyzer
from .tracker import Tracker

log = logging.getLogger("lensmon.worker")
LIVE_MIN_CONF = 0.35  # detections shown on the live view
RELEARN_AFTER_SEC = 600  # adopt a new scene after it has looked "moved" this long


def stream_url(base: str, path: str, token: str) -> str:
    scheme, rest = base.split("://", 1)
    return f"{scheme}://ai:{quote(token, safe='')}@{rest}/{path}"


class CameraWorker:
    def __init__(self, cam: dict, detector: Detector, api: ApiClient, model_id: str | None, settings, cv_model_id: str | None = None,
                 area_model_id: str | None = None, clothing=None, clothing_model_id: str | None = None):
        self.cam_id = cam["id"]
        self.name = cam.get("name", self.cam_id)
        self.detector, self.api, self.model_id, self.cv_model_id, self.s = detector, api, model_id, cv_model_id, settings
        self.area_model_id = area_model_id
        self.clothing, self.clothing_model_id = clothing, clothing_model_id
        self.checks: dict[str, Check] = {}
        self.stream_path = cam["streamPath"]
        self.areas: dict[str, tuple[tuple, AreaCheck]] = {}  # rule id -> (photo version + zone, check)
        self.live: dict | None = None
        self.rules = CameraRules(*self._parse(cam), sample_fps=settings.sample_fps)
        self.tracker = Tracker()
        self.tamper = TamperAnalyzer()
        self._zoom = self._zoom_parts()
        self._load_checks()
        self._load_areas()
        self.reader = FrameReader(stream_url(settings.rtsp_read_url, self.stream_path, settings.token), settings.sample_fps, self.cam_id[:8])
        self.reader.record(bool(cam.get("clips")))
        self.quality = QualityMonitor(settings.sample_fps)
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
            rule = Rule.from_dict(r)
            if rule.type == CLOTHING_TYPE and not rule.items:
                continue  # this company has not taught AI any of these items
            rules.append(rule)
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
        self._load_checks()
        self.name = cam.get("name", self.name)
        self.reader.record(bool(cam.get("clips")))
        self._zoom = self._zoom_parts()
        self._load_areas()

    def _load_checks(self) -> None:
        rules = [r for r in self.rules.rules if r.type == CLOTHING_TYPE] if self.clothing else []
        self.checks = {i: Check(i, r.clothing[i]) for r in rules for i in r.items}

    def _look_at_clothes(self, frame: np.ndarray, tracks: list, ts: float) -> None:
        """Judges one person per picture, whoever waited longest, and only while no other camera is being judged."""
        rules = [r for r in self.rules.rules if r.type == CLOTHING_TYPE and is_active(r.schedule, datetime.fromtimestamp(ts, timezone.utc))]
        checks = self.checks
        if not checks or not rules:
            return
        for t in sorted({t.id: t for r in rules for t in self.rules.matching(r, tracks)}.values(), key=lambda t: t.looked_at):
            if ts - t.looked_at < 0.9:
                return
            c = cut(frame, t.det.box)
            if c is None:
                continue
            whole = t.det.box[3] < 0.985  # feet inside the picture
            use = [k for k in checks.values() if k.item != "shoes" or whole]
            if not use or busy(self.clothing):
                return
            parts = tuple(sorted({k.part for k in use}))
            f = self.clothing(c, parts)
            t.looked_at = ts
            for k in use:
                t.votes[k.item] = [*t.votes.get(k.item, []), k.missing(f[parts.index(k.part)])][-WINDOW:]
            t.missing = frozenset(i for i, v in t.votes.items() if i in checks and decide(v))
            return

    def _zoom_parts(self) -> list:
        return zoom_boxes([r.zone for r in self.rules.rules if r.zone and r.type in OBJECT_TYPES])

    def _load_areas(self) -> None:
        """Fetches approved photos for new or changed area rules; runs on the manager thread, not the camera loop."""
        areas: dict[str, tuple[tuple, AreaCheck]] = {}
        for r in self.rules.rules:
            if r.type != AREA_TYPE or not r.zone or not r.reference:
                continue
            key = (r.reference, tuple(r.zone))
            old = self.areas.get(r.id)
            if old and old[0] == key:
                areas[r.id] = old
                continue
            try:
                img = cv2.imdecode(np.frombuffer(self.api.reference(r.zone_id), np.uint8), cv2.IMREAD_COLOR)
                if img is not None:
                    areas[r.id] = (key, AreaCheck(img, r.zone))
            except Exception as e:  # tried again at the next sync
                log.warning("camera %s: approved photo for rule %s not loaded: %s", self.cam_id, r.id, e)
        self.areas = areas

    def status(self) -> dict:
        now = time.time()
        stale = now - (self.reader.last_frame_at or self.started) > self.s.stale_after
        if stale:
            msg = self.reader.last_error or "No video received from the camera"
            return {"id": self.cam_id, "status": "error", "message": f"AI cannot read the video: {msg}", "fps": 0, "inferenceMs": None}
        if self.error:
            return {"id": self.cam_id, "status": "error", "message": self.error, "fps": 0, "inferenceMs": None}
        up = max(1.0, now - self.started)
        return {"id": self.cam_id, "status": "active", "message": None, "fps": round(self.frames / up, 2), "quality": self.quality.report(now),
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
        self.quality.add(frame, ts, self.reader.received, self.reader.restarts)
        tracks = []
        dets: list[Detection] | None = None
        if self.rules.needs_detector:
            floor = min([r.confidence for r in self.rules.rules] + [0.5]) * 0.8
            dets, ms = detect_zoomed(self.detector, frame, self._zoom, max(0.2, min(floor, LIVE_MIN_CONF)))
            self.infer_ms = ms if not self.infer_ms else 0.9 * self.infer_ms + 0.1 * ms
            tracks = self.tracker.update(dets, ts)
            for d in dets:
                # Whole people only: someone cut off by the edge of the picture says nothing about size.
                if d.label == "person" and d.confidence >= 0.5 and d.box[1] > 0.01 and d.box[3] < 0.985:
                    self.quality.person((d.box[3] - d.box[1]) * frame.shape[0])
            self._look_at_clothes(frame, tracks, ts)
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
        areas = {}
        for rid, (_, check) in list(self.areas.items()):
            if check.due(ts):
                if dets is None:  # no person rule on this camera: look for people only when comparing
                    dets, _ = self.detector.detect(frame, min_conf=0.3)
                check.add(frame, [d.box for d in dets if d.label == "person" and d.confidence >= 0.3], ts)
            areas[rid] = check.result
        triggers = self.rules.process(ts, now, tracks, tamper, areas, dets)
        self._show(ts, dets if self.rules.needs_detector else None, areas, {id(t.det): sorted(t.missing) for t in tracks if t.missing})
        for t in triggers:
            self._emit(t, frame, now)
        return triggers

    def _show(self, ts: float, dets: list[Detection] | None, areas: dict[str, AreaResult], missing: dict[int, list[str]]) -> None:
        """What the live view draws: numbers only, kept in memory and replaced by every frame."""
        # Only what this camera is asked to look for: a kitchen without a vehicle rule never shows a "bus".
        wanted = PERSON.union(*(r.classes for r in self.rules.rules if r.type in OBJECT_TYPES))
        zones = []
        for r in self.rules.rules:
            if not r.zone_id:
                continue
            z = {"ruleId": r.id, "zoneId": r.zone_id, "holding": r.id in self.rules.holding}
            if r.type == COUNT_TYPE:
                z["people"] = self.rules.counts.get(r.id)  # None while the rule rests
            if r.type == AREA_TYPE:
                a = areas.get(r.id)
                state = "no_photo" if not r.reference else a.state if a else "waiting"
                if state == "changed" and a.changed < r.min_changed:
                    state = "clear"
                z |= {"state": state, "changed": round(a.changed, 3) if a else 0, "boxes": [list(b) for b in a.boxes] if a and state == "changed" else []}
            zones.append(z)
        self.live = {"at": ts, "looksForPeople": dets is not None, "zones": zones,
                     "detections": [{"label": d.label, "confidence": round(d.confidence, 2), "box": [round(v, 4) for v in d.box], "missing": missing.get(id(d), [])}
                                    for d in (dets or []) if d.confidence >= LIVE_MIN_CONF and d.label in wanted][:50]}

    def _emit(self, t: Trigger, frame: np.ndarray, now: datetime) -> None:
        model = {"tamper": self.cv_model_id, "obstruction": self.cv_model_id, AREA_TYPE: self.area_model_id, CLOTHING_TYPE: self.clothing_model_id}.get(t.rule.type, self.model_id)
        caption = f"{now.astimezone().strftime('%Y-%m-%d %H:%M:%S')}  {self.name}  {t.rule.name}"
        jpg = snapshot(frame, t.boxes, t.rule.zone, caption, self.s.snapshot_width)
        self.events += 1
        self.api.send_event({
            "eventId": str(uuid.uuid4()), "cameraId": self.cam_id, "ruleId": t.rule.id, "detectionType": t.rule.type,
            "label": t.label, "confidence": round(t.confidence, 4), "bbox": list(t.box) if t.box else None,
            "objectCount": t.count, "trackId": t.track_id, "message": t.message, "frameTs": now.isoformat(),
            "inferenceMs": None if t.rule.type not in OBJECT_TYPES else round(self.infer_ms),
            "modelId": model,
        }, jpg)
