"""Manager: follows assignments and meters frames only after a successful status report."""
from types import SimpleNamespace

from lensmon_ai.manager import Manager


class FakeWorker:
    def __init__(self, cam, *_):
        self.cam_id, self.stream_path, self.frames, self.reported_frames, self.stopped = cam["id"], cam["streamPath"], 0, 0, False

    def start(self):
        return self

    def stop(self):
        self.stopped = True

    def update(self, cam):
        pass

    def status(self):
        return {"id": self.cam_id, "status": "active", "message": None, "fps": 2.0, "inferenceMs": 10.0}


class FakeApi:
    def __init__(self):
        self.cams, self.reports, self.fail = [], [], False

    def register_model(self, m):
        return "00000000-0000-0000-0000-000000000001"

    def assignments(self):
        return {"cameras": self.cams}

    def report_status(self, cameras):
        if self.fail:
            raise RuntimeError("API down")
        self.reports.append(cameras)


def make():
    det = SimpleNamespace(info=SimpleNamespace(name="m", version="1", licence="Apache-2.0", sha256=None, source_url=None))
    api = FakeApi()
    m = Manager(SimpleNamespace(max_cameras=10), detector=det, api=api)
    m._Worker = FakeWorker
    return m, api


def test_frames_are_reported_as_deltas_and_kept_on_failure():
    m, api = make()
    api.cams = [{"id": "a", "streamPath": "cam/a/sub", "rules": []}]
    m.sync()
    w = m.workers["a"]
    w.frames = 100
    m.sync()
    assert api.reports[-1][0]["frames"] == 100
    w.frames = 130
    api.fail = True
    try:
        m.sync()
    except RuntimeError:
        pass
    api.fail = False
    m.sync()  # the 30 unreported frames are sent once, not lost or doubled
    assert api.reports[-1][0]["frames"] == 30
    m.sync()
    assert api.reports[-1][0]["frames"] == 0


def test_workers_follow_assignments():
    m, api = make()
    api.cams = [{"id": "a", "streamPath": "cam/a/sub"}, {"id": "b", "streamPath": "cam/b/sub"}]
    m.sync()
    a = m.workers["a"]
    api.cams = [{"id": "b", "streamPath": "cam/b/main"}]
    m.sync()
    assert a.stopped and "a" not in m.workers
    assert m.workers["b"].stream_path == "cam/b/main"
