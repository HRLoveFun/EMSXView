# ==============================================================
# EMSXView MarketView – standalone FastAPI microservice (:8001)
#
# Build from the repository root (MarketView imports the monorepo
# packages platform_data/ and data_access/, so the build context must
# include them):
#
#   docker build -f MarketView/Dockerfile .
#
# docker-compose in backend/ already wires this context/dockerfile.
# ==============================================================

FROM python:3.11-slim

# Runtime probe for HEALTHCHECK
RUN apt-get update && apt-get install -y --no-install-recommends \
        curl \
    && rm -rf /var/lib/apt/lists/*

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PYTHONFAULTHANDLER=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

# ── Python dependencies ───────────────────────────────────────
# requirements.txt keeps `-e ../platform_data` for local editable installs.
# Inside the image platform_data is installed as a regular package so the
# runtime layer does not depend on a build-time source tree.
WORKDIR /build
COPY MarketView/requirements.txt /build/MarketView/requirements.txt
COPY platform_data /build/platform_data
RUN sed '/^-e /d' /build/MarketView/requirements.txt > /build/requirements.docker.txt \
    && pip install --no-cache-dir --upgrade pip \
    && pip install --no-cache-dir -r /build/requirements.docker.txt \
    && pip install --no-cache-dir /build/platform_data

# ── Application ───────────────────────────────────────────────
# data_access is a plain top-level package (no pyproject), resolved via
# PYTHONPATH. MarketView itself stays at /app/MarketView so the existing
# `import config` / `import routers.*` layout resolves unchanged.
WORKDIR /app
COPY data_access /app/data_access
COPY MarketView /app/MarketView

# Non-root runtime user
RUN groupadd -r emsxview && useradd -r -g emsxview emsxview \
    && mkdir -p /app/logs /data \
    && chown -R emsxview:emsxview /app

ENV PYTHONPATH=/app \
    MARKETVIEW_HOST=0.0.0.0 \
    MARKETVIEW_PORT=8001 \
    EMSXVIEW_HANDOFF_BACKEND=redis \
    EMSXVIEW_DATA_DIR=/data

WORKDIR /app/MarketView
USER emsxview

EXPOSE 8001

HEALTHCHECK --interval=30s --timeout=10s --start-period=20s --retries=3 \
    CMD curl -f http://localhost:8001/openapi.json || exit 1

CMD ["python", "main.py"]
