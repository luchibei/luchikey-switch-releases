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
version=$(node -p "require(\"./src-tauri/tauri.conf.json\").version")

# Clean stale NSIS installers before building so old versions can never be picked.
rm -f "$release"/bundle/nsis/*-setup.exe "$release"/bundle/nsis/*-setup.exe.sig

pnpm install --frozen-lockfile
pnpm tauri build --target "$target" --bundles nsis

setup_src="$release/bundle/nsis/LuchiKey Switch_${version}_x64-setup.exe"
if [ ! -f "$setup_src" ]; then
  mapfile -t setup_matches < <(find "$release/bundle/nsis" -maxdepth 1 -type f -name "*_${version}_x64-setup.exe")
  if [ "${#setup_matches[@]}" -ne 1 ]; then
    echo "Expected exactly 1 NSIS setup matching *_${version}_x64-setup.exe, found ${#setup_matches[@]}" >&2
    ls -la "$release/bundle/nsis" >&2 || true
    exit 1
  fi
  setup_src="${setup_matches[0]}"
fi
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
cat > /out/portable/portable.ini <<'\''EOF'\''
# LuchiKey Switch portable build marker
portable=true
EOF
cat > /out/portable/README.txt <<'\''EOF'\''
LuchiKey Switch Windows 绿色便携版说明

1. 直接双击 luchikey-switch.exe 即可运行；升级时覆盖程序及同目录运行库（保留 portable.ini），配置保存在 %USERPROFILE%\.luchikey-switch。
2. WebView2 运行时说明：为保持便携包轻量，不内置百兆离线 WebView2 安装包。若老版本 Windows 10 / LTSC 启动提示缺少 Microsoft Edge WebView2 Runtime，请安装：
   - 官网：https://developer.microsoft.com/microsoft-edge/webview2/
   - 或在终端执行：winget install Microsoft.EdgeWebView2Runtime
EOF

# The GNU build needs WebView2Loader.dll next to the exe: make sure the installer carries it and a non-empty binary.
installer="/out/$setup_name"
7z l "$installer" > /tmp/installer-contents.txt
if ! grep -q "WebView2Loader.dll" /tmp/installer-contents.txt; then
  echo "installer does not contain WebView2Loader.dll" >&2
  cat /tmp/installer-contents.txt >&2
  exit 1
fi
if ! grep -q "luchikey-switch.exe" /tmp/installer-contents.txt; then
  echo "installer does not contain luchikey-switch.exe" >&2
  cat /tmp/installer-contents.txt >&2
  exit 1
fi
grep -E "luchikey-switch.exe|WebView2Loader.dll" /tmp/installer-contents.txt

if [ -n "${PREV_SETUP_SHA256:-}" ]; then
  actual_setup_sha=$(sha256sum "$installer" | awk "{print \$1}")
  if [ "$actual_setup_sha" = "$PREV_SETUP_SHA256" ]; then
    echo "New setup.exe SHA-256 matches PREV_SETUP_SHA256 ($PREV_SETUP_SHA256); refusing stale bundle!" >&2
    exit 1
  fi
fi

(cd /out/portable && rm -f "/out/$portable_zip" && 7z a -tzip -mx=9 "/out/$portable_zip" luchikey-switch.exe portable.ini README.txt $([ -f WebView2Loader.dll ] && echo WebView2Loader.dll))

cd /out
sum_files=("$setup_name" "$portable_zip")
if [ -f "${setup_name}.sig" ]; then
  sum_files+=("${setup_name}.sig")
fi
sha256sum "${sum_files[@]}" > SHA256SUMS.txt
ls -la /out /out/portable
'
