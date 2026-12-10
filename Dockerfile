FROM golang:1.26-alpine AS build

WORKDIR /src
COPY go.mod go.sum ./
COPY third_party ./third_party
RUN go mod download
COPY . .
ARG VERSION=dev
RUN CGO_ENABLED=0 go build -tags nogui,grpcnotrace -trimpath \
      -ldflags "-s -w -X main.version=${VERSION}" -o /out/magpie . \
    && mkdir -p /config/home /config/cache /config/data /config/state

# Debian's glibc runs the vendor CLIs installed by `curl … | bash`.
FROM debian:13-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd -g 65532 nonroot \
    && useradd -u 65532 -g nonroot -d /config/home -s /bin/bash nonroot

# node/npm/npx for MCP servers; uv/uvx for Python MCP servers. Images are
# referenced directly so the build has only two stages.
COPY --link --from=node:24.22.3-trixie-slim /usr/local/bin/node /usr/local/bin/node
COPY --link --from=node:24.22.3-trixie-slim /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/npm
COPY --link --from=ghcr.io/astral-sh/uv:0.13.7 /uv /uvx /usr/local/bin/
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
    && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx \
    && printf '#!/bin/sh\nexec uv run --no-project --quiet python "$@"\n' > /usr/local/bin/python3 \
    && chmod 755 /usr/local/bin/python3 \
    && ln -s python3 /usr/local/bin/python

COPY --link --from=build /out/magpie /magpie
RUN ln -s /magpie /usr/local/bin/magpie
USER nonroot
COPY --link --from=build --chown=65532:65532 /config /config

ENV HOME=/config/home \
    XDG_CONFIG_HOME=/config \
    XDG_CACHE_HOME=/config/cache \
    XDG_DATA_HOME=/config/data \
    XDG_STATE_HOME=/config/state \
    NPM_CONFIG_UPDATE_NOTIFIER=false \
    UV_PYTHON_PREFERENCE=only-managed \
    UV_PYTHON=3.14 \
    MAGPIE_ADDR=0.0.0.0:3425 \
    MAGPIE_WEB_PROBE_OK=1

VOLUME /config

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD ["/magpie", "healthcheck"]

# One port: the page and the gateway's /v1 routes share it.
EXPOSE 3430

ENTRYPOINT ["/magpie"]
CMD ["web", "--no-open"]
