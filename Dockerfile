# Slipstream control plane + web console. The agentgateway binary is pinned to
# 1.8.0 so apply --validate-only and the optional data-plane service use the
# same release the adapter renders for.

FROM node:22-alpine AS web-builder
WORKDIR /workspace
COPY web/package.json web/package-lock.json ./web/
RUN cd web && npm ci
COPY web ./web
RUN cd web && npm run build

FROM python:3.12-slim AS runtime
ARG AG_VERSION=1.8.0
ARG AG_ARCH=amd64
ARG AGENTGATEWAY_DOWNLOAD_URL=""
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PYTHONPATH=/app/api/src \
    SLIPSTREAM_WEB_DIST_DIR=/app/web/dist \
    SLIPSTREAM_DATA_PLANE_CONFIG_DIR=/data/ag-config \
    SLIPSTREAM_AG_BINARY=/usr/local/bin/agentgateway

RUN apt-get update \
    && apt-get install -y --no-install-recommends curl ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && url="${AGENTGATEWAY_DOWNLOAD_URL:-https://github.com/agentgateway/agentgateway/releases/download/v${AG_VERSION}/agentgateway-linux-${AG_ARCH}}" \
    && (curl -fL --retry 1 --connect-timeout 8 --max-time 90 -o /usr/local/bin/agentgateway "$url" \
        || curl -fL --retry 3 --connect-timeout 10 --max-time 300 -o /usr/local/bin/agentgateway "https://gh-proxy.com/$url") \
    && chmod 0755 /usr/local/bin/agentgateway \
    && /usr/local/bin/agentgateway --version

WORKDIR /app
COPY api/pyproject.toml /app/api/pyproject.toml
COPY api/src /app/api/src
# Alembic files live beside src, not inside the installed package; startup runs
# `alembic upgrade head` from l04_repo.base, so both must be in the image.
COPY api/alembic.ini /app/api/alembic.ini
COPY api/alembic /app/api/alembic
COPY api/scripts /app/api/scripts
# Resolve Python dependencies at build time. The default PyPI attempt is bounded
# (15s socket timeout, 45s overall to also catch a slow trickle) and then retries
# once through a domestic mirror. For a private index, pass PIP_INDEX_URL and,
# only if desired, an explicit PIP_FALLBACK_INDEX_URL (or empty to disable it).
ARG PIP_INDEX_URL=
ARG PIP_FALLBACK_INDEX_URL=auto
ARG PIP_TIMEOUT_SECONDS=15
ARG PIP_PRIMARY_TIMEOUT_SECONDS=45
ARG PIP_FALLBACK_TIMEOUT_SECONDS=300
COPY docker-pip-install.sh /usr/local/bin/slipstream-pip-install
RUN chmod 0755 /usr/local/bin/slipstream-pip-install \
    && /usr/local/bin/slipstream-pip-install -e /app/api
COPY --from=web-builder /workspace/web/dist /app/web/dist
COPY entrypoint.sh /usr/local/bin/slipstream-entrypoint
RUN chmod 0755 /usr/local/bin/slipstream-entrypoint \
    && useradd --create-home --uid 10001 slipstream \
    && mkdir -p /data/ag-config \
    && chown -R slipstream:slipstream /app /data
USER slipstream
WORKDIR /app/api
EXPOSE 3700
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s --retries=6 \
    CMD curl -fsS http://127.0.0.1:3700/api/v1/health || exit 1
ENTRYPOINT ["/usr/local/bin/slipstream-entrypoint"]
CMD ["uvicorn", "server:create_app", "--factory", "--host", "0.0.0.0", "--port", "3700", "--no-server-header"]
