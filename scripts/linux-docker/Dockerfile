# A bare Ubuntu machine for Linux checks: only Node.js, Git and sudo. Everything else (build
# tools, WebKitGTK, libVLC, Rust) must be installed by `npm run tauri dev` itself, exactly as on
# a new computer. Used by scripts/linux-docker.mjs.
FROM ubuntu:24.04
ARG NODE_VERSION=22.21.1
ARG UID=1000
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl git sudo xz-utils \
    && curl -fsSL "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-x64.tar.xz" \
       | tar -xJ -C /opt \
    && ln -s /opt/node-v${NODE_VERSION}-linux-x64/bin/* /usr/local/bin/ \
    && apt-get purge -y curl && apt-get autoremove -y && rm -rf /var/lib/apt/lists/*
# The repository is mounted read-only from the host with a different owner.
RUN git config --system --add safe.directory '*'
RUN (userdel -r ubuntu 2>/dev/null || true) \
    && useradd -m -u "${UID}" dev \
    && echo 'dev ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/dev
USER dev
# Owned by `dev` so the optional crate download cache volume is writable.
RUN mkdir -p /home/dev/.cargo/registry
WORKDIR /home/dev
