"""Settings from environment variables."""
from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


@dataclass(frozen=True)
class Settings:
    api_url: str
    token: str
    rtsp_read_url: str
    model_path: Path
    sample_fps: float
    max_cameras: int
    threads: int
    sync_interval: float
    stale_after: float
    snapshot_width: int
    high_max: int = 2  # cameras that may use the closer, slower model

    @staticmethod
    def from_env() -> "Settings":
        token = os.environ.get("AI_SERVICE_TOKEN", "")
        if len(token) < 24:
            raise SystemExit("AI_SERVICE_TOKEN (at least 24 characters, same value as the API) is required")
        model = Path(os.environ.get("LENSMON_MODEL", ROOT / "models" / "yolox_tiny.onnx"))
        return Settings(
            api_url=os.environ.get("LENSMON_API_URL", "http://127.0.0.1:4000").rstrip("/"),
            token=token,
            rtsp_read_url=os.environ.get("MEDIA_RTSP_READ_URL", "rtsp://127.0.0.1:8554").rstrip("/"),
            model_path=model,
            sample_fps=float(os.environ.get("AI_SAMPLE_FPS", "2")),
            max_cameras=int(os.environ.get("AI_MAX_CAMERAS", "32")),
            threads=int(os.environ.get("AI_THREADS", "0")),
            sync_interval=float(os.environ.get("AI_SYNC_INTERVAL", "30")),
            stale_after=float(os.environ.get("AI_STALE_AFTER", "15")),
            snapshot_width=int(os.environ.get("AI_SNAPSHOT_WIDTH", "960")),
            high_max=int(os.environ.get("AI_HIGH_MAX", "2")),
        )
