"""Keeps one CameraWorker per AI-enabled camera, following the API's assignments."""
from __future__ import annotations

import logging
import threading
import time

from . import __version__
from .api_client import ApiClient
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
        self.model_id: str | None = None
        self.cv_model_id: str | None = None
        self.area_model_id: str | None = None
        self.last_sync_ok = False
        self.last_error: str | None = None
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._loop, name="manager", daemon=True)

    def start(self) -> None:
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()
        for w in self.workers.values():
            w.stop()
        self.api.close()

    def _register(self) -> None:
        i = self.detector.info
        self.model_id = self.api.register_model({"name": i.name, "version": i.version, "licence": i.licence, "task": "detection",
                                                 "sha256": i.sha256, "sourceUrl": i.source_url, "labels": ["person", "bicycle", "car", "motorcycle", "bus", "truck"]})
        self.cv_model_id = self.api.register_model(CV_MODEL)
        self.area_model_id = self.api.register_model(AREA_MODEL)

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
        for cid, cam in wanted.items():
            if cid in self.workers:
                self.workers[cid].update(cam)
            else:
                log.info("starting analysis for camera %s", cid)
                self.workers[cid] = self._Worker(cam, self.detector, self.api, self.model_id, self.s, self.cv_model_id, self.area_model_id).start()
        if len(data.get("cameras", [])) > self.s.max_cameras:
            log.warning("%d cameras assigned, this instance analyses at most %d", len(data["cameras"]), self.s.max_cameras)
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
            "lastError": self.last_error,
        }
