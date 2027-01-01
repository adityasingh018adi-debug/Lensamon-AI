"""Keeps one CameraWorker per AI-enabled camera, following the API's assignments."""
from __future__ import annotations

import logging
import threading
import time

from . import __version__
from .api_client import ApiClient
from .clips import MAX_BYTES, MAX_TOTAL, ClipMaker
from .clothing import Features
from .detector import Detector

log = logging.getLogger("lensmon.manager")
CV_MODEL = {"name": "Lensmon tamper analyser", "version": "1.0", "licence": "Proprietary-Owned", "task": "classical_cv", "labels": ["covered", "defocused", "moved", "obstructed"]}

AREA_MODEL = {"name": "Lensmon area comparison", "version": "1.0", "licence": "Proprietary-Owned", "task": "classical_cv", "labels": ["area_changed"]}


class Manager:
    def __init__(self, settings, detector: Detector | None = None, api: ApiClient | None = None):
        from .worker import CameraWorker  # local import keeps tests light
        self._Worker = CameraWorker
        self.s = settings
        self.detector = detector or Detector(settings.model_path, threads=settings.threads)
        self.api = api or ApiClient(settings.api_url, settings.token)
        self.workers: dict[str, CameraWorker] = {}
        self.high: Detector | None = None       # closer model, loaded when a camera first needs it
        self.clothing: Features | None = None   # picture model behind clothing checks, loaded when first needed
        self._load_lock = threading.Lock()
        self.model_id: str | None = None
        self.high_model_id: str | None = None
        self.clothing_model_id: str | None = None
        self.cv_model_id: str | None = None
        self.area_model_id: str | None = None
        self.last_sync_ok = False
        self.last_error: str | None = None
        self.clips = ClipMaker(self.api)
        self.api.on_clip = self._clip
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._loop, name="manager", daemon=True)

    def start(self) -> None:
        self.clips.start()
        self._thread.start()

    def _clip(self, clip_id: str, camera_id: str, at: float) -> None:
        w = self.workers.get(camera_id)
        self.clips.request(clip_id, at, w.reader.buffer if w else None)

    def stop(self) -> None:
        self._stop.set()
        for w in self.workers.values():
            w.stop()
        self.clips.stop()
        self.api.close()

    def _register(self) -> None:
        i = self.detector.info
        self.model_id = self.api.register_model({"name": i.name, "version": i.version, "licence": i.licence, "task": "detection",
                                                 "sha256": i.sha256, "sourceUrl": i.source_url, "labels": ["person", "bicycle", "car", "motorcycle", "bus", "truck"]})
        self.cv_model_id = self.api.register_model(CV_MODEL)
        self.area_model_id = self.api.register_model(AREA_MODEL)

    def features(self) -> Features | None:
        """The picture model, or None when it is not installed. Also used while teaching, so it may come from another thread."""
        path = self.s.model_path.parent / "siglip2_vision.onnx"
        with self._load_lock:
            if self.clothing is None and path.exists():
                self.clothing = Features(path)
        return self.clothing

    def _for(self, cam: dict, n_high: int) -> tuple[Detector, str | None]:
        """The detector a camera uses: the closer one for chosen cameras, as many as this server may run."""
        path = self.s.model_path.parent / "yolox_s.onnx"
        if cam.get("quality") != "high" or n_high > self.s.high_max or path == self.s.model_path or not path.exists():
            return self.detector, self.model_id
        if self.high is None:
            self.high = Detector(path, threads=self.s.threads)
        if self.high_model_id is None:
            i = self.high.info
            self.high_model_id = self.api.register_model({"name": i.name, "version": i.version, "licence": i.licence, "task": "detection",
                                                          "sha256": i.sha256, "sourceUrl": i.source_url, "labels": ["person", "bicycle", "car", "motorcycle", "bus", "truck"]})
        return self.high, self.high_model_id

    def _dress(self, cam: dict) -> tuple[Features | None, str | None]:
        if not any(r.get("clothing") for r in cam.get("rules", [])):
            return None, None
        f = self.features()
        if f and self.clothing_model_id is None:
            i = f.info
            self.clothing_model_id = self.api.register_model({"name": i.name, "version": i.version, "licence": i.licence, "task": "classification",
                                                              "sha256": i.sha256, "sourceUrl": i.source_url, "labels": ["head", "uniform", "shoes", "mask", "gloves"]})
        return f, self.clothing_model_id

    def sync(self) -> None:
        if self.model_id is None:
            self._register()
        data = self.api.assignments()
        wanted = {c["id"]: c for c in data.get("cameras", [])[: self.s.max_cameras]}
        for cid in list(self.workers):
            w = self.workers[cid]
            if cid not in wanted or wanted[cid]["streamPath"] != w.stream_path:
                w.stop()
                del self.workers[cid]
        n_high = 0
        for cid, cam in wanted.items():
            n_high += cam.get("quality") == "high"
            (detector, model_id), (clothing, clothing_id) = self._for(cam, n_high), self._dress(cam)
            if cid in self.workers:
                w = self.workers[cid]
                w.detector, w.model_id, w.clothing, w.clothing_model_id = detector, model_id, clothing, clothing_id
                w.update(cam)
            else:
                log.info("starting analysis for camera %s", cid)
                self.workers[cid] = self._Worker(cam, detector, self.api, model_id, self.s, self.cv_model_id, self.area_model_id, clothing, clothing_id).start()
        if len(data.get("cameras", [])) > self.s.max_cameras:
            log.warning("%d cameras assigned, this instance analyses at most %d", len(data["cameras"]), self.s.max_cameras)
        for w in self.workers.values():
            buf = getattr(getattr(w, "reader", None), "buffer", None)
            if buf:
                buf.max_bytes = min(MAX_BYTES, MAX_TOTAL // max(1, len(self.workers)))
        # Frames analysed since the last successful report (usage metering).
        reports = [(w, w.frames - w.reported_frames) for w in self.workers.values()]
        statuses = [{**w.status(), "frames": d} for w, d in reports]
        if statuses:
            self.api.report_status(statuses)
            for w, d in reports:
                w.reported_frames += d

    def _loop(self) -> None:
        while not self._stop.is_set():
            try:
                self.sync()
                self.last_sync_ok, self.last_error = True, None
            except Exception as e:
                self.last_sync_ok, self.last_error = False, str(e)[:300]
                log.warning("sync with API failed: %s", e)
            self._stop.wait(self.s.sync_interval)

    def live(self, ids: list[str]) -> dict:
        now = time.time()
        out = {}
        for cid in ids:
            w = self.workers.get(cid)
            if w and w.live:
                out[cid] = {**w.live, "ageSec": round(max(0.0, now - w.live["at"]), 1)}
        return out

    def health(self) -> dict:
        st = [w.status() for w in self.workers.values()]
        ms = [s["inferenceMs"] for s in st if s["inferenceMs"]]
        i = self.detector.info
        return {
            "status": "ok" if self.last_sync_ok else "degraded", "version": __version__,
            "model": {"name": i.name, "version": i.version, "licence": i.licence, "input": list(self.detector.input_hw),
                      "providers": getattr(self.detector, "providers", [])},
            "cameras": len(st), "camerasActive": sum(1 for s in st if s["status"] == "active"),
            "avgInferenceMs": round(sum(ms) / len(ms), 1) if ms else None,
            "events": {"sent": self.api.sent, "queued": len(self.api.queue), "dropped": self.api.dropped, "rejected": self.api.rejected},
            "clips": {"made": self.clips.made, "failed": self.clips.failed, "waiting": len(self.clips.jobs)},
            "lastError": self.last_error,
        }
