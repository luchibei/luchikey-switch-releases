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
rm -rf "/tmp/$tar_root"
mkdir -p "/tmp/$tar_root"
cp -v "$release/luchikey-switch" "/tmp/$tar_root/luchikey-switch"
chmod 0755 "/tmp/$tar_root/luchikey-switch"
cp -v "src-tauri/icons/128x128.png" "/tmp/$tar_root/luchikey-switch.png"

cat > "/tmp/$tar_root/luchikey-switch.desktop" <<DESKTOP_EOF
[Desktop Entry]
Name=LuchiKey
Comment=LuchiKey desktop client for Claude Code, Codex & Gemini CLI
Exec=$HOME/.local/bin/luchikey-switch %u
StartupWMClass=luchikey-switch
Icon=luchikey-switch
Terminal=false
Type=Application
Categories=Development;Utility;
MimeType=x-scheme-handler/luchikey;
DESKTOP_EOF

cat > "/tmp/$tar_root/install.sh" <<'\''INSTALL_EOF'\''
#!/usr/bin/env bash
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BIN_DIR="${HOME}/.local/bin"
APP_DIR="${HOME}/.local/share/applications"
ICON_DIR="${HOME}/.local/share/icons/hicolor/128x128/apps"

if [ "${1:-}" = "--uninstall" ]; then
  rm -f "${BIN_DIR}/luchikey-switch" "${APP_DIR}/luchikey-switch.desktop" "${ICON_DIR}/luchikey-switch.png"
  command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database "${APP_DIR}" || true
  echo "Uninstalled LuchiKey Switch from ${HOME}/.local"
  exit 0
fi

mkdir -p "$BIN_DIR" "$APP_DIR" "$ICON_DIR"
install -m 0755 "$HERE/luchikey-switch" "$BIN_DIR/luchikey-switch"
install -m 0644 "$HERE/luchikey-switch.png" "$ICON_DIR/luchikey-switch.png"
sed "s|^Exec=.*|Exec=${BIN_DIR}/luchikey-switch %u|" "$HERE/luchikey-switch.desktop" > "$APP_DIR/luchikey-switch.desktop"
chmod 0644 "$APP_DIR/luchikey-switch.desktop"
command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database "$APP_DIR" || true
command -v xdg-mime >/dev/null 2>&1 && xdg-mime default luchikey-switch.desktop x-scheme-handler/luchikey || true
echo "Installed LuchiKey Switch to ${BIN_DIR}/luchikey-switch"
INSTALL_EOF
chmod 0755 "/tmp/$tar_root/install.sh"

cat > "/tmp/$tar_root/README.txt" <<README_EOF
LuchiKey Switch v${version} (Linux x64 Portable)

Quick start:
  ./install.sh              Install binary & luchikey:// protocol handler into ~/.local
  ./install.sh --uninstall  Remove installed files from ~/.local
  ./luchikey-switch         Run directly (requires WebKitGTK 4.1 / GTK 3 / OpenSSL 3)

If WebKitGTK shows blank/rendering issues on some GPUs or Wayland setups:
  WEBKIT_DISABLE_DMABUF_RENDERER=1 ./luchikey-switch
README_EOF

tar -C /tmp -czf "/out/$tar_name" "$tar_root"
rm -rf "/tmp/$tar_root"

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
