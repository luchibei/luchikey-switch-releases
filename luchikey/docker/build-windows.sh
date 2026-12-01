#!/usr/bin/env bash
# Build the Windows (x64) installer of LuchiKey Switch inside the build container.
#
#   LUCHIKEY_OUT_DIR=/c/Users/me/luchikey-switch-dist bash luchikey/docker/build-windows.sh
#
# Output in LUCHIKEY_OUT_DIR:
#   LuchiKey Switch_<version>_x64-setup.exe   NSIS installer (per-user, no admin rights)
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

rm -rf /out/portable
mkdir -p /out/portable
cp -v "$release"/bundle/nsis/*-setup.exe /out/
if ls "$release"/bundle/nsis/*-setup.exe.sig >/dev/null 2>&1; then
  cp -v "$release"/bundle/nsis/*-setup.exe.sig /out/
fi
cp -v "$release"/luchikey-switch.exe /out/portable/
# The GNU target cannot link the WebView2 loader statically; it has to sit next to the exe.
find "$release" -maxdepth 1 -name "WebView2Loader.dll" -exec cp -v {} /out/portable/ \;
cat > /out/portable/portable.ini <<'EOF'
# LuchiKey Switch portable build marker
portable=true
EOF

# The GNU build needs WebView2Loader.dll next to the exe: make sure the installer carries it.
installer=$(ls /out/*-setup.exe)
7z l "$installer" > /tmp/installer-contents.txt
if ! grep -q "WebView2Loader.dll" /tmp/installer-contents.txt; then
  echo "installer does not contain WebView2Loader.dll" >&2
  cat /tmp/installer-contents.txt >&2
  exit 1
fi
grep -E "luchikey-switch.exe|WebView2Loader.dll" /tmp/installer-contents.txt

cd /out
sum_files=(*-setup.exe portable/*)
if ls *-setup.exe.sig >/dev/null 2>&1; then
  sum_files+=(*-setup.exe.sig)
fi
sha256sum "${sum_files[@]}" > SHA256SUMS.txt
ls -la /out /out/portable
'
