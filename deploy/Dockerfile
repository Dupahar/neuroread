# Multi-stage build: frontend (Node) -> slim Python runtime. CPU inference by default (a 30-min EEG takes
# seconds-to-a-minute on CPU); build with --build-arg TORCH_INDEX=https://download.pytorch.org/whl/cu128 for GPU hosts.
FROM node:22-alpine AS web
WORKDIR /web
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

FROM python:3.12-slim
ARG TORCH_INDEX=https://download.pytorch.org/whl/cpu
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 NEUROREAD_ENV=production \
    NEUROREAD_VAR_DIR=/data NEUROREAD_MODEL_BUNDLE=/app/models/bundles/current NEUROREAD_FRONTEND_DIST=/app/frontend/dist
RUN useradd --create-home --uid 10001 neuroread
WORKDIR /app
COPY backend/requirements.txt backend/requirements.txt
RUN pip install --no-cache-dir torch --index-url ${TORCH_INDEX} && pip install --no-cache-dir -r backend/requirements.txt
COPY backend/neuroread backend/neuroread
COPY scripts/serve.py scripts/serve.py
ENV PYTHONPATH=/app/backend
COPY models/bundles/current models/bundles/current
COPY --from=web /web/dist frontend/dist
RUN mkdir -p /data && chown neuroread /data
USER neuroread
VOLUME ["/data"]
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s CMD python -c "import urllib.request;urllib.request.urlopen('http://127.0.0.1:8000/api/health')" || exit 1
CMD ["python", "scripts/serve.py", "--host", "0.0.0.0", "--port", "8000", "--no-browser"]
