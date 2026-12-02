#!/usr/bin/env bash
# Build the Windows (x64) installer of LuchiKey Switch inside the build container.
#
#   LUCHIKEY_OUT_DIR=/c/Users/me/luchikey-switch-dist bash luchikey/docker/build-windows.sh
#
# Output in LUCHIKEY_OUT_DIR:
#   LuchiKey-Switch_<version>_x64-setup.exe   NSIS installer (per-user, no admin rights)
#   portable/                                 the bare executable + WebView2Loader.dll
#   SHA256SUMS.txt
#
# This is a cross build with the GNU toolchain (x86_64-pc-windows-gnu). Upstream's official
# builds use MSVC on a Windows runner; the result behaves the same, except that
# WebView2Loader.dll is shipped next to the executable instead of being linked in.
set -euo pipefail

: "${LUCHIKEY_OUT_DIR:?set LUCHIKEY_OUT_DIR to the host directory that should receive the installer}"

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# A working copy of its own, so a test run in the default one is not disturbed.
export LUCHIKEY_WORK_VOLUME="${LUCHIKEY_WORK_VOLUME:-luchikey-switch-winbuild-work}"

exec bash "$script_dir/run.sh" '
target=x86_64-pc-windows-gnu
release="$CARGO_TARGET_DIR/$target/release"

pnpm install --frozen-lockfile
pnpm tauri build --target "$target" --bundles nsis

version=$(node -p "require('./src-tauri/tauri.conf.json').version")
setup_src=$(ls "$release"/bundle/nsis/*-setup.exe | head -1)
setup_name="LuchiKey-Switch_${version}_x64-setup.exe"
portable_zip="LuchiKey-Switch_${version}_x64-portable.zip"

rm -rf /out/portable
mkdir -p /out/portable
cp -v "$setup_src" "/out/$setup_name"
if [ -f "${setup_src}.sig" ]; then
  cp -v "${setup_src}.sig" "/out/${setup_name}.sig"
fi
cp -v "$release"/luchikey-switch.exe /out/portable/
# The GNU target cannot link the WebView2 loader statically; it has to sit next to the exe.
find "$release" -maxdepth 1 -name "WebView2Loader.dll" -exec cp -v {} /out/portable/ \;
cat > /out/portable/portable.ini <<'EOF'
# LuchiKey Switch portable build marker
portable=true
EOF

# The GNU build needs WebView2Loader.dll next to the exe: make sure the installer carries it.
installer="/out/$setup_name"
7z l "$installer" > /tmp/installer-contents.txt
if ! grep -q "WebView2Loader.dll" /tmp/installer-contents.txt; then
  echo "installer does not contain WebView2Loader.dll" >&2
  cat /tmp/installer-contents.txt >&2
  exit 1
fi
grep -E "luchikey-switch.exe|WebView2Loader.dll" /tmp/installer-contents.txt

(cd /out/portable && rm -f "/out/$portable_zip" && 7z a -tzip -mx=9 "/out/$portable_zip" luchikey-switch.exe portable.ini $([ -f WebView2Loader.dll ] && echo WebView2Loader.dll))

cd /out
sum_files=("$setup_name" "$portable_zip")
if [ -f "${setup_name}.sig" ]; then
  sum_files+=("${setup_name}.sig")
fi
sha256sum "${sum_files[@]}" > SHA256SUMS.txt
ls -la /out /out/portable
'
