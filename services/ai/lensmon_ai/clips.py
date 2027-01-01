"""Ten-second evidence clips: 5 seconds before and 5 seconds after an alert.

The same ffmpeg that samples pictures also copies the camera's video (no decoding, no sound) into short
pieces in memory (/tmp is a memory disk). Only the last minute or so exists, and pieces are deleted all
the time. When the API opens a new alert and asks for a clip, the pieces around that moment are joined,
cut to the ten seconds and turned into an MP4 that every browser can play.
"""
from __future__ import annotations

import csv
import heapq
import logging
import os
import shutil
import subprocess
import tempfile
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path

log = logging.getLogger("lensmon.clips")

BEFORE = AFTER = 5.0
KEEP_SEC = 90.0            # how long pieces stay in memory
MAX_BYTES = 48 << 20       # per camera; the oldest pieces go first
MAX_TOTAL = 768 << 20      # all cameras together
MAX_CLIP = 12 << 20
WAIT_SEC = 25.0            # cameras with rare key frames close their pieces late
MIN_SEC = 2.0


@dataclass(frozen=True)
class Piece:
    path: Path
    start: float           # wall clock
    end: float
    size: int


class Buffer:
    """The rolling pieces of one camera. Each ffmpeg run writes into its own folder."""

    def __init__(self, name: str, root: Path | None = None):
        self.root = Path(tempfile.mkdtemp(prefix=f"lensmon-{name}-", dir=root))
        self.max_bytes = MAX_BYTES
        self._run: Path | None = None
        self._n = 0
        self._lock = threading.Lock()

    def args(self) -> list[str]:
        """Starts a new run and returns the ffmpeg output that fills it."""
        with self._lock:
            self._n += 1
            self._run = self.root / str(self._n)
            self._run.mkdir(parents=True, exist_ok=True)
            return ["-map", "0:v:0", "-c", "copy", "-an", "-f", "segment", "-segment_time", "2", "-segment_format", "matroska",
                    "-reset_timestamps", "1", "-segment_list", str(self._run / "list.csv"), "-segment_list_type", "csv", "-segment_list_size", "60",
                    str(self._run / "%08d.mkv")]

    def pieces(self) -> list[Piece]:
        """Finished pieces, oldest first. A piece is closed when the next key frame arrives, so its file time is its end."""
        out = []
        for run in sorted((p for p in self.root.iterdir() if p.is_dir()), key=lambda p: int(p.name)) if self.root.exists() else []:
            try:
                rows = list(csv.reader((run / "list.csv").read_text().splitlines()))
            except OSError:
                continue
            for r in rows:
                try:
                    f = run / r[0]
                    s = f.stat()
                    out.append(Piece(f, s.st_mtime - (float(r[2]) - float(r[1])), s.st_mtime, s.st_size))
                except (OSError, IndexError, ValueError):
                    continue   # deleted already, or a line still being written
        return out

    def prune(self, now: float | None = None) -> None:
        now = now or time.time()
        files = []
        for f in self.root.glob("*/*.mkv"):
            try:
                st = f.stat()
                files.append((st.st_mtime, st.st_size, f))
            except OSError:
                continue
        total = 0
        for end, size, f in sorted(files, reverse=True, key=lambda x: x[0]):
            total += size
            if now - end > KEEP_SEC or total > self.max_bytes:
                f.unlink(missing_ok=True)
        for run in self.root.iterdir() if self.root.exists() else []:
            if run.is_dir() and run != self._run and not any(run.glob("*.mkv")):
                shutil.rmtree(run, ignore_errors=True)

    def clear(self) -> None:
        shutil.rmtree(self.root, ignore_errors=True)


@dataclass(frozen=True)
class Clip:
    video: bytes
    started_at: float
    seconds: float


class ClipError(Exception):
    """Says in plain words why there is no clip."""


def probe_seconds(path: Path) -> float:
    r = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(path)], capture_output=True, text=True, timeout=20)
    return float(r.stdout.strip() or 0)


def make_clip(pieces: list[Piece], at: float, width: int = 1280) -> Clip:
    a, b = at - BEFORE, at + AFTER
    use = [p for p in pieces if p.end > a and p.start < b]
    if not use:
        raise ClipError("The camera video around this moment was not available")
    with tempfile.TemporaryDirectory(prefix="lensmon-clip-") as d:
        work = Path(d)
        lines = []
        for i, p in enumerate(use):
            try:
                os.link(p.path, work / f"{i}.mkv")          # keeps the piece while the rolling buffer moves on
            except FileNotFoundError:
                continue
            except OSError:
                shutil.copyfile(p.path, work / f"{i}.mkv")
            lines.append((p, f"file '{i}.mkv'"))
        if not lines:
            raise ClipError("The camera video around this moment was not available")
        (work / "list.txt").write_text("\n".join(x[1] for x in lines))
        first = lines[0][0]
        skip = max(0.0, a - first.start)
        out = work / "clip.mp4"
        cmd = ["ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin", "-f", "concat", "-safe", "0", "-i", str(work / "list.txt"),
               "-ss", f"{skip:.3f}", "-t", f"{b - max(a, first.start):.3f}", "-an", "-map_metadata", "-1",
               "-vf", f"fps=15,scale='min({width},iw)':-2,format=yuv420p", "-c:v", "libx264", "-preset", "veryfast", "-crf", "27",
               "-maxrate", "4M", "-bufsize", "8M", "-threads", "2", "-movflags", "+faststart", str(out)]
        try:
            r = subprocess.run(cmd, capture_output=True, timeout=90)
        except subprocess.TimeoutExpired as e:
            raise ClipError("Making the clip took too long") from e
        if not out.exists() or out.stat().st_size < 1000:
            log.warning("clip failed: %s", r.stderr.decode(errors="replace")[-300:])
            raise ClipError("The camera video could not be turned into a clip")
        seconds = probe_seconds(out)
        if seconds < MIN_SEC:
            raise ClipError("Too little video around this moment")
        if out.stat().st_size > MAX_CLIP:
            raise ClipError("The clip was too large to keep")
        return Clip(out.read_bytes(), max(a, first.start), seconds)


@dataclass(order=True)
class Job:
    due: float
    clip_id: str = field(compare=False)
    at: float = field(compare=False)
    buffer: Buffer | None = field(compare=False)


class ClipMaker:
    """Makes clips one at a time, so evidence never takes the computer power that detection needs."""

    def __init__(self, api, queue_max: int = 64):
        self.api, self.max = api, queue_max
        self.jobs: list[Job] = []
        self.made = self.failed = 0
        self._cond = threading.Condition()
        self._stop = False
        self._thread = threading.Thread(target=self._run, name="clip-maker", daemon=True)

    def start(self) -> "ClipMaker":
        self._thread.start()
        return self

    def stop(self) -> None:
        with self._cond:
            self._stop = True
            self._cond.notify_all()

    def request(self, clip_id: str, at: float, buffer: Buffer | None) -> None:
        with self._cond:
            full = len(self.jobs) >= self.max
            if not full:
                heapq.heappush(self.jobs, Job(at + AFTER, clip_id, at, buffer))
                self._cond.notify()
        if full:
            self._fail(clip_id, "Too many alerts at the same moment")

    def _fail(self, clip_id: str, why: str) -> None:
        self.failed += 1
        try:
            self.api.clip_failed(clip_id, why)
        except Exception as e:
            log.warning("clip %s: reason not delivered: %s", clip_id, e)

    def _run(self) -> None:
        while True:
            with self._cond:
                while not self._stop and (not self.jobs or self.jobs[0].due > time.time()):
                    self._cond.wait(min(5.0, max(0.05, self.jobs[0].due - time.time())) if self.jobs else 5.0)
                if self._stop:
                    return
                job = heapq.heappop(self.jobs)
            try:
                pieces = job.buffer.pieces() if job.buffer else []
                # The piece that holds the last second is still being written: look again shortly.
                if job.buffer and time.time() < job.at + AFTER + WAIT_SEC and not any(p.end >= job.at + AFTER for p in pieces):
                    job.due = time.time() + 0.5
                    with self._cond:
                        heapq.heappush(self.jobs, job)
                    continue
                if not job.buffer:
                    raise ClipError("The camera video cannot be recorded")
                clip = make_clip(pieces, job.at)
                self.api.send_clip(job.clip_id, clip)
                self.made += 1
            except ClipError as e:
                self._fail(job.clip_id, str(e))
            except Exception as e:
                log.exception("clip %s failed", job.clip_id)
                self._fail(job.clip_id, "The clip could not be made or saved")
