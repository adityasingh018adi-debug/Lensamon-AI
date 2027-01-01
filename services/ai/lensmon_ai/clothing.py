"""Clothing checks (cap or hairnet, uniform, shoes, mask, gloves) learned from a company's own marked photos.

A general, openly licensed picture model (SigLIP 2, Apache-2.0) turns three parts of a person (head, body, feet) into
numbers. A small classifier per item, trained only on that company's photos, decides "missing" or "not missing".
Nothing identifies a person: no face is compared with another, and nothing is kept per person.

Honest testing: accuracy is measured only on photos the classifier has not seen, taken at other times than the ones it
learned from, and the alert threshold is chosen without looking at the photos it is tested on.
"""
from __future__ import annotations

import base64
import threading
import time
from pathlib import Path

import cv2
import numpy as np
import onnxruntime as ort

from .detector import resolve_model

ITEMS = {"head": 0, "mask": 0, "uniform": 1, "gloves": 1, "shoes": 2}  # item -> part of the person it is judged on
PARTS = ((0.0, 0.34), (0.15, 0.75), (0.78, 1.0))  # head, body, feet: share of the cut-out's height
DIM = 768
REF_HEIGHT = 230        # every cut-out is brought down to this height, so near photos look like live pictures
MIN_PERSON_PX = 170     # smaller people are not judged
MIN_EACH = 100          # photos with and without an item
MIN_GROUPS = 5          # different camera-hours; fewer would test on near-copies
MAX_FALSE = 0.05        # the threshold allows at most this share of wrong reports while learning
PASS_CAUGHT, PASS_PRECISION = 0.85, 0.90  # docs/05-ppe-and-hygiene-plan.md, section 7
WINDOW, NEED, SHARE = 10, 5, 0.8  # live: this many last looks, at least this many, this share must say "missing"


class Features:
    def __init__(self, path: Path, threads: int = 1):
        self.info = resolve_model(path)
        o = ort.SessionOptions()
        # One thread: clothing checks may never take more than one processor core away from finding people.
        o.intra_op_num_threads = threads
        o.add_session_config_entry("session.intra_op.allow_spinning", "0")
        self.session = ort.InferenceSession(str(path), o, providers=ort.get_available_providers())
        self.name = self.session.get_inputs()[0].name
        outs = [x.name for x in self.session.get_outputs()]
        self.out = outs.index("pooler_output") if "pooler_output" in outs else -1
        self.key = f"{self.info.key}:{self.info.sha256[:12]}:v1"  # v1: the way people are cut up below
        self.lock = threading.Lock()
        self.rest_until = 0.0

    def __call__(self, cutout: np.ndarray, parts: tuple[int, ...] = (0, 1, 2)) -> np.ndarray:
        x = np.stack([_part(cutout, p) for p in parts])
        with self.lock:
            t = time.monotonic()
            f = self.session.run(None, {self.name: x})[self.out].astype(np.float32)
            # Live checks use at most about half of one processor core, whatever the number of cameras.
            self.rest_until = 2 * time.monotonic() - t
        return f / (np.linalg.norm(f, axis=1, keepdims=True) + 1e-9)


def busy(f: Features) -> bool:
    return f.lock.locked() or time.monotonic() < f.rest_until


def _part(img: np.ndarray, part: int) -> np.ndarray:
    """One part of a person, squared with grey and made ready for the model."""
    h, w = img.shape[:2]
    if h > REF_HEIGHT:
        img = cv2.resize(img, (max(1, round(w * REF_HEIGHT / h)), REF_HEIGHT), interpolation=cv2.INTER_AREA)
        h, w = img.shape[:2]
    a, b = PARTS[part]
    c = img[int(a * h):max(int(a * h) + 1, int(b * h))]
    s = max(c.shape[:2])
    sq = np.full((s, s, 3), 114, np.uint8)
    y, x = (s - c.shape[0]) // 2, (s - c.shape[1]) // 2
    sq[y:y + c.shape[0], x:x + c.shape[1]] = c
    rgb = cv2.cvtColor(cv2.resize(sq, (224, 224), interpolation=cv2.INTER_LINEAR), cv2.COLOR_BGR2RGB)
    return rgb.transpose(2, 0, 1).astype(np.float32) / 127.5 - 1


def cut(frame: np.ndarray, box: tuple[float, float, float, float]) -> np.ndarray | None:
    """The same cut-out as the training photos (apps/api/src/hygiene/training.ts). None when the person cannot be judged."""
    H, W = frame.shape[:2]
    if (box[3] - box[1]) * H < MIN_PERSON_PX or box[1] <= 0.005:
        return None
    pw, ph = (box[2] - box[0]) * 0.1, (box[3] - box[1]) * 0.08
    x1, y1, x2, y2 = max(0.0, box[0] - pw), max(0.0, box[1] - ph), min(1.0, box[2] + pw), min(1.0, box[3] + ph)
    c = frame[int(y1 * H):int(y2 * H), int(x1 * W):int(x2 * W)]
    return c if min(c.shape[:2]) >= 24 else None


# ------------------------------------------------------------------ learning

def _fit(x: np.ndarray, y: np.ndarray, reg: float = 0.1) -> tuple[np.ndarray, float]:
    """Logistic regression with both answers weighing the same (Newton's method)."""
    n = len(y)
    a = np.hstack([x, np.ones((n, 1), x.dtype)]).astype(np.float64)
    weight = np.where(y, n / (2 * y.sum()), n / (2 * (~y).sum()))
    w, r = np.zeros(a.shape[1]), np.full(a.shape[1], reg)
    r[-1] = 1e-6
    for _ in range(25):
        p = 1 / (1 + np.exp(-np.clip(a @ w, -30, 30)))
        step = np.linalg.solve((a * (weight * p * (1 - p))[:, None]).T @ a + np.diag(r + 1e-9), a.T @ (weight * (p - y)) + r * w)
        w -= step
        if np.abs(step).max() < 1e-5:
            break
    return w[:-1].astype(np.float32), float(w[-1])


def _folds(groups: np.ndarray, y: np.ndarray, k: int) -> np.ndarray:
    """Whole camera-hours go to one fold, spread so every fold gets some of both answers."""
    fold, load = np.zeros(len(groups), int), np.zeros((k, 2))
    names = np.unique(groups)
    counts = {g: np.array([(~y[groups == g]).sum(), y[groups == g].sum()]) for g in names}
    total = np.maximum(1, [(~y).sum(), y.sum()])
    for g in sorted(names, key=lambda g: (-counts[g].sum(), g)):
        i = int(np.argmin(((load + counts[g]) / total).max(1) + 1e-6 * load.sum(1)))
        load[i] += counts[g]
        fold[groups == g] = i
    return fold


def _unseen(x: np.ndarray, y: np.ndarray, groups: np.ndarray, k: int) -> np.ndarray:
    """A score for every photo from a classifier that did not learn from it (or from its camera-hour)."""
    fold, s = _folds(groups, y, k), np.full(len(y), np.nan)
    for i in range(k):
        t = fold == i
        if t.any() and 0 < y[~t].sum() < (~t).sum():
            w, b = _fit(x[~t], y[~t])
            s[t] = x[t] @ w + b
    return s


def _threshold(s: np.ndarray, kind: np.ndarray) -> float:
    """Lowest score to report, so that neither worn nor hidden items are reported too often."""
    limit = -np.inf
    for k in (0, 2):
        v = np.sort(s[(kind == k) & ~np.isnan(s)])
        if len(v):
            limit = max(limit, v[max(0, int(np.ceil(len(v) * (1 - MAX_FALSE))) - 1)])
    return float(limit) + 1e-6


def train(x: np.ndarray, marks: list[str], groups: list[str]) -> dict:
    """x: features of the part this item is judged on. marks: yes (worn), no (missing), not_visible."""
    kind = np.array([{"yes": 0, "no": 1, "not_visible": 2}[m] for m in marks])
    worn, missing = int((kind == 0).sum()), int((kind == 1).sum())
    if worn < MIN_EACH or missing < MIN_EACH:
        return {"error": "too_few"}
    g = np.array(groups)
    # Both answers must come from several times, or the test would only recognise one moment again.
    if min(len(set(g[kind == 0])), len(set(g[kind == 1]))) < MIN_GROUPS:
        return {"error": "same_time"}
    y = kind == 1
    fold, hit = _folds(g, y, 5), np.zeros(len(y), bool)
    for i in range(5):
        t = fold == i
        if not t.any():
            continue
        # The threshold comes from the learning photos only, then it is tried on photos kept apart.
        limit = _threshold(_unseen(x[~t], y[~t], g[~t], 4), kind[~t])
        w, b = _fit(x[~t], y[~t])
        hit[t] = x[t] @ w + b >= limit
    caught = float(hit[kind == 1].mean())
    false = max(float(hit[kind == k].mean()) for k in (0, 2) if (kind == k).any())
    precision = caught / (caught + false) if caught + false else 0.0  # as if half the people had the item missing
    w, b = _fit(x, y)
    limit = _threshold(_unseen(x, y, g, 5), kind)
    return {"with": worn, "without": missing, "caughtPct": round(caught * 100, 1), "falseAlarmPct": round(false * 100, 1),
            "passed": caught >= PASS_CAUGHT and precision >= PASS_PRECISION,
            "weights": {"w": base64.b64encode(w.astype("<f4").tobytes()).decode(), "b": b, "limit": limit}}


# ------------------------------------------------------------------ live use

class Check:
    """One item's classifier as sent by the API."""
    def __init__(self, item: str, d: dict):
        self.item, self.part, self.b, self.limit = item, ITEMS[item], float(d["b"]), float(d["limit"])
        self.w = np.frombuffer(base64.b64decode(d["w"]), "<f4")
        if self.w.shape != (DIM,):
            raise ValueError("bad clothing weights")

    def missing(self, f: np.ndarray) -> bool:
        return bool(f @ self.w + self.b >= self.limit)


def decide(votes: list[bool]) -> bool:
    return len(votes) >= NEED and sum(votes) >= SHARE * len(votes)
