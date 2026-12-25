#!/usr/bin/env bash
# Package LuchiKey Switch Linux portable .tar.gz with install.sh, .desktop, and README.txt.
set -euo pipefail

usage() {
  echo "Usage: $0 --version <ver> --binary <path> --icon <path> --out <tar.gz>" >&2
  exit 2
}

VERSION=""
BINARY=""
ICON=""
OUT_TAR=""

while [ "$#" -gt 0 ]; do
  case "$1" in
    --version)
      VERSION="${2:-}"
      shift 2
      ;;
    --binary)
      BINARY="${2:-}"
      shift 2
      ;;
    --icon)
      ICON="${2:-}"
      shift 2
      ;;
    --out)
      OUT_TAR="${2:-}"
      shift 2
      ;;
    *)
      usage
      ;;
  esac
done

if [ -z "$VERSION" ] || [ -z "$BINARY" ] || [ -z "$ICON" ] || [ -z "$OUT_TAR" ]; then
  usage
fi

if [ ! -f "$BINARY" ]; then
  echo "ERROR: binary not found: $BINARY" >&2
  exit 1
fi
if [ ! -f "$ICON" ]; then
  echo "ERROR: icon not found: $ICON" >&2
  exit 1
fi

tar_root="LuchiKey-Switch_${VERSION}_linux-x64"
stage_dir="$(mktemp -d)"
trap 'rm -rf "$stage_dir"' EXIT

pkg_dir="$stage_dir/$tar_root"
mkdir -p "$pkg_dir"
cp "$BINARY" "$pkg_dir/luchikey-switch"
chmod 0755 "$pkg_dir/luchikey-switch"
cp "$ICON" "$pkg_dir/luchikey-switch.png"
chmod 0644 "$pkg_dir/luchikey-switch.png"

cat > "$pkg_dir/luchikey-switch.desktop" <<'DESKTOP_EOF'
[Desktop Entry]
Name=LuchiKey
Comment=LuchiKey desktop client for Claude Code, Codex & Gemini CLI
Exec="$HOME/.local/bin/luchikey-switch" %u
StartupWMClass=luchikey-switch
Icon=luchikey-switch
Terminal=false
Type=Application
Categories=Development;Utility;
MimeType=x-scheme-handler/luchikey;x-scheme-handler/ccswitch;
DESKTOP_EOF

cat > "$pkg_dir/install.sh" <<'INSTALL_EOF'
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
escaped_bin_dir=$(printf '%s\n' "$BIN_DIR" | sed 's/\\/\\\\\\\\/g; s/"/\\\\"/g; s/\$/\\\\$/g; s/`/\\\\`/g; s/%/%%/g' | sed 's/[&|\\]/\\&/g')
sed "s|^Exec=.*|Exec=\"${escaped_bin_dir}/luchikey-switch\" %u|" "$HERE/luchikey-switch.desktop" > "$APP_DIR/luchikey-switch.desktop"
chmod 0644 "$APP_DIR/luchikey-switch.desktop"
command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database "$APP_DIR" || true
command -v xdg-mime >/dev/null 2>&1 && xdg-mime default luchikey-switch.desktop x-scheme-handler/luchikey || true
command -v xdg-mime >/dev/null 2>&1 && xdg-mime default luchikey-switch.desktop x-scheme-handler/ccswitch || true
echo "Installed LuchiKey Switch to ${BIN_DIR}/luchikey-switch"
INSTALL_EOF
chmod 0755 "$pkg_dir/install.sh"

cat > "$pkg_dir/README.txt" <<README_EOF
LuchiKey Switch v${VERSION} (Linux x64 Portable)

Quick start:
  ./install.sh              Install binary & luchikey:// / ccswitch:// protocol handlers into ~/.local
  ./install.sh --uninstall  Remove installed files from ~/.local
  ./luchikey-switch         Run directly (requires WebKitGTK 4.1 / GTK 3 / OpenSSL 3)

If WebKitGTK shows blank/rendering issues on some GPUs or Wayland setups:
  WEBKIT_DISABLE_DMABUF_RENDERER=1 ./luchikey-switch
README_EOF
chmod 0644 "$pkg_dir/README.txt"

mkdir -p "$(dirname "$OUT_TAR")"
tar -C "$stage_dir" -czf "$OUT_TAR" "$tar_root"
