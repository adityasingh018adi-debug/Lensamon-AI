"""Talks to the Lensmon API's internal AI endpoints (private network, bearer token)."""
from __future__ import annotations

import base64
import collections
import logging
import threading
import time
from datetime import datetime

import httpx

log = logging.getLogger("lensmon.api")


class ApiClient:
    def __init__(self, base_url: str, token: str, queue_max: int = 500):
        self.http = httpx.Client(base_url=base_url, headers={"authorization": f"Bearer {token}", "user-agent": "lensmon-ai/1.0"}, timeout=15)
        self.queue: collections.deque[dict] = collections.deque(maxlen=queue_max)
        self._cond = threading.Condition()
        self.sent = 0
        self.dropped = 0
        self.rejected = 0
        self.on_clip = None   # called with (clip id, camera id, time) when the API wants a clip of an alert
        self._stop = threading.Event()
        threading.Thread(target=self._sender, name="event-sender", daemon=True).start()

    def close(self) -> None:
        self._stop.set()
        with self._cond:
            self._cond.notify_all()

    def register_model(self, info: dict) -> str:
        r = self.http.post("/api/internal/ai/models", json=info)
        r.raise_for_status()
        return r.json()["modelId"]

    def assignments(self) -> dict:
        r = self.http.get("/api/internal/ai/assignments")
        r.raise_for_status()
        return r.json()

    def reference(self, zone_id: str) -> bytes:
        r = self.http.get(f"/api/internal/ai/references/{zone_id}")
        r.raise_for_status()
        return r.content

    def report_status(self, cameras: list[dict]) -> None:
        self.http.post("/api/internal/ai/status", json={"cameras": cameras}).raise_for_status()

    def send_event(self, event: dict, snapshot: bytes | None) -> None:
        if snapshot:
            event = {**event, "snapshotJpeg": base64.b64encode(snapshot).decode()}
        with self._cond:
            if len(self.queue) == self.queue.maxlen:
                self.dropped += 1
            self.queue.append(event)
            self._cond.notify()

    def send_clip(self, clip_id: str, clip) -> None:
        for wait in (2, 5, 15, 0):
            try:
                r = self.http.post(f"/api/internal/ai/clips/{clip_id}", content=clip.video, timeout=60, headers={"content-type": "video/mp4"},
                                   params={"startedAt": f"{clip.started_at:.3f}", "seconds": f"{clip.seconds:.3f}"})
                if r.status_code < 500:
                    return   # saved, or the alert is gone: nothing more to do
            except httpx.HTTPError:
                pass
            time.sleep(wait)
        raise RuntimeError("the API did not take the clip")

    def clip_failed(self, clip_id: str, reason: str) -> None:
        self.http.post(f"/api/internal/ai/clips/{clip_id}/failed", json={"reason": reason[:200]})

    def _sender(self) -> None:
        backoff = 1.0
        while not self._stop.is_set():
            with self._cond:
                while not self.queue and not self._stop.is_set():
                    self._cond.wait(5)
                if self._stop.is_set():
                    return
                ev = self.queue[0]
            try:
                r = self.http.post("/api/internal/ai/events", json=ev)
                if r.status_code >= 500 or r.status_code == 429:
                    raise httpx.HTTPStatusError("retry", request=r.request, response=r)
                with self._cond:
                    if self.queue and self.queue[0] is ev:
                        self.queue.popleft()
                if r.status_code >= 400:  # rule deleted, camera removed, plan changed: do not retry
                    self.rejected += 1
                    log.info("event rejected by API: %s %s", r.status_code, r.text[:200])
                else:
                    self.sent += 1
                    clip = r.json().get("clipId")
                    if clip and self.on_clip:
                        self.on_clip(clip, ev["cameraId"], datetime.fromisoformat(ev["frameTs"]).timestamp())
                backoff = 1.0
            except httpx.HTTPError as e:
                log.warning("event delivery failed (%s); retrying in %.0fs", e, backoff)
                self._stop.wait(backoff)
                backoff = min(60.0, backoff * 2)
