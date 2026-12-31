"""YOLOX object detector on ONNX Runtime.

Only models listed in models/models.json (official releases, known licence, pinned SHA-256) load,
unless LENSMON_ALLOW_UNLISTED_MODEL is set together with an explicit licence.
Pre/post-processing follows the official YOLOX ONNX demo: letterbox with grey (114) padding,
BGR uint8 values as float, grid decoding over strides 8/16/32, class-aware NMS.
"""
from __future__ import annotations

import hashlib
import json
import logging
import os
import time
from dataclasses import dataclass
from pathlib import Path

import cv2
import numpy as np
import onnxruntime as ort

from .geometry import iou
from .labels import COCO, TRACKED, VEHICLE

REGISTRY = Path(__file__).resolve().parent.parent / "models" / "models.json"


@dataclass(frozen=True)
class Detection:
    label: str
    confidence: float
    box: tuple[float, float, float, float]  # x1, y1, x2, y2 normalised to 0..1

    @property
    def anchor(self) -> tuple[float, float]:
        """Bottom centre of the box: where a person or vehicle touches the ground."""
        return ((self.box[0] + self.box[2]) / 2, self.box[3])

    @property
    def area(self) -> float:
        return max(0.0, self.box[2] - self.box[0]) * max(0.0, self.box[3] - self.box[1])


@dataclass(frozen=True)
class ModelInfo:
    key: str
    name: str
    version: str
    licence: str
    sha256: str
    source_url: str | None
    input_size: int


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def resolve_model(path: Path) -> ModelInfo:
    digest = sha256_file(path)
    reg = json.loads(REGISTRY.read_text())["models"]
    for key, m in reg.items():
        if m["sha256"] == digest:
            return ModelInfo(key, m["name"], m["version"], m["licence"], digest, m["source_url"], int(m["input"]))
    if os.environ.get("LENSMON_ALLOW_UNLISTED_MODEL") == "true" and os.environ.get("LENSMON_MODEL_LICENCE"):
        return ModelInfo(path.stem, path.stem, os.environ.get("LENSMON_MODEL_VERSION", "custom"),
                         os.environ["LENSMON_MODEL_LICENCE"], digest, None, 0)
    raise ValueError(f"{path.name} (sha256 {digest[:12]}…) is not a registered model. Use scripts/fetch_models.sh.")


def _nms(boxes: np.ndarray, scores: np.ndarray, iou: float) -> list[int]:
    x1, y1, x2, y2 = boxes.T
    areas = (x2 - x1) * (y2 - y1)
    order = scores.argsort()[::-1]
    keep: list[int] = []
    while order.size:
        i = int(order[0])
        keep.append(i)
        xx1 = np.maximum(x1[i], x1[order[1:]]); yy1 = np.maximum(y1[i], y1[order[1:]])
        xx2 = np.minimum(x2[i], x2[order[1:]]); yy2 = np.minimum(y2[i], y2[order[1:]])
        inter = np.maximum(0, xx2 - xx1) * np.maximum(0, yy2 - yy1)
        ovr = inter / (areas[i] + areas[order[1:]] - inter + 1e-9)
        order = order[1:][ovr <= iou]
    return keep


class Detector:
    def __init__(self, model_path: str | Path, threads: int = 0, score_floor: float = 0.25, nms_iou: float = 0.45):
        path = Path(model_path)
        self.info = resolve_model(path)
        opts = ort.SessionOptions()
        if threads:
            opts.intra_op_num_threads = threads
        # Frames arrive ~2/s per camera: idle threads must sleep, not spin (spinning cost ~35% of a core per idle pool).
        opts.add_session_config_entry("session.intra_op.allow_spinning", "0")
        opts.add_session_config_entry("session.inter_op.allow_spinning", "0")
        opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
        self.session = ort.InferenceSession(str(path), opts, providers=ort.get_available_providers())
        # Reported in /health and the start-up log, so operators can confirm a GPU build really uses the GPU.
        self.providers = list(self.session.get_providers())
        logging.getLogger("lensmon.ai").info("model %s loaded; providers: %s", path.name, ", ".join(self.providers))
        inp = self.session.get_inputs()[0]
        self.input_name = inp.name
        h, w = inp.shape[2], inp.shape[3]
        self.input_hw = (int(h), int(w)) if isinstance(h, int) else (self.info.input_size, self.info.input_size)
        self.score_floor = score_floor
        self.nms_iou = nms_iou
        self._grids, self._strides = self._make_grids(self.input_hw)
        self.keep_ids = np.array([i for i, n in enumerate(COCO) if n in TRACKED])

    @staticmethod
    def _make_grids(hw: tuple[int, int]):
        grids, strides = [], []
        for s in (8, 16, 32):
            hs, ws = hw[0] // s, hw[1] // s
            xv, yv = np.meshgrid(np.arange(ws), np.arange(hs))
            g = np.stack((xv, yv), 2).reshape(1, -1, 2)
            grids.append(g); strides.append(np.full((*g.shape[:2], 1), s))
        return np.concatenate(grids, 1)[0].astype(np.float32), np.concatenate(strides, 1)[0].astype(np.float32)

    def _preprocess(self, img: np.ndarray) -> tuple[np.ndarray, float]:
        h, w = self.input_hw
        r = min(h / img.shape[0], w / img.shape[1])
        resized = cv2.resize(img, (int(img.shape[1] * r), int(img.shape[0] * r)), interpolation=cv2.INTER_LINEAR)
        padded = np.full((h, w, 3), 114, dtype=np.uint8)
        padded[: resized.shape[0], : resized.shape[1]] = resized
        return np.ascontiguousarray(padded.transpose(2, 0, 1)[None], dtype=np.float32), r

    def detect(self, img_bgr: np.ndarray, min_conf: float | None = None) -> tuple[list[Detection], float]:
        """Returns detections of tracked classes (person, vehicles, bicycle) and inference time in ms."""
        t0 = time.perf_counter()
        blob, ratio = self._preprocess(img_bgr)
        out = self.session.run(None, {self.input_name: blob})[0][0]
        out[:, :2] = (out[:, :2] + self._grids) * self._strides
        out[:, 2:4] = np.exp(out[:, 2:4]) * self._strides
        scores_all = out[:, 4:5] * out[:, 5:]
        scores_all = scores_all[:, self.keep_ids]
        cls_local = scores_all.argmax(1)
        scores = scores_all[np.arange(len(cls_local)), cls_local]
        floor = self.score_floor if min_conf is None else min_conf
        m = scores >= floor
        dets: list[Detection] = []
        if m.any():
            b = out[m, :4]; s = scores[m]; c = self.keep_ids[cls_local[m]]
            xyxy = np.stack([b[:, 0] - b[:, 2] / 2, b[:, 1] - b[:, 3] / 2, b[:, 0] + b[:, 2] / 2, b[:, 1] + b[:, 3] / 2], 1) / ratio
            H, W = img_bgr.shape[:2]
            for cls in np.unique(c):
                idx = np.where(c == cls)[0]
                for k in _nms(xyxy[idx], s[idx], self.nms_iou):
                    x1, y1, x2, y2 = xyxy[idx[k]]
                    box = (float(np.clip(x1 / W, 0, 1)), float(np.clip(y1 / H, 0, 1)), float(np.clip(x2 / W, 0, 1)), float(np.clip(y2 / H, 0, 1)))
                    if box[2] > box[0] and box[3] > box[1]:
                        dets.append(Detection(COCO[int(cls)], float(s[idx[k]]), box))
        dets.sort(key=lambda d: -d.confidence)
        return _merge_vehicle_labels(dets), (time.perf_counter() - t0) * 1000


def zoom_boxes(zones: list[list[tuple[float, float]]], margin: float = 0.25, limit: int = 2) -> list[tuple[float, float, float, float]]:
    """Parts of the picture worth a second, closer look: watched zones with some room around them.

    People seen from above or far away are small; looking at the zone alone makes them larger for the model.
    Zones that already fill most of the picture gain nothing and are left out. At most `limit` (each costs one run).
    """
    out: list[tuple[float, float, float, float]] = []
    for z in zones:
        xs, ys = [p[0] for p in z], [p[1] for p in z]
        mx, my = margin * (max(xs) - min(xs)) + 0.03, margin * (max(ys) - min(ys)) + 0.03
        b = (max(0.0, min(xs) - mx), max(0.0, min(ys) - my), min(1.0, max(xs) + mx), min(1.0, max(ys) + my))
        if max(b[2] - b[0], b[3] - b[1]) <= 0.8 and b not in out:
            out.append(b)
    return out[:limit]


def detect_zoomed(detector: "Detector", img: np.ndarray, parts: list[tuple[float, float, float, float]], min_conf: float) -> tuple[list[Detection], float]:
    """Detections in the whole picture, plus those found by looking closer at each part."""
    dets, ms = detector.detect(img, min_conf=min_conf)
    H, W = img.shape[:2]
    for x1, y1, x2, y2 in parts:
        crop = img[int(y1 * H):int(y2 * H), int(x1 * W):int(x2 * W)]
        if min(crop.shape[:2]) < 32:
            continue
        more, t = detector.detect(crop, min_conf=min_conf)
        ms += t
        w, h = x2 - x1, y2 - y1
        for d in more:
            b = (x1 + d.box[0] * w, y1 + d.box[1] * h, x1 + d.box[2] * w, y1 + d.box[3] * h)
            # Cut off by the edge of the part: the whole-picture run sees all of it.
            if (d.box[0] < 0.01 and x1 > 0) or (d.box[1] < 0.01 and y1 > 0) or (d.box[2] > 0.99 and x2 < 1) or (d.box[3] > 0.99 and y2 < 1):
                continue
            dets.append(Detection(d.label, d.confidence, b))
    if parts:
        dets.sort(key=lambda d: -d.confidence)
        kept: list[Detection] = []
        for d in dets:
            if not any(k.label == d.label and _same(k.box, d.box) for k in kept):
                kept.append(d)
        dets = _merge_vehicle_labels(kept)
    return dets, ms


def _same(a: tuple[float, float, float, float], b: tuple[float, float, float, float]) -> bool:
    if iou(a, b) >= 0.45:
        return True
    # One box is mostly inside the other: a part of the same person.
    ix, iy = min(a[2], b[2]) - max(a[0], b[0]), min(a[3], b[3]) - max(a[1], b[1])
    small = min((a[2] - a[0]) * (a[3] - a[1]), (b[2] - b[0]) * (b[3] - b[1]))
    return ix > 0 and iy > 0 and ix * iy >= 0.75 * small


def _merge_vehicle_labels(dets: list[Detection], overlap: float = 0.7) -> list[Detection]:
    """The model often reports one vehicle as both "car" and "truck"; keep only the most confident."""
    kept: list[Detection] = []
    for d in dets:  # sorted by confidence, highest first
        if d.label in VEHICLE and any(k.label in VEHICLE and iou(k.box, d.box) >= overlap for k in kept):
            continue
        kept.append(d)
    return kept
