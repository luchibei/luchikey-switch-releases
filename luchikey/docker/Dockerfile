# LuchiKey Switch build environment.
#
# One image for both jobs:
#   - running the Rust and frontend test suites on Linux
#   - cross-compiling the Windows (x86_64-pc-windows-gnu) build and its NSIS installer
#
# Nothing is installed on the host: the Rust toolchain, MinGW-w64, NSIS and Node.js
# all live in this image. See luchikey/README.md for how it is used.
FROM rust:1.95-bookworm

ENV DEBIAN_FRONTEND=noninteractive

# Linux Tauri build dependencies (same list as upstream CI) + Windows cross toolchain.
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        build-essential pkg-config libssl-dev \
        libgtk-3-dev librsvg2-dev libayatana-appindicator3-dev \
        libwebkit2gtk-4.1-dev libsoup-3.0-dev \
        mingw-w64 nsis \
        rsync git curl ca-certificates xz-utils unzip \
    && rm -rf /var/lib/apt/lists/*

# Rust std for Windows needs the posix thread flavour of MinGW for C++ dependencies.
RUN update-alternatives --set x86_64-w64-mingw32-gcc /usr/bin/x86_64-w64-mingw32-gcc-posix \
    && update-alternatives --set x86_64-w64-mingw32-g++ /usr/bin/x86_64-w64-mingw32-g++-posix

# Install the toolchain under the exact name rust-toolchain.toml asks for ("1.95"),
# otherwise rustup downloads it again on every container start.
RUN rustup toolchain install 1.95 --profile minimal \
        --component rustfmt --component clippy \
        --target x86_64-pc-windows-gnu \
    && rustup default 1.95

# Pinned tool versions. To move one forward, change the version and its SHA-256 together:
# - nextest: hash the release tarball named below (get.nexte.st/latest/linux redirects to it).
# - Node.js: the hash is the linux-x64.tar.xz line of nodejs.org/dist/vX.Y.Z/SHASUMS256.txt.
ARG NEXTEST_VERSION=0.9.152
ARG NEXTEST_SHA256=d039b43c3e0958441b6ad0a39c8884d018b3d2e8fb9928f209074b1100b5e17a
ARG NODE_VERSION=20.20.2
ARG NODE_SHA256=df770b2a6f130ed8627c9782c988fda9669fa23898329a61a871e32f965e007d
ARG PNPM_VERSION=10.12.3

# cargo-nextest: upstream's test suite relies on one process per test (tests change
# process-wide environment such as the home-directory override).
RUN set -eux; \
    file="cargo-nextest-${NEXTEST_VERSION}-x86_64-unknown-linux-gnu.tar.gz"; \
    curl -fsSL -o "/tmp/$file" \
        "https://github.com/nextest-rs/nextest/releases/download/cargo-nextest-${NEXTEST_VERSION}/$file"; \
    echo "${NEXTEST_SHA256}  /tmp/$file" | sha256sum -c -; \
    tar -xzf "/tmp/$file" -C /usr/local/cargo/bin; \
    rm -f "/tmp/$file"; \
    cargo nextest --version

# Node.js 20 LTS (the line upstream CI uses), checksum-verified, plus pnpm.
RUN set -eux; \
    file="node-v${NODE_VERSION}-linux-x64.tar.xz"; \
    curl -fsSL -o "/tmp/$file" "https://nodejs.org/dist/v${NODE_VERSION}/$file"; \
    echo "${NODE_SHA256}  /tmp/$file" | sha256sum -c -; \
    tar -xJf "/tmp/$file" -C /usr/local --strip-components=1; \
    rm -f "/tmp/$file"; \
    npm install -g "pnpm@${PNPM_VERSION}"; \
    node --version; pnpm --version

# Build output and the working copy live in named volumes, not in the bind-mounted source.
ENV CARGO_TARGET_DIR=/build/target \
    CARGO_TERM_COLOR=never \
    CI=true

# Installer tooling, kept in its own layer so the toolchain layers above stay cached.
# - Debian ships NSIS 3.08; Tauri's installer template also includes Win\RestartManager.nsh,
#   which NSIS added in 3.09. It is a plain header (constants and macros), identical in
#   NSIS 3.10 to 3.13, so take it from the official mirror at a pinned tag and check its hash.
# - 7-Zip lists the finished installer's contents (build-windows.sh checks them).
RUN apt-get update \
    && apt-get install -y --no-install-recommends p7zip-full \
    && rm -rf /var/lib/apt/lists/* \
    && curl -fsSL -o /usr/share/nsis/Include/Win/RestartManager.nsh \
        https://raw.githubusercontent.com/kichik/nsis/v313/Include/Win/RestartManager.nsh \
    && echo "67149978412da9b283e2e1abe48a360093df9caf6363373e2cabe463978b7c0e  /usr/share/nsis/Include/Win/RestartManager.nsh" \
        | sha256sum -c -

WORKDIR /work
