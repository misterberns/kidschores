# Stage 1: Build dependencies in isolated venv
FROM python:3.13-slim@sha256:168d3a5d10f2152f8e8d77b6843ac82c22a846cfefeef7afdf9aa630404e82a7 AS builder

WORKDIR /build

COPY requirements.txt .
# --uploaded-prior-to P2D skips releases younger than 48 hours. CI gets the same
# minimum age from Safe Chain; without it here, a build can pick up a package
# published hours ago that no test run has seen.
RUN python -m venv /opt/venv && \
    /opt/venv/bin/pip install --no-cache-dir --uploaded-prior-to P2D -r requirements.txt

# Stage 2: Production image
FROM python:3.13-slim@sha256:168d3a5d10f2152f8e8d77b6843ac82c22a846cfefeef7afdf9aa630404e82a7

# Prevent bytecode files and enable unbuffered output
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PYTHONPATH=/app \
    DATABASE_PATH=/app/data/kidschores.db \
    TZ=America/Chicago

WORKDIR /app

# Copy venv from builder
COPY --from=builder /opt/venv /opt/venv
ENV PATH="/opt/venv/bin:$PATH"

# Copy application code
COPY app/ ./app/

# Create non-root user and data directory
RUN groupadd -r kidschores && \
    useradd -r -g kidschores -d /app -s /sbin/nologin kidschores && \
    mkdir -p /app/data && \
    chown -R kidschores:kidschores /app/data

USER kidschores

EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=10s --start-period=15s --retries=3 \
    CMD python -c "import urllib.request; urllib.request.urlopen('http://localhost:8000/api/health')" || exit 1

# Proxy-header trust is governed by $FORWARDED_ALLOW_IPS (uvicorn reads it natively;
# defaults to 127.0.0.1 = fail-closed). Compose sets it to the Docker private ranges.
# Live-update connections stay open, so a stop must not wait for them to end.
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--proxy-headers", "--timeout-graceful-shutdown", "3"]
