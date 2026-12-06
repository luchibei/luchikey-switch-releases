#!/usr/bin/env bash
# Run a command inside the LuchiKey Switch build container.
#
#   luchikey/docker/run.sh 'cargo nextest run --manifest-path src-tauri/Cargo.toml'
#
# The repository is mounted read-only at /src and copied into the /work volume before the
# command runs, so builds never write into the checkout (and are not slowed down by the
# Windows bind mount). Build output lands in the luchikey-switch-target volume.
#
# Environment:
#   LUCHIKEY_BUILD_IMAGE   image tag (default luchikey-switch-build:1)
#   LUCHIKEY_OUT_DIR       host directory mounted at /out for build artifacts (optional)
#   LUCHIKEY_WORK_VOLUME   working-copy volume (default luchikey-switch-work); use another
#                          name to keep a second checkout (e.g. a pristine baseline) apart
#   LUCHIKEY_TARGET_VOLUME cargo target volume (default luchikey-switch-target)
set -euo pipefail

if [ "$#" -lt 1 ]; then
  echo "usage: $0 '<command to run in the container>'" >&2
  exit 2
fi

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo_root="$(cd "$script_dir/../.." && pwd)"
# Git Bash on Windows: Docker needs the Windows form of the path (E:/...).
if command -v cygpath >/dev/null 2>&1; then
  repo_root="$(cygpath -m "$repo_root")"
fi

image="${LUCHIKEY_BUILD_IMAGE:-luchikey-switch-build:1}"
work_volume="${LUCHIKEY_WORK_VOLUME:-luchikey-switch-work}"
target_volume="${LUCHIKEY_TARGET_VOLUME:-luchikey-switch-target}"

mounts=(
  -v "$repo_root:/src:ro"
  -v "$work_volume:/work"
  -v "luchikey-switch-cargo-registry:/usr/local/cargo/registry"
  -v "luchikey-switch-cargo-git:/usr/local/cargo/git"
  -v "$target_volume:/build/target"
  -v "luchikey-switch-pnpm-store:/root/.local/share/pnpm"
)
if [ -n "${LUCHIKEY_OUT_DIR:-}" ]; then
  out_dir="$LUCHIKEY_OUT_DIR"
  mkdir -p "$out_dir"
  if command -v cygpath >/dev/null 2>&1; then
    out_dir="$(cygpath -m "$out_dir")"
  fi
  mounts+=(-v "$out_dir:/out")
fi

extra_env=()
if [ -n "${TAURI_SIGNING_PRIVATE_KEY:-}" ]; then
  extra_env+=(-e TAURI_SIGNING_PRIVATE_KEY)
fi
if [ -n "${TAURI_SIGNING_PRIVATE_KEY_PASSWORD:-}" ]; then
  extra_env+=(-e TAURI_SIGNING_PRIVATE_KEY_PASSWORD)
fi
if [ -n "${PREV_SETUP_SHA256:-}" ]; then
  extra_env+=(-e PREV_SETUP_SHA256)
fi
if [ -n "${BUILD_APPIMAGE:-}" ]; then
  extra_env+=(-e BUILD_APPIMAGE)
fi

sync_cmd='rsync -a --delete \
  --exclude .git --exclude node_modules --exclude dist --exclude src-tauri/target \
  /src/ /work/'

# MSYS_NO_PATHCONV keeps Git Bash from rewriting the container paths (/src, /work, ...).
MSYS_NO_PATHCONV=1 exec docker run --rm "${mounts[@]}" ${extra_env[@]+"${extra_env[@]}"} "$image" \
  bash -c "set -euo pipefail; $sync_cmd; cd /work; $*"
