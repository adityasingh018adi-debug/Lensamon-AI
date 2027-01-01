"""Pulls a camera stream from the media gateway with ffmpeg and keeps only the newest frame.

ffmpeg decodes the stream, drops it to the sample rate (e.g. 2 frames a second) and writes JPEG
frames to a pipe. If processing falls behind, older frames are discarded, so the analysis always
works on what the camera shows now.
"""
from __future__ import annotations

import logging
import re
import subprocess
import threading
import time

from .clips import Buffer

log = logging.getLogger("lensmon.sampler")
SOI, EOI = b"\xff\xd8", b"\xff\xd9"


def split_jpegs(buf: bytearray) -> list[bytes]:
    """Removes complete JPEG images from the front of buf and returns them."""
    out = []
    while True:
        s = buf.find(SOI)
        if s < 0:
            buf.clear()
            return out
        e = buf.find(EOI, s + 2)
        if e < 0:
            if s:
                del buf[:s]
            return out
        out.append(bytes(buf[s:e + 2]))
        del buf[:e + 2]


def redact(text: str) -> str:
    return re.sub(r"(rtsps?://)[^@/\s]+@", r"\1***@", text)


class FrameReader:
    def __init__(self, url: str, fps: float, name: str = ""):
        self.url, self.fps, self.name = url, fps, name
        self._latest: tuple[float, bytes] | None = None
        self._cond = threading.Condition()
        self._stop = threading.Event()
        self._proc: subprocess.Popen | None = None
        self.last_frame_at = 0.0
        self.last_error: str | None = None
        self.restarts = 0
        self.received = 0
        self.buffer: Buffer | None = None   # rolling video for evidence clips, when this camera keeps them
        self._want_clips = False
        self._no_clips_until = 0.0
        self._thread = threading.Thread(target=self._run, name=f"reader-{name}", daemon=True)

    def start(self) -> "FrameReader":
        self._thread.start()
        return self

    def record(self, on: bool) -> None:
        """Keeps (or stops keeping) the last minute of video in memory. Restarts ffmpeg once when this changes."""
        if on != self._want_clips:
            self._want_clips = on
            p = self._proc
            if p and p.poll() is None:
                p.kill()

    def stop(self) -> None:
        self._stop.set()
        p = self._proc
        if p and p.poll() is None:
            p.kill()
        with self._cond:
            self._cond.notify_all()

    def latest(self, timeout: float) -> tuple[float, bytes] | None:
        with self._cond:
            if self._latest is None:
                self._cond.wait(timeout)
            frame, self._latest = self._latest, None
            return frame

    def _cmd(self) -> list[str]:
        transport = ["-rtsp_transport", "tcp"] if self.url.startswith("rtsp") else []
        return ["ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin", *transport, "-timeout", "10000000",
                "-i", self.url, "-an", "-vf", f"fps={self.fps},scale='min(1280,iw)':-2",
                "-c:v", "mjpeg", "-q:v", "4", "-f", "image2pipe", "-", *(self.buffer.args() if self.buffer else [])]

    def _prepare(self) -> None:
        want = self._want_clips and time.time() >= self._no_clips_until
        if want and not self.buffer:
            self.buffer = Buffer(self.name)
        elif not want and self.buffer:
            self.buffer.clear()
            self.buffer = None

    def _run(self) -> None:
        backoff = 2.0
        while not self._stop.is_set():
            started, clips, pruned = time.time(), self._want_clips, 0.0
            try:
                self._prepare()
                self._proc = subprocess.Popen(self._cmd(), stdout=subprocess.PIPE, stderr=subprocess.PIPE)
                buf = bytearray()
                assert self._proc.stdout
                while not self._stop.is_set():
                    chunk = self._proc.stdout.read1(1 << 16)
                    if not chunk:
                        break
                    buf += chunk
                    for jpg in split_jpegs(buf):
                        now = time.time()
                        with self._cond:
                            self._latest = (now, jpg)
                            self.last_frame_at = now
                            self.received += 1
                            self._cond.notify_all()
                        self.last_error = None
                        if self.buffer and now - pruned > 5:
                            pruned = now
                            self.buffer.prune(now)
                    if len(buf) > 8 << 20:  # garbage: no JPEG end within 8 MB
                        buf.clear()
                self._proc.kill()
                err = (self._proc.stderr.read() if self._proc.stderr else b"").decode(errors="replace").strip()
                self.last_error = redact(err.splitlines()[-1])[:300] if err else "Stream ended"
            except Exception as e:  # ffmpeg missing, pipe errors
                self.last_error = redact(str(e))[:300]
            if self._stop.is_set():
                break
            if clips != self._want_clips:
                continue   # restarted on purpose
            self.restarts += 1
            if self.buffer and time.time() - started < 20 and self.last_frame_at >= started:
                # Pictures arrived but the run ended early: this camera's video may not be copyable. Detection matters more.
                self._no_clips_until = time.time() + 600
                log.warning("stream %s: clips paused for 10 minutes", self.name)
            if time.time() - started > 60:
                backoff = 2.0
            log.warning("stream %s stopped (%s); retrying in %.0fs", self.name, self.last_error, backoff)
            self._stop.wait(backoff)
            backoff = min(30.0, backoff * 2)
        if self.buffer:
            self.buffer.clear()
            self.buffer = None
