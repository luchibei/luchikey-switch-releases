#!/usr/bin/env bash
# Build the Linux (x64) packages (.deb + portable .tar.gz, optional .AppImage) of LuchiKey Switch inside the build container.
#
#   LUCHIKEY_OUT_DIR=/c/Users/me/luchikey-switch-linux-dist bash luchikey/docker/build-linux.sh
#
set -euo pipefail

: "${LUCHIKEY_OUT_DIR:?set LUCHIKEY_OUT_DIR to the host directory that should receive the Linux packages}"

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

export LUCHIKEY_WORK_VOLUME="${LUCHIKEY_WORK_VOLUME:-luchikey-switch-linuxbuild-work}"

exec bash "$script_dir/run.sh" '
release="$CARGO_TARGET_DIR/release"
version=$(node -p "require(\"./src-tauri/tauri.conf.json\").version")

rm -f "$release"/bundle/deb/*.deb "$release"/bundle/appimage/*.AppImage "$release"/bundle/appimage/*.AppImage.sig

pnpm install --frozen-lockfile
pnpm tauri build --bundles deb

mapfile -t deb_matches < <(find "$release/bundle/deb" -maxdepth 1 -type f -name "*_${version}_amd64.deb")
if [ "${#deb_matches[@]}" -ne 1 ]; then
  echo "Expected exactly 1 .deb matching *_${version}_amd64.deb, found ${#deb_matches[@]}" >&2
  ls -la "$release/bundle/deb" >&2 || true
  exit 1
fi

deb_name="LuchiKey-Switch_${version}_amd64.deb"
cp -v "${deb_matches[0]}" "/out/$deb_name"

tar_root="LuchiKey-Switch_${version}_linux-x64"
tar_name="${tar_root}.tar.gz"
bash luchikey/scripts/package-linux-portable.sh \
  --version "$version" \
  --binary "$release/luchikey-switch" \
  --icon "src-tauri/icons/128x128.png" \
  --out "/out/$tar_name"

sum_files=("$deb_name" "$tar_name")

if [ "${BUILD_APPIMAGE:-0}" = "1" ]; then
  if APPIMAGE_EXTRACT_AND_RUN=1 NO_STRIP=true pnpm tauri build --bundles appimage; then
    mapfile -t appimg_matches < <(find "$release/bundle/appimage" -maxdepth 1 -type f -name "*.AppImage")
    if [ "${#appimg_matches[@]}" -eq 1 ]; then
      appimg_name="LuchiKey-Switch_${version}_amd64.AppImage"
      cp -v "${appimg_matches[0]}" "/out/$appimg_name"
      sum_files+=("$appimg_name")
      if [ -f "${appimg_matches[0]}.sig" ]; then
        cp -v "${appimg_matches[0]}.sig" "/out/${appimg_name}.sig"
        sum_files+=("${appimg_name}.sig")
      fi
    fi
  else
    echo "WARN: AppImage build failed (likely missing offline linuxdeploy); keeping .deb and .tar.gz" >&2
  fi
fi

cd /out
sha256sum "${sum_files[@]}" > SHA256SUMS.txt
ls -la /out
'
