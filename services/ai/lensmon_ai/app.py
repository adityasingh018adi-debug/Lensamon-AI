"""FastAPI entry point: runs the analysis manager and exposes health, metrics and a detect endpoint.

Run:  uvicorn lensmon_ai.app:app --host 0.0.0.0 --port 8090
Keep this port on the private network; /v1/detect requires the service token.
"""
from __future__ import annotations

import base64
import hmac
import json
import logging
from contextlib import asynccontextmanager

import cv2
import numpy as np
from fastapi import FastAPI, HTTPException, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import PlainTextResponse

from .clothing import DIM, ITEMS, train
from .config import Settings
from .manager import Manager
from .quality import one_picture

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
state: dict = {}


@asynccontextmanager
async def lifespan(_: FastAPI):
    s = Settings.from_env()
    m = Manager(s)
    state["settings"], state["manager"] = s, m
    m.start()
    yield
    m.stop()


app = FastAPI(title="Lensmon AI inference service", version="1.0.0", lifespan=lifespan, docs_url=None, redoc_url=None)


@app.get("/health")
def health():
    return state["manager"].health()


@app.get("/metrics", response_class=PlainTextResponse)
def metrics():
    m: Manager = state["manager"]
    lines = [
        "# TYPE lensmon_ai_cameras gauge", f"lensmon_ai_cameras {len(m.workers)}",
        "# TYPE lensmon_ai_events_sent_total counter", f"lensmon_ai_events_sent_total {m.api.sent}",
        "# TYPE lensmon_ai_events_dropped_total counter", f"lensmon_ai_events_dropped_total {m.api.dropped}",
        "# TYPE lensmon_ai_event_queue gauge", f"lensmon_ai_event_queue {len(m.api.queue)}",
        "# TYPE lensmon_ai_camera_fps gauge", "# TYPE lensmon_ai_inference_ms gauge",
    ]
    for w in m.workers.values():
        s = w.status()
        lines.append(f'lensmon_ai_camera_fps{{camera="{w.cam_id}"}} {s["fps"]}')
        if s["inferenceMs"]:
            lines.append(f'lensmon_ai_inference_ms{{camera="{w.cam_id}"}} {s["inferenceMs"]}')
    return "\n".join(lines) + "\n"


def _authorise(request: Request) -> None:
    s: Settings = state["settings"]
    if not hmac.compare_digest(request.headers.get("authorization", "").encode(), f"Bearer {s.token}".encode()):
        raise HTTPException(401, "unauthorised")


@app.get("/v1/live")
def live(request: Request, cameras: str = ""):
    """Newest boxes and zone states for the live view. The API checks who may see which camera."""
    _authorise(request)
    return {"cameras": state["manager"].live([c for c in cameras.split(",") if c][:64])}


@app.post("/v1/detect")
async def detect(request: Request):
    """Runs the detector on one JPEG/PNG (request body). For evaluation and support, not for cameras."""
    _authorise(request)
    body = await request.body()
    if len(body) > 8 << 20:
        raise HTTPException(413, "image too large")
    img = cv2.imdecode(np.frombuffer(body, np.uint8), cv2.IMREAD_COLOR)
    if img is None:
        raise HTTPException(400, "not an image")
    dets, ms = state["manager"].detector.detect(img)
    return {"inferenceMs": round(ms, 1), "detections": [{"label": d.label, "confidence": round(d.confidence, 4), "box": d.box} for d in dets]}


@app.post("/v1/quality")
async def quality(request: Request):
    """Picture quality of one photo, for cameras that AI does not watch."""
    _authorise(request)
    body = await request.body()
    if len(body) > 8 << 20:
        raise HTTPException(413, "image too large")
    img = cv2.imdecode(np.frombuffer(body, np.uint8), cv2.IMREAD_COLOR)
    if img is None:
        raise HTTPException(400, "not an image")
    return await run_in_threadpool(one_picture, img)


def _features():
    f = state["manager"].features()
    if f is None:
        raise HTTPException(503, "the picture model is not installed")
    return f


@app.post("/v1/features")
async def features(request: Request):
    """One cut-out person (JPEG) as numbers, for learning clothing checks. The photo is not kept."""
    _authorise(request)
    body = await request.body()
    if len(body) > 8 << 20:
        raise HTTPException(413, "image too large")
    img = cv2.imdecode(np.frombuffer(body, np.uint8), cv2.IMREAD_COLOR)
    if img is None:
        raise HTTPException(400, "not an image")
    f = await run_in_threadpool(_features)
    v = await run_in_threadpool(f, img)
    return {"model": f.key, "features": base64.b64encode(v.astype("<f2").tobytes()).decode()}


@app.post("/v1/clothing/train")
async def clothing_train(request: Request):
    """Learns and honestly tests one classifier per item. Body: features (base64 half floats, 3 parts per photo), groups, items."""
    _authorise(request)
    body = await request.body()
    if len(body) > 40 << 20:
        raise HTTPException(413, "too many photos")
    try:
        d = json.loads(body)
        groups = [str(g) for g in d["groups"]]
        x = np.frombuffer(base64.b64decode(d["features"]), "<f2").reshape(len(groups), 3, DIM).astype(np.float32)
        items = {k: v for k, v in d["items"].items() if k in ITEMS and len(v) == len(groups)}
    except (KeyError, ValueError, TypeError, AttributeError) as e:
        raise HTTPException(400, "bad training data") from e

    def work() -> dict:
        out = {}
        for item, marks in items.items():
            i = [n for n, m in enumerate(marks) if m in ("yes", "no", "not_visible")]
            out[item] = train(x[i, ITEMS[item]], [marks[n] for n in i], [groups[n] for n in i])
        return out
    return {"items": await run_in_threadpool(work)}
