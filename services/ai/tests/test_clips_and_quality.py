"""Evidence clips must show the right ten seconds and play; picture-quality problems must be named correctly."""
import os
import subprocess
import time

import cv2
import numpy as np
import pytest

from lensmon_ai import sampler
from lensmon_ai.clips import Buffer, ClipError, ClipMaker, make_clip
from lensmon_ai.quality import QualityMonitor, issues, look, one_picture

T0 = time.time() - 1000


@pytest.fixture(scope="module")
def buffer(tmp_path_factory):
    """40 s of video whose brightness is 4 x the second, so a frame tells its own time."""
    b = Buffer("t", tmp_path_factory.mktemp("b"))
    vf = "color=c=black:s=640x360:r=15:d=40,format=yuv420p,geq=lum='16+4*floor(T)':cb=128:cr=128"
    subprocess.run(["sh", "-c", f"ffmpeg -loglevel error -f lavfi -i \"{vf}\" -c:v libx264 -preset ultrafast -g 30 -f matroska - | ffmpeg -loglevel error -i - " + " ".join(b.args())], check=True)
    for i, f in enumerate(sorted(b.root.glob("1/*.mkv"))):
        os.utime(f, (T0 + 2 * (i + 1), T0 + 2 * (i + 1)))
    yield b
    b.clear()


def seconds_shown(video: bytes, tmp_path):
    p = tmp_path / "c.mp4"
    p.write_bytes(video)
    cap, out = cv2.VideoCapture(str(p)), []
    while True:
        ok, f = cap.read()
        if not ok:
            return out
        out.append((float(f.mean()) * 219 / 255) / 4)


def test_clip_is_ten_seconds_around_the_moment_and_browser_playable(buffer, tmp_path):
    c = make_clip(buffer.pieces(), T0 + 20)
    assert 9.8 <= c.seconds <= 10.2 and abs(c.started_at - (T0 + 15)) < 0.1
    s = seconds_shown(c.video, tmp_path)
    assert abs(s[0] - 15) < 0.6 and abs(s[-1] - 24.5) < 1
    info = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "stream=codec_name,pix_fmt,codec_type", "-of", "csv=p=0", str(tmp_path / "c.mp4")], capture_output=True, text=True).stdout
    assert info.split() == ["h264,video,yuv420p"]                       # plays everywhere, and no sound
    assert c.video.find(b"moov") < c.video.find(b"mdat")                 # starts before it is fully downloaded


def test_clip_is_shorter_when_the_camera_started_late_and_refused_when_nothing_is_there(buffer):
    c = make_clip(buffer.pieces(), T0 + 2)
    assert 6.5 <= c.seconds <= 7.5
    with pytest.raises(ClipError):
        make_clip(buffer.pieces(), T0 + 500)


def test_old_and_too_many_pieces_are_deleted(tmp_path):
    b = Buffer("p", tmp_path)
    b.args()
    now = time.time()
    for run, age in (("1", 200), ("1", 80), ("1", 4)):
        f = b.root / run / f"{age}.mkv"
        f.write_bytes(b"x" * 1000)
        os.utime(f, (now - age, now - age))
    b.prune(now)
    assert sorted(f.stem for f in b.root.glob("*/*.mkv")) == ["4", "80"]
    b.max_bytes = 1500
    b.prune(now)
    assert [f.stem for f in b.root.glob("*/*.mkv")] == ["4"]
    b.args()                                                            # ffmpeg restarted
    b.prune(now + 100)
    assert [p.name for p in b.root.iterdir()] == ["2"]


class Api:
    def __init__(self):
        self.sent, self.failed = [], []

    def send_clip(self, i, c):
        self.sent.append((i, c))

    def clip_failed(self, i, why):
        self.failed.append((i, why))


def wait(f, s=20):
    end = time.time() + s
    while time.time() < end and not f():
        time.sleep(0.05)
    assert f()


def test_maker_sends_clips_and_says_why_one_is_missing(buffer):
    api = Api()
    m = ClipMaker(api, queue_max=3).start()
    try:
        m.request("a", T0 + 20, buffer)
        m.request("b", T0 - 300, buffer)
        m.request("c", T0 + 20, None)
        wait(lambda: len(api.sent) + len(api.failed) == 3)
        assert [i for i, _ in api.sent] == ["a"] and {i for i, _ in api.failed} == {"b", "c"}
    finally:
        m.stop()


def test_reader_keeps_video_next_to_pictures_and_stops_when_told(tmp_path, monkeypatch):
    """The real ffmpeg command, reading a live-paced file instead of a camera."""
    src = tmp_path / "cam.mkv"
    subprocess.run(["ffmpeg", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc2=s=320x240:r=10:d=30", "-c:v", "libx264", "-g", "10", str(src)], check=True)
    r = sampler.FrameReader(str(src), 2, "x")

    def live():
        return ["ffmpeg", "-loglevel", "error", "-nostdin", "-re", "-i", str(src), "-an", "-vf", "fps=2", "-c:v", "mjpeg", "-f", "image2pipe", "-", *(r.buffer.args() if r.buffer else [])]
    monkeypatch.setattr(r, "_cmd", live)
    r.record(True)
    r.start()
    try:
        wait(lambda: r.buffer and len(r.buffer.pieces()) >= 3)
        assert r.latest(5)
        root = r.buffer.root
        p = r.buffer.pieces()
        assert abs(p[-1].end - time.time()) < 3 and abs((p[-1].start - p[0].end) - sum(x.end - x.start for x in p[1:-1])) < 0.5
        r.record(False)
        wait(lambda: r.buffer is None)
        assert not root.exists() and r.restarts == 0
    finally:
        r.stop()


def scene():
    rng = np.random.default_rng(1)
    f = np.full((576, 704, 3), (120, 130, 140), np.uint8)
    for _ in range(220):
        x, y = int(rng.integers(0, 660)), int(rng.integers(0, 540))
        cv2.rectangle(f, (x, y), (x + int(rng.integers(10, 90)), y + int(rng.integers(10, 60))), tuple(int(v) for v in rng.integers(5, 250, 3)), -1)
    return f


@pytest.mark.parametrize("change,found", [
    (lambda f: f, []), (lambda f: (f * 0.2).astype(np.uint8), ["dark"]), (lambda f: np.clip(f * 2.4 + 20.0, 0, 255).astype(np.uint8), ["overexposed"]),
    (lambda f: cv2.GaussianBlur(f, (0, 0), 4), ["blurry"]), (lambda f: np.full_like(f, 128), ["covered"]), (lambda f: np.zeros_like(f), ["covered"]),
    (lambda f: (f * 0.3 + 120).astype(np.uint8), ["low_contrast"])])
def test_names_the_problem(change, found):
    assert one_picture(change(scene()))["issues"] == found
    assert issues(look(change(scene()))) == found


def test_one_bad_picture_is_not_a_problem_but_a_bad_minute_is():
    q, good, bad = QualityMonitor(2), scene(), (scene() * 0.15).astype(np.uint8)
    assert q.report(0) is None
    for i in range(6):
        q.add(bad if i == 3 else good, i * 10.0, i * 20, 0)
    r = q.report(50)
    assert r["issues"] == [] and (r["width"], r["height"]) == (704, 576) and r["personPx"] is None and r["frameShare"] == 1
    for i in range(6, 11):
        q.add(bad, i * 10.0, i * 20, 0)
    assert q.report(100)["issues"] == ["dark"]
    assert q.report(900) is None                                         # no fresh picture: says nothing, not "fine"


def test_unstable_stream_and_blocked_view():
    q, good = QualityMonitor(2), scene()
    for i in range(16):
        q.add(good, i * 10.0, i * 4, 0)
    assert q.report(150)["issues"] == ["unstable"]
    blocked = good.copy()
    blocked[:, :390] = 90
    for i in range(16, 24):
        q.add(blocked, i * 10.0, i * 20, 0)
    assert "obstructed" in q.report(230)["issues"]
