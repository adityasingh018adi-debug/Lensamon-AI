#!/usr/bin/env sh
# Downloads the pinned YOLOX ONNX models (Apache-2.0, Megvii official releases) and verifies SHA-256 checksums.
#   scripts/fetch_models.sh [yolox_tiny yolox_s ...]     (default: yolox_tiny)
# Needs only python3 (no curl), so it also runs inside the slim Docker image.
set -eu
cd "$(dirname "$0")/.."
[ $# -gt 0 ] || set -- yolox_tiny
exec python3 - "${LENSMON_MODEL_DIR:-models}" "$@" <<'PY'
import hashlib, json, os, sys, urllib.request
dest, keys = sys.argv[1], sys.argv[2:]
os.makedirs(dest, exist_ok=True)
models = json.load(open("models/models.json"))["models"]
def sha(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for b in iter(lambda: f.read(1 << 20), b""): h.update(b)
    return h.hexdigest()
for key in keys:
    if key not in models: sys.exit(f"Unknown model {key}; registered: {', '.join(models)}")
    m, out = models[key], os.path.join(dest, key + ".onnx")
    if not (os.path.exists(out) and sha(out) == m["sha256"]):
        print(f"Downloading {key}", flush=True)
        for attempt in range(3):
            try:
                urllib.request.urlretrieve(m["source_url"], out + ".part"); break
            except OSError as e:
                if attempt == 2: raise
                print(f"retrying after: {e}", flush=True)
        if sha(out + ".part") != m["sha256"]:
            os.remove(out + ".part"); sys.exit(f"Checksum mismatch for {key}")
        os.replace(out + ".part", out)
    print(f"{key} OK", flush=True)
PY
