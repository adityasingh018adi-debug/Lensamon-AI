# Lensmon AI inference service. Build context: services/ai
#   docker build -t lensmon-ai:1.0.0 services/ai
# The YOLOX model (Apache-2.0) is downloaded at build time and its SHA-256 checked against models/models.json.
FROM python:3.13-slim

# ffmpeg reads camera streams from the media gateway (run as a separate process, not linked).
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY requirements.txt ./
# ONNX Runtime build: CPU by default. For NVIDIA GPUs build with
#   --build-arg ORT_PACKAGE="onnxruntime-gpu[cuda,cudnn]==1.32.0"   (see deploy/docker-compose.gpu.yml)
# The detector uses every provider the installed runtime offers (CUDA first when present).
ARG ORT_PACKAGE="onnxruntime==1.32.0"
RUN grep -v '^onnxruntime' requirements.txt > /tmp/req.txt \
    && pip install --no-cache-dir -r /tmp/req.txt "${ORT_PACKAGE}" && rm /tmp/req.txt

ARG LENSMON_MODELS="yolox_tiny"
COPY models/models.json models/models.json
COPY scripts scripts
# Always included: the closer model for chosen cameras, and the picture model behind clothing checks.
RUN sh scripts/fetch_models.sh ${LENSMON_MODELS} yolox_s siglip2_vision

COPY lensmon_ai lensmon_ai
RUN useradd --system --uid 10001 lensmon && chown -R lensmon /app
USER lensmon

ENV PYTHONUNBUFFERED=1 LENSMON_MODEL=/app/models/yolox_tiny.onnx
EXPOSE 8100
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD python3 -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8100/health', timeout=4)" || exit 1
CMD ["uvicorn", "lensmon_ai.app:app", "--host", "0.0.0.0", "--port", "8100", "--no-access-log"]
