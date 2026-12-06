"""Evidence snapshots: the frame that triggered a rule, with the zone and detections drawn on."""
from __future__ import annotations

import cv2
import numpy as np

ZONE = (255, 191, 0)      # BGR, electric blue
BOX = (35, 172, 10)       # BGR, green
TEXT_BG = (20, 20, 20)


def snapshot(frame: np.ndarray, boxes: list[tuple[float, float, float, float]], zone: list[tuple[float, float]] | None,
             caption: str, max_width: int = 960, quality: int = 80) -> bytes:
    img = frame.copy()
    h, w = img.shape[:2]
    if zone:
        pts = np.array([[int(x * w), int(y * h)] for x, y in zone], np.int32)
        overlay = img.copy()
        cv2.fillPoly(overlay, [pts], ZONE)
        img = cv2.addWeighted(overlay, 0.15, img, 0.85, 0)
        cv2.polylines(img, [pts], True, ZONE, max(1, w // 400), cv2.LINE_AA)
    for x1, y1, x2, y2 in boxes:
        cv2.rectangle(img, (int(x1 * w), int(y1 * h)), (int(x2 * w), int(y2 * h)), BOX, max(2, w // 320))
    if caption:
        scale = max(0.5, w / 1600)
        (tw, th), _ = cv2.getTextSize(caption, cv2.FONT_HERSHEY_SIMPLEX, scale, 1)
        cv2.rectangle(img, (0, h - th - 14), (min(w, tw + 16), h), TEXT_BG, -1)
        cv2.putText(img, caption, (8, h - 8), cv2.FONT_HERSHEY_SIMPLEX, scale, (255, 255, 255), 1, cv2.LINE_AA)
    if w > max_width:
        img = cv2.resize(img, (max_width, int(h * max_width / w)), interpolation=cv2.INTER_AREA)
    ok, jpg = cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, quality])
    if not ok:
        raise RuntimeError("JPEG encoding failed")
    return jpg.tobytes()
