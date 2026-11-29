# The golem image: the Linux archive of `just dist` on a small Debian.
# The build context is this folder, with the archives next to the Dockerfile as
# golem-amd64.tar.gz and golem-arm64.tar.gz (CI copies them in):
#   docker build -t golem packaging/docker
#
#   docker run -v ./app:/app:ro -v golem-data:/data -e ANTHROPIC_API_KEY=... golem
#
# /app is the definition (config.toml, skills, agents), read-only. /data is the state.
# /run/golem holds the socket. golem writes nowhere else.

# trixie, not bookworm: the archive is built on ubuntu-24.04 (glibc 2.39) and bookworm has 2.36.
FROM debian:trixie-slim

ARG TARGETARCH
ARG VERSION=dev
ARG REVISION=unknown

# The repository has no LICENSE file yet, so the licence is not asserted.
LABEL org.opencontainers.image.title="golem" \
      org.opencontainers.image.description="golem, a personal agent, in a container" \
      org.opencontainers.image.source="https://github.com/MilanPavel/golem" \
      org.opencontainers.image.revision="${REVISION}" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.licenses="NOASSERTION"

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates tini \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --uid 10001 --user-group --home-dir /data --no-create-home --shell /usr/sbin/nologin golem \
    && mkdir -p /opt/golem /app /data /run/golem \
    && chown golem:golem /data /run/golem

# The archive holds one folder, golem-<version>-linux-<arch>/, so its name is dropped.
RUN --mount=type=bind,source=golem-${TARGETARCH}.tar.gz,target=/tmp/golem.tar.gz \
    tar -xzf /tmp/golem.tar.gz -C /opt/golem --strip-components=1

COPY --chmod=755 entrypoint.sh /usr/local/bin/golem-entrypoint

ENV PATH=/opt/golem/bin:$PATH \
    HOME=/data \
    GOLEM_APP=/app \
    GOLEM_HOME=/data \
    GOLEM_RUN=/run/golem \
    GOLEM_PORT=8080

USER golem
WORKDIR /data
VOLUME /data
EXPOSE 8080

# `golem serve` answers /healthz for any Host.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD ["bash", "-c", "exec 3<>/dev/tcp/127.0.0.1/${GOLEM_PORT}; printf 'GET /healthz HTTP/1.0\\r\\nHost: 127.0.0.1:%s\\r\\n\\r\\n' \"$GOLEM_PORT\" >&3; head -n 1 <&3 | grep -q ' 200 '"]

# tini is process 1: it reaps what `golem serve` does not (the MCP servers are grandchildren) and passes
# SIGTERM to `golem serve` alone, which drains and then stops the daemon. No `docker run --init` is needed.
ENTRYPOINT ["/usr/bin/tini", "--", "golem-entrypoint"]
