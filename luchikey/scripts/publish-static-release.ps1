<#
.SYNOPSIS
LuchiKey Switch 静态更新源与下载页一键发布脚本（基于 static.luchikey.com）。

.DESCRIPTION
1. 本地预检：校验版本号与远端路径合法性、v<Version>/SHA256SUMS.txt（严格单段文件名）、latest.json
   版本号与平台链接、使用 verify-minisign.py 对本地安装程序执行 Ed25519（minisign）验签及版本绑定校验，
   并调用 render-download-page.py 生成静态下载页 index.html。
2. 远端原子上线（非 -DryRun）：将暂存压缩包传至 luchikey-us-prod，全程在
   `/usr/local/sbin/luchikey-ops-release` 与 `/run/luchikey-frontend-acceleration.lock` 排他锁保护下
   执行覆盖守卫（消除 TOCTOU）、远端 sha256sum 校验、旧根文件备份与 ERR 回滚、原子切换
   v<Version>/（含版本固定 logo.png）、根目录 logo.png、index.html、latest.json，同时保留历史版本目录。
3. 公网验收：通过 curl.exe 核对 /health、/luchikey-switch、/luchikey-switch/（含当前版本号）、
   v<Version>/logo.png 与根 logo.png SHA-256、latest.json 全平台条目可达性，实际下载安装包与便携包
   核对 SHA-256，并执行带 `--expected-version` 的端到端 Ed25519 验签。
#>
[CmdletBinding()]
param(
  [string]$Version = "",

  [string]$DistDir = "",

  [string]$RollbackToVersion = "",

  [string]$PubKeyPath = (Join-Path $env:USERPROFILE ".luchikey-signing\luchikey-updater.key.pub"),

  [string]$LogoPath = "",

  [string]$NotesFile = "",

  [string]$RemoteHost = "luchikey-us-prod",

  [string]$RemoteRoot = "/var/www/static.luchikey.com/luchikey-switch",

  [string]$PublicBaseUrl = "https://static.luchikey.com/luchikey-switch",

  [string]$CnPublicBaseUrl = "",

  [switch]$DisableSshProxy,

  [switch]$AllowOverwritePublishedVersion,

  [switch]$DryRun
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"
# curl.exe and python print UTF-8. A Chinese Windows console decodes it as GBK otherwise, and the
# notes in latest.json then no longer parse.
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)

$isRollbackMode = -not [string]::IsNullOrWhiteSpace($RollbackToVersion)
if ($isRollbackMode) {
  $Version = $RollbackToVersion.Trim()
} else {
  if ([string]::IsNullOrWhiteSpace($Version)) {
    throw "Missing -Version parameter (or pass -RollbackToVersion <ver>)."
  }
  if ([string]::IsNullOrWhiteSpace($DistDir)) {
    throw "Missing -DistDir parameter."
  }
}

if ($Version -notmatch '^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$') {
  throw "Invalid semantic version '$Version'. Expected e.g. 1.0.4 or 1.0.4-rc.1"
}
if ($RemoteRoot -notmatch '^/[A-Za-z0-9._/-]+$' -or $RemoteRoot -match '\.\.') {
  throw "Invalid remote root path '$RemoteRoot'"
}
$RemoteRoot = $RemoteRoot.TrimEnd('/')

function Resolve-ExistingFile([string]$Path, [string]$Label) {
  if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) {
    throw "$Label not found: $Path"
  }
  return (Resolve-Path -LiteralPath $Path).Path
}

function Invoke-CurlHead([string]$Url) {
  $headers = & curl.exe -fsSIL --max-time 30 $Url 2>&1
  if ($LASTEXITCODE -ne 0) {
    throw "curl HEAD failed ($LASTEXITCODE) for $Url`n$($headers -join "`n")"
  }
  return ($headers -join "`n")
}

function Invoke-CurlStatusOnly([string]$Url) {
  $code = & curl.exe -sS -o NUL -w "%{http_code}" --max-time 30 $Url
  if ($LASTEXITCODE -ne 0) {
    throw "curl status probe failed ($LASTEXITCODE) for $Url"
  }
  return $code.Trim()
}

if ([string]::IsNullOrWhiteSpace($LogoPath)) {
  $LogoPath = Join-Path $PSScriptRoot "..\..\src\assets\icons\luchikey-logo.png"
}

$pubKeyResolved = Resolve-ExistingFile $PubKeyPath "Minisign public key"
$verifyPy = Resolve-ExistingFile (Join-Path $PSScriptRoot "verify-minisign.py") "verify-minisign.py"
$renderPy = Resolve-ExistingFile (Join-Path $PSScriptRoot "render-download-page.py") "render-download-page.py"

$workId = [Guid]::NewGuid().ToString("N").Substring(0, 8)
$tempRoot = Join-Path ([System.IO.Path]::GetTempPath()) ("luchikey-publish-${Version}-${workId}")
$stageDir = Join-Path $tempRoot "stage"
$verifyTmp = Join-Path $tempRoot "verify"
$tarPath = Join-Path $tempRoot "bundle.tgz"
# 默认保留 SSH config / active VPN (tun0) 或代理设置；仅在代理异常需直连回退时传 -DisableSshProxy。
$sshCommon = @(
  "-o", "BatchMode=yes",
  "-o", "ConnectTimeout=15",
  "-o", "ServerAliveInterval=15",
  "-o", "ServerAliveCountMax=3"
)
if ($DisableSshProxy) {
  $sshCommon += @("-o", "ProxyCommand=none")
}
$baseTrimmed = $PublicBaseUrl.TrimEnd('/')
$localHashes = @{}
$logoHash = $null

try {
  New-Item -ItemType Directory -Path $stageDir, $verifyTmp -Force | Out-Null

  if ($isRollbackMode) {
    if ($DryRun) {
      Write-Host "PUBLISH_ROLLBACK_DRYRUN_OK version=$Version remote_root=$RemoteRoot"
      return
    }
    $rollbackScriptPath = "/tmp/luchikey-switch-rollback-${Version}-${workId}.sh"
    $localRollbackScript = Join-Path $tempRoot "remote-rollback.sh"
    $rollbackScript = @'
#!/usr/bin/env bash
set -euo pipefail
VERSION="$1"
TARGET_ROOT="$2"
SELF_SCRIPT="$3"

exec 201>/run/luchikey-frontend-acceleration.lock
flock -x -w 30 201 || { echo "ERROR: timeout waiting for luchikey-frontend-acceleration.lock" >&2; exit 75; }

BACKUP="$TARGET_ROOT/.backup-rollback-${VERSION}-$$"
VER_DIR="$TARGET_ROOT/v${VERSION}"
ROOT_MANAGED_FILES=(
  logo.png
  icon-192.png
  icon-512.png
  icon-maskable-512.png
  og-switch-1200x630.png
  switch-showcase.webp
  manifest.webmanifest
  manifest.webmanifest.gz
  manifest.webmanifest.br
  index.html
  index.html.gz
  index.html.br
  latest.json
  latest.json.gz
  latest.json.br
  downloads.json
  downloads.json.gz
  downloads.json.br
)
WEB_BRAND_ASSETS=(
  icon-192.png
  icon-512.png
  icon-maskable-512.png
  og-switch-1200x630.png
  switch-showcase.webp
)
PREV_PORTABLE_LINK=""
HAD_PORTABLE_LINK=0
PORTABLE_LINK_SWAPPED=0
SWAPPED=0

rollback_ptr() {
  local rc=$?
  if [ "$SWAPPED" -eq 1 ]; then
    for f in "${ROOT_MANAGED_FILES[@]}"; do
      if [ -f "$BACKUP/$f" ]; then
        mv -f "$BACKUP/$f" "$TARGET_ROOT/$f" || true
      else
        rm -f "$TARGET_ROOT/$f" || true
      fi
    done
    if [ "$PORTABLE_LINK_SWAPPED" -eq 1 ]; then
      if [ "$HAD_PORTABLE_LINK" -eq 1 ]; then
        rm -f "$TARGET_ROOT/.LuchiKey-Switch-portable.zip.rollback.$$" || true
        ln -s "$PREV_PORTABLE_LINK" "$TARGET_ROOT/.LuchiKey-Switch-portable.zip.rollback.$$" && \
          mv -Tf "$TARGET_ROOT/.LuchiKey-Switch-portable.zip.rollback.$$" "$TARGET_ROOT/LuchiKey-Switch-portable.zip" || true
      else
        rm -f "$TARGET_ROOT/LuchiKey-Switch-portable.zip" || true
      fi
    fi
  fi
  exit "$rc"
}
cleanup() {
  rm -rf "$BACKUP" "$SELF_SCRIPT" \
    "$TARGET_ROOT/logo.png.next.$$" \
    "$TARGET_ROOT/manifest.webmanifest.next.$$" \
    "$TARGET_ROOT/manifest.webmanifest.next.$$.gz" \
    "$TARGET_ROOT/manifest.webmanifest.next.$$.br" \
    "$TARGET_ROOT/index.html.next.$$" \
    "$TARGET_ROOT/index.html.next.$$.gz" \
    "$TARGET_ROOT/index.html.next.$$.br" \
    "$TARGET_ROOT/latest.json.next.$$" \
    "$TARGET_ROOT/latest.json.next.$$.gz" \
    "$TARGET_ROOT/latest.json.next.$$.br" \
    "$TARGET_ROOT/downloads.json.next.$$" \
    "$TARGET_ROOT/downloads.json.next.$$.gz" \
    "$TARGET_ROOT/downloads.json.next.$$.br" \
    "$TARGET_ROOT/.LuchiKey-Switch-portable.zip.next.$$" \
    "$TARGET_ROOT/.LuchiKey-Switch-portable.zip.rollback.$$"
}
trap rollback_ptr ERR
trap cleanup EXIT

for req in "$VER_DIR/SHA256SUMS.txt" "$VER_DIR/latest.json" "$VER_DIR/index.html" "$VER_DIR/logo.png"; do
  test -f "$req" || { echo "Missing archived release pointer file for rollback: $req" >&2; exit 19; }
done
if command -v python3 >/dev/null 2>&1; then
  python3 - "$VER_DIR/latest.json" "$VERSION" <<'PY'
import json, pathlib, sys
ver = json.loads(pathlib.Path(sys.argv[1]).read_text(encoding="utf-8")).get("version")
if ver != sys.argv[2]:
    raise SystemExit(f"Archived latest.json version mismatch: expected={sys.argv[2]} actual={ver}")
PY
else
  grep -Fq "\"version\": \"${VERSION}\"" "$VER_DIR/latest.json" || {
    echo "Archived latest.json version mismatch in $VER_DIR/latest.json" >&2
    exit 19
  }
fi
(cd "$VER_DIR" && sha256sum -c SHA256SUMS.txt)

mkdir -p "$BACKUP"
for f in "${ROOT_MANAGED_FILES[@]}"; do
  if [ -f "$TARGET_ROOT/$f" ]; then
    cp -a "$TARGET_ROOT/$f" "$BACKUP/$f"
  fi
done
if [ -L "$TARGET_ROOT/LuchiKey-Switch-portable.zip" ]; then
  PREV_PORTABLE_LINK="$(readlink "$TARGET_ROOT/LuchiKey-Switch-portable.zip")"
  HAD_PORTABLE_LINK=1
fi

emit_br() {
  local src="$1"
  local dst="${src}.br"
  if command -v brotli >/dev/null 2>&1; then
    brotli -q 11 -f -k -o "$dst" "$src"
    chmod 0644 "$dst"
  elif command -v python3 >/dev/null 2>&1 && python3 -c "import brotli" >/dev/null 2>&1; then
    python3 - "$src" "$dst" <<'PY'
import brotli, pathlib, sys
pathlib.Path(sys.argv[2]).write_bytes(brotli.compress(pathlib.Path(sys.argv[1]).read_bytes(), quality=11))
PY
    chmod 0644 "$dst"
  else
    rm -f "$dst"
  fi
}

cp -f "$VER_DIR/logo.png" "$TARGET_ROOT/logo.png.next.$$"
chmod 0644 "$TARGET_ROOT/logo.png.next.$$"
for asset in "${WEB_BRAND_ASSETS[@]}"; do
  if [ -f "$VER_DIR/$asset" ]; then
    cp -f "$VER_DIR/$asset" "$TARGET_ROOT/${asset}.next.$$"
    chmod 0644 "$TARGET_ROOT/${asset}.next.$$"
  fi
done
for f in index.html latest.json; do
  cp -f "$VER_DIR/$f" "$TARGET_ROOT/${f}.next.$$"
  chmod 0644 "$TARGET_ROOT/${f}.next.$$"
  gzip -k -9 -f "$TARGET_ROOT/${f}.next.$$"
  chmod 0644 "$TARGET_ROOT/${f}.next.$$.gz"
  emit_br "$TARGET_ROOT/${f}.next.$$"
done
for opt_f in manifest.webmanifest downloads.json; do
  if [ -f "$VER_DIR/$opt_f" ]; then
    cp -f "$VER_DIR/$opt_f" "$TARGET_ROOT/${opt_f}.next.$$"
    chmod 0644 "$TARGET_ROOT/${opt_f}.next.$$"
    gzip -k -9 -f "$TARGET_ROOT/${opt_f}.next.$$"
    chmod 0644 "$TARGET_ROOT/${opt_f}.next.$$.gz"
    emit_br "$TARGET_ROOT/${opt_f}.next.$$"
  fi
done

SWAPPED=1
mv -f "$TARGET_ROOT/logo.png.next.$$" "$TARGET_ROOT/logo.png"
for asset in "${WEB_BRAND_ASSETS[@]}"; do
  if [ -f "$TARGET_ROOT/${asset}.next.$$" ]; then
    mv -f "$TARGET_ROOT/${asset}.next.$$" "$TARGET_ROOT/$asset"
  fi
done
for f in index.html latest.json; do
  mv -f "$TARGET_ROOT/${f}.next.$$" "$TARGET_ROOT/$f"
  mv -f "$TARGET_ROOT/${f}.next.$$.gz" "$TARGET_ROOT/${f}.gz"
  if [ -f "$TARGET_ROOT/${f}.next.$$.br" ]; then
    mv -f "$TARGET_ROOT/${f}.next.$$.br" "$TARGET_ROOT/${f}.br"
  else
    rm -f "$TARGET_ROOT/${f}.br"
  fi
done
for opt_f in manifest.webmanifest downloads.json; do
  if [ -f "$TARGET_ROOT/${opt_f}.next.$$" ]; then
    mv -f "$TARGET_ROOT/${opt_f}.next.$$" "$TARGET_ROOT/$opt_f"
    mv -f "$TARGET_ROOT/${opt_f}.next.$$.gz" "$TARGET_ROOT/${opt_f}.gz"
    if [ -f "$TARGET_ROOT/${opt_f}.next.$$.br" ]; then
      mv -f "$TARGET_ROOT/${opt_f}.next.$$.br" "$TARGET_ROOT/${opt_f}.br"
    else
      rm -f "$TARGET_ROOT/${opt_f}.br"
    fi
  else
    rm -f "$TARGET_ROOT/$opt_f" "$TARGET_ROOT/${opt_f}.gz" "$TARGET_ROOT/${opt_f}.br"
  fi
done
PORTABLE_REL="v${VERSION}/LuchiKey-Switch_${VERSION}_x64-portable.zip"
if [ -f "$TARGET_ROOT/$PORTABLE_REL" ]; then
  TMP_PORTABLE_LINK="$TARGET_ROOT/.LuchiKey-Switch-portable.zip.next.$$"
  rm -f "$TMP_PORTABLE_LINK"
  ln -s "$PORTABLE_REL" "$TMP_PORTABLE_LINK"
  PORTABLE_LINK_SWAPPED=1
  mv -Tf "$TMP_PORTABLE_LINK" "$TARGET_ROOT/LuchiKey-Switch-portable.zip"
fi
SWAPPED=0
echo "PUBLISH_ROLLBACK_REMOTE_OK version=${VERSION}"
'@ -replace "`r`n", "`n"
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText($localRollbackScript, $rollbackScript, $utf8NoBom)
    & scp @sshCommon $localRollbackScript "${RemoteHost}:${rollbackScriptPath}"
    if ($LASTEXITCODE -ne 0) { throw "scp rollback script upload failed with exit $LASTEXITCODE" }
    $remoteCmd = "/usr/local/sbin/luchikey-ops-release bash '$rollbackScriptPath' '$Version' '$RemoteRoot' '$rollbackScriptPath'"
    & ssh -n @sshCommon $RemoteHost $remoteCmd
    if ($LASTEXITCODE -ne 0) { throw "Remote rollback failed with exit $LASTEXITCODE" }
  } else {
    $distResolved = (Resolve-Path -LiteralPath $DistDir).Path
    $versionDir = Join-Path $distResolved ("v" + $Version)
    if (-not (Test-Path -LiteralPath $versionDir -PathType Container)) {
      throw "Version artifact directory not found: $versionDir"
    }
    $manifestPath = Resolve-ExistingFile (Join-Path $distResolved "latest.json") "Updater manifest"
    $sumsPath = Resolve-ExistingFile (Join-Path $versionDir "SHA256SUMS.txt") "SHA256SUMS.txt"
    $logoResolved = Resolve-ExistingFile $LogoPath "Brand logo PNG"

    $setupName = "LuchiKey-Switch_${Version}_x64-setup.exe"
    $portableName = "LuchiKey-Switch_${Version}_x64-portable.zip"
    $setupExe = Resolve-ExistingFile (Join-Path $versionDir $setupName) "Windows NSIS installer"
    $setupSig = Resolve-ExistingFile (Join-Path $versionDir "${setupName}.sig") "Installer .sig"
    $null = Resolve-ExistingFile (Join-Path $versionDir $portableName) "Portable ZIP"
    $logoHash = (Get-FileHash -LiteralPath $logoResolved -Algorithm SHA256).Hash.ToLowerInvariant()

    $manifest = Get-Content -LiteralPath $manifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($manifest.version -ne $Version) {
      throw "latest.json version mismatch: expected '$Version', got '$($manifest.version)'"
    }
    $winEntry = $manifest.platforms."windows-x86_64"
    if (-not $winEntry -or [string]::IsNullOrWhiteSpace($winEntry.url)) {
      throw "latest.json missing platforms.windows-x86_64.url"
    }
    $expectedSuffixes = @("/v${Version}/${setupName}", "/v${Version}/LuchiKey-Switch_${Version}_x64_en-US.msi")
    if (-not ($expectedSuffixes | Where-Object { $winEntry.url.EndsWith($_) })) {
      throw "latest.json windows-x86_64.url '$($winEntry.url)' does not end with any expected suffix: $($expectedSuffixes -join ', ')"
    }

    Write-Host "[publish] Verifying local SHA256SUMS.txt..."
    $sumLines = Get-Content -LiteralPath $sumsPath -Encoding UTF8 | Where-Object { -not [string]::IsNullOrWhiteSpace($_) }
    if ($sumLines.Count -lt 2) {
      throw "SHA256SUMS.txt unexpectedly short: $sumsPath"
    }
    foreach ($line in $sumLines) {
      $parts = ($line.Trim() -split '\s+')
      if ($parts.Count -ne 2) { throw "Malformed SHA256SUMS line (expected exactly 2 columns): $line" }
      $expectedHash = $parts[0].ToLowerInvariant()
      if ($expectedHash -notmatch '^[0-9a-f]{64}$') { throw "Malformed SHA-256 digest in SHA256SUMS.txt: '$expectedHash'" }
      $fileName = $parts[1].TrimStart('*')
      if ($fileName -notmatch '^[A-Za-z0-9._-]+$' -or $fileName -match '\.\.') { throw "Unsafe filename in SHA256SUMS.txt: '$fileName'" }
      $targetFile = Resolve-ExistingFile (Join-Path $versionDir $fileName) "Artifact listed in SHA256SUMS.txt"
      $actualHash = (Get-FileHash -LiteralPath $targetFile -Algorithm SHA256).Hash.ToLowerInvariant()
      if ($actualHash -ne $expectedHash) {
        throw "SHA-256 mismatch for ${fileName}: expected=$expectedHash actual=$actualHash"
      }
      $localHashes[$fileName] = $actualHash
    }
    Write-Host "[publish] Local SHA-256 verified ($($sumLines.Count) files)."

    Write-Host "[publish] Verifying local Ed25519 signature (sig file + all manifest platforms with version binding)..."
    & python $verifyPy --pubkey $pubKeyResolved --file $setupExe --sig-file $setupSig --expected-version $Version
    if ($LASTEXITCODE -ne 0) { throw "verify-minisign.py (.sig) failed with exit $LASTEXITCODE" }

    $appImageName = "LuchiKey-Switch_${Version}_amd64.AppImage"
    $appImagePath = Join-Path $versionDir $appImageName
    if (Test-Path -LiteralPath $appImagePath -PathType Leaf) {
      $appImageSig = Resolve-ExistingFile (Join-Path $versionDir "${appImageName}.sig") "AppImage .sig"
      & python $verifyPy --pubkey $pubKeyResolved --file $appImagePath --sig-file $appImageSig --expected-version $Version
      if ($LASTEXITCODE -ne 0) { throw "verify-minisign.py (AppImage .sig) failed with exit $LASTEXITCODE" }
    }

    foreach ($prop in $manifest.platforms.PSObject.Properties) {
      $platName = $prop.Name
      $platUrl = [string]$prop.Value.url
      $artifactLeaf = ($platUrl.Split('/') | Select-Object -Last 1)
      $localArtifact = Join-Path $versionDir $artifactLeaf
      if (-not (Test-Path -LiteralPath $localArtifact -PathType Leaf)) {
        throw "Manifest platform '$platName' references missing local file: $localArtifact"
      }
      & python $verifyPy --pubkey $pubKeyResolved --file $localArtifact --manifest $manifestPath --platform $platName --expected-version $Version
      if ($LASTEXITCODE -ne 0) { throw "verify-minisign.py (manifest/$platName) failed with exit $LASTEXITCODE" }
    }

    if (-not $DryRun -and -not $AllowOverwritePublishedVersion) {
      $liveLatestRaw = & curl.exe -fsSL --max-time 15 "${baseTrimmed}/latest.json" 2>$null
      if ($LASTEXITCODE -eq 0 -and -not [string]::IsNullOrWhiteSpace($liveLatestRaw)) {
        $liveLatest = $liveLatestRaw | ConvertFrom-Json
        $prevVer = [string]$liveLatest.version
        if (-not [string]::IsNullOrWhiteSpace($prevVer) -and $prevVer -ne $Version) {
          $prevSumsRaw = & curl.exe -fsSL --max-time 15 "${baseTrimmed}/v${prevVer}/SHA256SUMS.txt" 2>$null
          if ($LASTEXITCODE -eq 0 -and -not [string]::IsNullOrWhiteSpace($prevSumsRaw)) {
            $prevSetupSha = $null
            foreach ($sLine in ($prevSumsRaw -split "`r?`n")) {
              if ($sLine -match '^([0-9a-fA-F]{64})\s+\*?.*-setup\.exe$') {
                $prevSetupSha = $matches[1].ToLowerInvariant()
                break
              }
            }
            if ($prevSetupSha -and $localHashes.ContainsKey($setupName) -and $prevSetupSha -eq $localHashes[$setupName]) {
              throw "Refusing to publish v${Version}: setup.exe SHA-256 ($prevSetupSha) is identical to published v${prevVer}!"
            }
          }
        }
      }
    }

    $stageVerDir = Join-Path $stageDir ("v" + $Version)
    Copy-Item -LiteralPath $versionDir -Destination $stageVerDir -Recurse -Force
    $stageManifestPath = Join-Path $stageDir "latest.json"
    Copy-Item -LiteralPath $manifestPath -Destination $stageManifestPath -Force
    $notesResolvedForStage = if (-not [string]::IsNullOrWhiteSpace($NotesFile)) { Resolve-ExistingFile $NotesFile "Release notes file" } else { "" }
    $stageDownloadsPath = Join-Path $stageVerDir "downloads.json"
    $stageSumsPath = Join-Path $stageVerDir "SHA256SUMS.txt"
    & python -c @"
import hashlib, json, pathlib, sys
manifest_path = pathlib.Path(sys.argv[1])
downloads_path = pathlib.Path(sys.argv[2])
sums_path = pathlib.Path(sys.argv[3])
base_trimmed = sys.argv[4].rstrip('/')
version = sys.argv[5]
notes_file = sys.argv[6]

data = json.loads(manifest_path.read_text(encoding='utf-8'))
for plat, info in (data.get('platforms') or {}).items():
    if isinstance(info, dict) and isinstance(info.get('url'), str) and info['url']:
        leaf = info['url'].rsplit('/', 1)[-1]
        info['url'] = f'{base_trimmed}/v{version}/{leaf}'

notes_text = None
if notes_file:
    notes_text = pathlib.Path(notes_file).read_text(encoding='utf-8').strip()
    if notes_text:
        data['notes'] = notes_text

manifest_path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')

if notes_text and downloads_path.is_file():
    dl = json.loads(downloads_path.read_text(encoding='utf-8'))
    dl['notes'] = notes_text
    downloads_path.write_text(json.dumps(dl, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    if sums_path.is_file():
        dl_sha = hashlib.sha256(downloads_path.read_bytes()).hexdigest()
        new_lines = []
        replaced = False
        for line in sums_path.read_text(encoding='utf-8').splitlines():
            parts = line.strip().split()
            if len(parts) == 2 and parts[1].lstrip('*') == 'downloads.json':
                new_lines.append(f'{dl_sha}  downloads.json')
                replaced = True
            elif line.strip():
                new_lines.append(line)
        if not replaced:
            new_lines.append(f'{dl_sha}  downloads.json')
        sums_path.write_text('\n'.join(new_lines) + '\n', encoding='utf-8', newline='\n')
"@ $stageManifestPath $stageDownloadsPath $stageSumsPath $baseTrimmed $Version $notesResolvedForStage
    if ($LASTEXITCODE -ne 0) { throw "Failed preparing staged latest.json / downloads.json" }
    if (-not (Test-Path -LiteralPath $stageDownloadsPath -PathType Leaf)) {
      throw "Version downloads.json not found in staged release: $stageDownloadsPath"
    }
    # Keep root downloads.json byte-identical to v<Version>/downloads.json after notes injection.
    Copy-Item -LiteralPath $stageDownloadsPath -Destination (Join-Path $stageDir "downloads.json") -Force
    $localHashes['downloads.json'] = (Get-FileHash -LiteralPath $stageDownloadsPath -Algorithm SHA256).Hash.ToLowerInvariant()
    Copy-Item -LiteralPath $stageManifestPath -Destination (Join-Path $stageVerDir "latest.json") -Force
    Copy-Item -LiteralPath $logoResolved -Destination (Join-Path $stageDir "logo.png") -Force
    Copy-Item -LiteralPath $logoResolved -Destination (Join-Path $stageVerDir "logo.png") -Force
    $webAssetsDir = Join-Path $PSScriptRoot "..\brand\web"
    foreach ($assetName in @("icon-192.png", "icon-512.png", "icon-maskable-512.png", "og-switch-1200x630.png", "switch-showcase.webp")) {
      $assetPath = Join-Path $webAssetsDir $assetName
      if (Test-Path -LiteralPath $assetPath -PathType Leaf) {
        Copy-Item -LiteralPath $assetPath -Destination (Join-Path $stageDir $assetName) -Force
        Copy-Item -LiteralPath $assetPath -Destination (Join-Path $stageVerDir $assetName) -Force
      }
    }

    $renderArgs = @(
      $renderPy,
      "--manifest", $stageManifestPath,
      "--version-dir", $versionDir,
      "--logo-path", $logoResolved,
      "--base-url", "${baseTrimmed}/",
      "--out", (Join-Path $stageDir "index.html"),
      "--manifest-out", (Join-Path $stageDir "manifest.webmanifest")
    )
    if (-not [string]::IsNullOrWhiteSpace($NotesFile)) {
      $renderArgs += @("--notes-file", (Resolve-ExistingFile $NotesFile "Release notes file"))
    }
    & python @renderArgs
    if ($LASTEXITCODE -ne 0) { throw "render-download-page.py failed with exit $LASTEXITCODE" }
    Copy-Item -LiteralPath (Join-Path $stageDir "index.html") -Destination (Join-Path $stageVerDir "index.html") -Force
    Copy-Item -LiteralPath (Join-Path $stageDir "manifest.webmanifest") -Destination (Join-Path $stageVerDir "manifest.webmanifest") -Force

    $renderedBytes = (Get-Item -LiteralPath (Join-Path $stageDir "index.html")).Length
    if ($DryRun) {
      Write-Host "[publish] DryRun staging ready ($renderedBytes bytes index.html):"
      Get-ChildItem -LiteralPath $stageDir -Recurse -File | ForEach-Object {
        Write-Host ("  " + $_.FullName.Substring($stageDir.Length + 1) + " (" + $_.Length + " bytes)")
      }
      Write-Host "PUBLISH_DRYRUN_OK version=$Version"
      return
    }

    $allowOverwriteFlag = if ($AllowOverwritePublishedVersion) { "1" } else { "0" }
    Write-Host "[publish] Creating release tarball..."
    $winTar = Join-Path $env:SystemRoot "System32\tar.exe"
    $tarExe = if (Test-Path -LiteralPath $winTar -PathType Leaf) { $winTar } else { "tar.exe" }
    & $tarExe -C $stageDir -czf $tarPath .
    if ($LASTEXITCODE -ne 0) { throw "tar.exe failed with exit $LASTEXITCODE" }

    $remoteTar = "/tmp/luchikey-switch-publish-${Version}-${workId}.tgz"
    $remoteScriptPath = "/tmp/luchikey-switch-deploy-${Version}-${workId}.sh"
    $localRemoteScript = Join-Path $tempRoot "remote-deploy.sh"

    $remoteScript = @'
#!/usr/bin/env bash
set -euo pipefail
VERSION="$1"
REMOTE_TAR="$2"
TARGET_ROOT="$3"
ALLOW_OVERWRITE="$4"
SELF_SCRIPT="$5"

exec 201>/run/luchikey-frontend-acceleration.lock
flock -x -w 30 201 || { echo "ERROR: timeout waiting for luchikey-frontend-acceleration.lock" >&2; exit 75; }

STAGE="$TARGET_ROOT/.staging-${VERSION}-$$"
BACKUP="$TARGET_ROOT/.backup-${VERSION}-$$"
ROOT_MANAGED_FILES=(
  logo.png
  icon-192.png
  icon-512.png
  icon-maskable-512.png
  og-switch-1200x630.png
  switch-showcase.webp
  manifest.webmanifest
  manifest.webmanifest.gz
  manifest.webmanifest.br
  index.html
  index.html.gz
  index.html.br
  latest.json
  latest.json.gz
  latest.json.br
  downloads.json
  downloads.json.gz
  downloads.json.br
)
WEB_BRAND_ASSETS=(
  icon-192.png
  icon-512.png
  icon-maskable-512.png
  og-switch-1200x630.png
  switch-showcase.webp
)
PREV_PORTABLE_LINK=""
HAD_PORTABLE_LINK=0
PORTABLE_LINK_SWAPPED=0
SWAPPED=0

rollback() {
  local rc=$?
  if [ "$SWAPPED" -eq 1 ]; then
    echo "ERROR: deploy failed after swap, restoring previous state..." >&2
    for f in "${ROOT_MANAGED_FILES[@]}"; do
      if [ -f "$BACKUP/$f" ]; then
        mv -f "$BACKUP/$f" "$TARGET_ROOT/$f" || true
      else
        rm -f "$TARGET_ROOT/$f" || true
      fi
    done
    if [ "$PORTABLE_LINK_SWAPPED" -eq 1 ]; then
      if [ "$HAD_PORTABLE_LINK" -eq 1 ]; then
        rm -f "$TARGET_ROOT/.LuchiKey-Switch-portable.zip.rollback.$$" || true
        ln -s "$PREV_PORTABLE_LINK" "$TARGET_ROOT/.LuchiKey-Switch-portable.zip.rollback.$$" && \
          mv -Tf "$TARGET_ROOT/.LuchiKey-Switch-portable.zip.rollback.$$" "$TARGET_ROOT/LuchiKey-Switch-portable.zip" || true
      else
        rm -f "$TARGET_ROOT/LuchiKey-Switch-portable.zip" || true
      fi
    fi
    if [ -d "$BACKUP/v${VERSION}" ]; then
      rm -rf "$TARGET_ROOT/v${VERSION}" || true
      mv -f "$BACKUP/v${VERSION}" "$TARGET_ROOT/v${VERSION}" || true
    elif [ "$ALLOW_OVERWRITE" != "1" ]; then
      rm -rf "$TARGET_ROOT/v${VERSION}" || true
    fi
  fi
  exit "$rc"
}

cleanup() {
  rm -rf "$STAGE" "$BACKUP" "$REMOTE_TAR" "$SELF_SCRIPT" \
    "$TARGET_ROOT/.LuchiKey-Switch-portable.zip.next.$$" \
    "$TARGET_ROOT/.LuchiKey-Switch-portable.zip.rollback.$$"
}

trap rollback ERR
trap cleanup EXIT

if [ "$ALLOW_OVERWRITE" != "1" ] && [ -d "$TARGET_ROOT/v${VERSION}" ]; then
  echo "Refusing to overwrite already-published immutable release '$TARGET_ROOT/v${VERSION}'. Bump version or pass -AllowOverwritePublishedVersion." >&2
  exit 17
fi

mkdir -p "$TARGET_ROOT" "$STAGE" "$BACKUP"
tar -xzf "$REMOTE_TAR" -C "$STAGE"
test -f "$STAGE/v${VERSION}/SHA256SUMS.txt"
test -f "$STAGE/v${VERSION}/logo.png"
test -f "$STAGE/v${VERSION}/latest.json"
test -f "$STAGE/v${VERSION}/downloads.json"
test -f "$STAGE/v${VERSION}/index.html"
test -f "$STAGE/latest.json"
test -f "$STAGE/downloads.json"
test -f "$STAGE/index.html"
test -f "$STAGE/logo.png"

(cd "$STAGE/v${VERSION}" && sha256sum -c SHA256SUMS.txt)
cmp -s "$STAGE/downloads.json" "$STAGE/v${VERSION}/downloads.json" || {
  echo "ERROR: root downloads.json differs from v${VERSION}/downloads.json" >&2
  exit 18
}

# Generate gzip_static and brotli_static sidecars without adding them to SHA256SUMS.txt.
emit_br() {
  local src="$1"
  local dst="${src}.br"
  if command -v brotli >/dev/null 2>&1; then
    brotli -q 11 -f -k -o "$dst" "$src"
    chmod 0644 "$dst"
  elif command -v python3 >/dev/null 2>&1 && python3 -c "import brotli" >/dev/null 2>&1; then
    python3 - "$src" "$dst" <<'PY'
import brotli, pathlib, sys
pathlib.Path(sys.argv[2]).write_bytes(brotli.compress(pathlib.Path(sys.argv[1]).read_bytes(), quality=11))
PY
    chmod 0644 "$dst"
  else
    rm -f "$dst"
  fi
}

GZ_TARGETS=(
  "$STAGE/index.html"
  "$STAGE/latest.json"
  "$STAGE/downloads.json"
  "$STAGE/v${VERSION}/index.html"
  "$STAGE/v${VERSION}/latest.json"
  "$STAGE/v${VERSION}/downloads.json"
  "$STAGE/v${VERSION}/SHA256SUMS.txt"
)
if [ -f "$STAGE/manifest.webmanifest" ]; then
  GZ_TARGETS+=("$STAGE/manifest.webmanifest")
fi
if [ -f "$STAGE/v${VERSION}/manifest.webmanifest" ]; then
  GZ_TARGETS+=("$STAGE/v${VERSION}/manifest.webmanifest")
fi
for gz_src in "${GZ_TARGETS[@]}"; do
  gzip -k -9 -f "$gz_src"
  chmod 0644 "${gz_src}.gz"
  emit_br "$gz_src"
done

chmod 0755 "$STAGE" "$STAGE/v${VERSION}"
find "$STAGE" -type f -exec chmod 0644 {} +

for f in "${ROOT_MANAGED_FILES[@]}"; do
  if [ -f "$TARGET_ROOT/$f" ]; then
    cp -a "$TARGET_ROOT/$f" "$BACKUP/$f"
  fi
done
if [ -L "$TARGET_ROOT/LuchiKey-Switch-portable.zip" ]; then
  PREV_PORTABLE_LINK="$(readlink "$TARGET_ROOT/LuchiKey-Switch-portable.zip")"
  HAD_PORTABLE_LINK=1
fi
SWAPPED=1
if [ -d "$TARGET_ROOT/v${VERSION}" ]; then
  mv "$TARGET_ROOT/v${VERSION}" "$BACKUP/v${VERSION}"
fi

mv "$STAGE/v${VERSION}" "$TARGET_ROOT/v${VERSION}"
for f in "${ROOT_MANAGED_FILES[@]}"; do
  if [ -f "$STAGE/$f" ]; then
    mv -f "$STAGE/$f" "$TARGET_ROOT/$f"
  elif [[ "$f" == *.br || "$f" == manifest.webmanifest* ]]; then
    rm -f "$TARGET_ROOT/$f"
  fi
done
PORTABLE_REL="v${VERSION}/LuchiKey-Switch_${VERSION}_x64-portable.zip"
if [ -f "$TARGET_ROOT/$PORTABLE_REL" ]; then
  TMP_PORTABLE_LINK="$TARGET_ROOT/.LuchiKey-Switch-portable.zip.next.$$"
  rm -f "$TMP_PORTABLE_LINK"
  ln -s "$PORTABLE_REL" "$TMP_PORTABLE_LINK"
  PORTABLE_LINK_SWAPPED=1
  mv -Tf "$TMP_PORTABLE_LINK" "$TARGET_ROOT/LuchiKey-Switch-portable.zip"
fi
chmod 0755 "$TARGET_ROOT"

(cd "$TARGET_ROOT/v${VERSION}" && sha256sum -c SHA256SUMS.txt)
SWAPPED=0
echo "PUBLISH_REMOTE_OK version=${VERSION}"
'@ -replace "`r`n", "`n"

    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText($localRemoteScript, $remoteScript, $utf8NoBom)

    Write-Host "[publish] Uploading bundle and deploy script to ${RemoteHost}..."
    # The line to the server drops now and then in the middle of these 350 MB: continue from where it
    # stopped. The deploy script checks the SHA-256 of every file before anything goes live.
    $uploadBatch = Join-Path $tempRoot "upload.sftp"
    [System.IO.File]::WriteAllText($uploadBatch, "reput `"$($tarPath -replace '\\', '/')`" $remoteTar`n")
    for ($try = 1; $try -le 8; $try++) {
      & ssh -n @sshCommon $RemoteHost "touch '$remoteTar'"
      if ($LASTEXITCODE -eq 0) {
        & sftp -q @sshCommon -b $uploadBatch $RemoteHost
        if ($LASTEXITCODE -eq 0) { break }
      }
      if ($try -eq 8) { throw "Bundle upload failed $try times, last exit $LASTEXITCODE" }
      Write-Host "[publish] Upload interrupted (try $try), continuing from where it stopped..."
      Start-Sleep -Seconds (5 * $try)
    }
    & scp @sshCommon $localRemoteScript "${RemoteHost}:${remoteScriptPath}"
    if ($LASTEXITCODE -ne 0) { throw "scp deploy script upload failed with exit $LASTEXITCODE" }

    Write-Host "[publish] Executing locked atomic deploy via /usr/local/sbin/luchikey-ops-release..."
    $remoteCmd = "/usr/local/sbin/luchikey-ops-release bash '$remoteScriptPath' '$Version' '$remoteTar' '$RemoteRoot' '$allowOverwriteFlag' '$remoteScriptPath'"
    & ssh -n @sshCommon $RemoteHost $remoteCmd
    if ($LASTEXITCODE -eq 75) {
      throw "Another release holds the server lock, nothing was changed. The upload is still there; once the lock is free run:`n  ssh -n $RemoteHost `"$remoteCmd`""
    }
    if ($LASTEXITCODE -ne 0) { throw "Remote deploy failed with exit $LASTEXITCODE" }
  }

  Write-Host "[publish] Verifying public HTTPS endpoints on $PublicBaseUrl..."
  $origin = ([Uri]$PublicBaseUrl).GetLeftPart([System.UriPartial]::Authority)

  $healthCode = Invoke-CurlStatusOnly "$origin/health"
  if ($healthCode -ne "204") { throw "Expected $origin/health HTTP 204, got $healthCode" }

  $redirCode = Invoke-CurlStatusOnly $baseTrimmed
  if ($redirCode -ne "301") { throw "Expected $baseTrimmed HTTP 301, got $redirCode" }

  $pageHeaders = Invoke-CurlHead "${baseTrimmed}/"
  if ($pageHeaders -notmatch '(?im)^content-type:\s*text/html') {
    throw "Expected text/html for ${baseTrimmed}/`n$pageHeaders"
  }
  $publicHtmlPath = Join-Path $verifyTmp "index.html"
  & curl.exe -fsSL --max-time 30 "${baseTrimmed}/" -o $publicHtmlPath
  if ($LASTEXITCODE -ne 0) { throw "Failed to download public index.html" }
  $publicHtml = Get-Content -LiteralPath $publicHtmlPath -Raw -Encoding UTF8
  if ($publicHtml -notmatch ("v" + [regex]::Escape($Version))) {
    throw "Public index.html does not mention v$Version"
  }

  $versionedLogoUrl = "${baseTrimmed}/v${Version}/logo.png"
  $rootLogoUrl = "${baseTrimmed}/logo.png"
  $logoHeaders = Invoke-CurlHead $rootLogoUrl
  if ($logoHeaders -notmatch '(?im)^content-type:\s*image/png') {
    throw "Expected image/png for $rootLogoUrl`n$logoHeaders"
  }
  $versionedLogoHeaders = Invoke-CurlHead $versionedLogoUrl
  if ($versionedLogoHeaders -notmatch '(?im)^content-type:\s*image/png') {
    throw "Expected image/png for $versionedLogoUrl`n$versionedLogoHeaders"
  }
  if ($logoHash) {
    $publicLogoPath = Join-Path $verifyTmp "versioned-logo.png"
    & curl.exe -fsSL --max-time 30 $versionedLogoUrl -o $publicLogoPath
    if ($LASTEXITCODE -ne 0) { throw "Failed to download $versionedLogoUrl" }
    $publicLogoHash = (Get-FileHash -LiteralPath $publicLogoPath -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($publicLogoHash -ne $logoHash) {
      throw "Public v${Version}/logo.png SHA-256 mismatch: expected=$logoHash actual=$publicLogoHash"
    }
  }

  $publicManifestPath = Join-Path $verifyTmp "public-latest.json"
  $manifestHeaders = Invoke-CurlHead "${baseTrimmed}/latest.json"
  if ($manifestHeaders -notmatch '(?im)^cache-control:.*(no-cache|no-store)') {
    throw "Expected Cache-Control: no-cache or no-store for latest.json`n$manifestHeaders"
  }
  & curl.exe -fsSL --max-time 30 "${baseTrimmed}/latest.json" -o $publicManifestPath
  if ($LASTEXITCODE -ne 0) { throw "Failed to download public latest.json" }
  $pubManifest = Get-Content -LiteralPath $publicManifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
  if ($pubManifest.version -ne $Version) {
    throw "Public latest.json version mismatch: expected '$Version', got '$($pubManifest.version)'"
  }

  $archivedManifestPath = Join-Path $verifyTmp "public-archived-latest.json"
  & curl.exe -fsSL --max-time 30 "${baseTrimmed}/v${Version}/latest.json" -o $archivedManifestPath
  if ($LASTEXITCODE -ne 0) { throw "Failed to download public v${Version}/latest.json" }
  $archivedManifest = Get-Content -LiteralPath $archivedManifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
  if ($archivedManifest.version -ne $Version) {
    throw "Public v${Version}/latest.json version mismatch: expected '$Version', got '$($archivedManifest.version)'"
  }
  foreach ($prop in $archivedManifest.platforms.PSObject.Properties) {
    $platUrl = [string]$prop.Value.url
    if (-not $platUrl.StartsWith("${baseTrimmed}/v${Version}/")) {
      throw "Public archived v${Version}/latest.json platform '$($prop.Name)' URL '$platUrl' does not point to ${baseTrimmed}/v${Version}/"
    }
  }
  # v<Version>/index.html is only kept on disk for -RollbackToVersion; nginx does not serve it.

  if ($localHashes.Count -eq 0) {
    $publicSumsUrl = "${baseTrimmed}/v${Version}/SHA256SUMS.txt"
    $publicSumsPath = Join-Path $verifyTmp "public-SHA256SUMS.txt"
    & curl.exe -fsSL --max-time 30 $publicSumsUrl -o $publicSumsPath
    if ($LASTEXITCODE -ne 0) { throw "Failed to download $publicSumsUrl" }
    $pubSumLines = Get-Content -LiteralPath $publicSumsPath -Encoding UTF8 | Where-Object { -not [string]::IsNullOrWhiteSpace($_) }
    if ($pubSumLines.Count -lt 2) {
      throw "Public SHA256SUMS.txt unexpectedly short: $publicSumsUrl"
    }
    foreach ($line in $pubSumLines) {
      $parts = ($line.Trim() -split '\s+')
      if ($parts.Count -ne 2) { throw "Malformed public SHA256SUMS line: $line" }
      $expectedHash = $parts[0].ToLowerInvariant()
      if ($expectedHash -notmatch '^[0-9a-f]{64}$') { throw "Malformed SHA-256 digest in public SHA256SUMS.txt: '$expectedHash'" }
      $fileName = $parts[1].TrimStart('*')
      if ($fileName -notmatch '^[A-Za-z0-9._-]+$' -or $fileName -match '\.\.') { throw "Unsafe filename in public SHA256SUMS.txt: '$fileName'" }
      $localHashes[$fileName] = $expectedHash
    }
  }

  $dlCache = @{}
  foreach ($prop in $pubManifest.platforms.PSObject.Properties) {
    $platName = $prop.Name
    $platUrl = [string]$prop.Value.url
    if (-not $platUrl.StartsWith("${baseTrimmed}/v${Version}/")) {
      throw "Public manifest platform '$platName' URL '$platUrl' does not point to ${baseTrimmed}/v${Version}/"
    }
    $platHead = Invoke-CurlHead $platUrl
    if ($platHead -notmatch '(?im)^cache-control:.*immutable') {
      throw "Expected immutable Cache-Control on platform '$platName' URL $platUrl`n$platHead"
    }
    $leaf = ($platUrl.Split('/') | Select-Object -Last 1)
    if (-not $dlCache.ContainsKey($leaf)) {
      $dst = Join-Path $verifyTmp $leaf
      Write-Host "[publish] Downloading public platform artifact '$leaf' ($platName) for verification..."
      & curl.exe -fsSL --max-time 600 $platUrl -o $dst
      if ($LASTEXITCODE -ne 0) { throw "Failed to download $platUrl" }
      if ($localHashes.ContainsKey($leaf)) {
        $actual = (Get-FileHash -LiteralPath $dst -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($actual -ne $localHashes[$leaf]) {
          throw "Public artifact '$leaf' SHA-256 mismatch: expected=$($localHashes[$leaf]) actual=$actual"
        }
      }
      $dlCache[$leaf] = $dst
    }
    & python $verifyPy --pubkey $pubKeyResolved --file $dlCache[$leaf] --manifest $publicManifestPath --platform $platName --expected-version $Version
    if ($LASTEXITCODE -ne 0) { throw "Public artifact Ed25519 verification failed for platform '$platName'" }
  }

  $portableName = "LuchiKey-Switch_${Version}_x64-portable.zip"
  $portableUrl = "${baseTrimmed}/v${Version}/${portableName}"
  $portableHeaders = Invoke-CurlHead $portableUrl
  if ($portableHeaders -notmatch '(?im)^cache-control:.*immutable') {
    throw "Expected immutable Cache-Control on $portableUrl`n$portableHeaders"
  }
  $downloadedPortable = Join-Path $verifyTmp $portableName
  Write-Host "[publish] Downloading public portable ZIP for SHA-256 verification..."
  & curl.exe -fsSL --max-time 180 $portableUrl -o $downloadedPortable
  if ($LASTEXITCODE -ne 0) { throw "Failed to download $portableUrl" }
  $downloadedPortableHash = (Get-FileHash -LiteralPath $downloadedPortable -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($localHashes.ContainsKey($portableName) -and $downloadedPortableHash -ne $localHashes[$portableName]) {
    throw "Public portable ZIP SHA-256 mismatch: expected=$($localHashes[$portableName]) actual=$downloadedPortableHash"
  }
  if (Test-Path -LiteralPath $downloadedPortable -PathType Leaf) {
    $expectedPortableSize = (Get-Item -LiteralPath $downloadedPortable).Length
    $rootPortableUrl = "${baseTrimmed}/LuchiKey-Switch-portable.zip"
    $rootPortableHeaders = Invoke-CurlHead $rootPortableUrl
    $lastPortableHdr = (($rootPortableHeaders -split "(?:\r?\n){2}") | Where-Object { $_ -match '^HTTP/' } | Select-Object -Last 1)
    if ($lastPortableHdr -notmatch '(?m)^HTTP/\S+\s+200\b') {
      throw "Expected HTTP 200 for $rootPortableUrl`n$rootPortableHeaders"
    }
    if ($lastPortableHdr -notmatch '(?im)^content-length:\s*(\d+)\s*$') {
      throw "Missing Content-Length header for $rootPortableUrl`n$rootPortableHeaders"
    }
    $rootPortableSize = [int64]$matches[1]
    if ($rootPortableSize -ne $expectedPortableSize) {
      throw "Root portable ZIP size mismatch for ${rootPortableUrl}: expected=$expectedPortableSize actual=$rootPortableSize"
    }
  }

  foreach ($leaf in ($localHashes.Keys | Where-Object { $_ -like '*.dmg' -or $_ -like '*.deb' -or $_ -like '*.rpm' -or $_ -like '*.AppImage' -or $_ -like '*linux*.tar.gz' } | Sort-Object)) {
    $pkgUrl = "${baseTrimmed}/v${Version}/${leaf}"
    $pkgHeaders = Invoke-CurlHead $pkgUrl
    if ($pkgHeaders -notmatch '(?im)^cache-control:.*immutable') {
      throw "Expected immutable Cache-Control on $pkgUrl`n$pkgHeaders"
    }
  }

  if ($localHashes.ContainsKey('downloads.json')) {
    $dlJsonUrl = "${baseTrimmed}/v${Version}/downloads.json"
    $dlJsonPath = Join-Path $verifyTmp "public-downloads.json"
    # nginx serves the version's JSON files with no-cache on purpose; only the packages are immutable.
    & curl.exe -fsSL --max-time 30 $dlJsonUrl -o $dlJsonPath
    if ($LASTEXITCODE -ne 0) { throw "Failed to download $dlJsonUrl" }
    $dlJsonActual = (Get-FileHash -LiteralPath $dlJsonPath -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($dlJsonActual -ne $localHashes['downloads.json']) {
      throw "Public downloads.json SHA-256 mismatch: expected=$($localHashes['downloads.json']) actual=$dlJsonActual"
    }
    $dlMeta = Get-Content -LiteralPath $dlJsonPath -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($dlMeta.version -ne $Version) {
      throw "Public downloads.json version mismatch: expected '$Version', got '$($dlMeta.version)'"
    }

    $rootDlJsonUrl = "${baseTrimmed}/downloads.json"
    $rootDlJsonIdentityPath = Join-Path $verifyTmp "public-root-downloads.identity.json"
    & curl.exe -fsSL --max-time 30 -H "Accept-Encoding: identity" $rootDlJsonUrl -o $rootDlJsonIdentityPath
    if ($LASTEXITCODE -ne 0) { throw "Failed to download $rootDlJsonUrl (identity)" }
    $rootDlIdentityActual = (Get-FileHash -LiteralPath $rootDlJsonIdentityPath -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($rootDlIdentityActual -ne $localHashes['downloads.json']) {
      throw "Public root downloads.json (identity) SHA-256 mismatch: expected=$($localHashes['downloads.json']) actual=$rootDlIdentityActual"
    }
    $rootDlIdentityMeta = Get-Content -LiteralPath $rootDlJsonIdentityPath -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($rootDlIdentityMeta.version -ne $Version) {
      throw "Public root downloads.json (identity) version mismatch: expected '$Version', got '$($rootDlIdentityMeta.version)'"
    }

    $rootDlJsonGzipRaw = Join-Path $verifyTmp "public-root-downloads.gz.raw"
    $rootDlJsonGzipHdr = Join-Path $verifyTmp "public-root-downloads.gz.hdr"
    $rootDlJsonGzipPath = Join-Path $verifyTmp "public-root-downloads.gzip.json"
    & curl.exe -fsSL --max-time 30 -H "Accept-Encoding: gzip" -D $rootDlJsonGzipHdr $rootDlJsonUrl -o $rootDlJsonGzipRaw
    if ($LASTEXITCODE -ne 0) { throw "Failed to download $rootDlJsonUrl (gzip)" }
    $gzHdrText = Get-Content -LiteralPath $rootDlJsonGzipHdr -Raw -Encoding UTF8
    $gzLastHdr = (($gzHdrText -split "(?:\r?\n){2}") | Where-Object { $_ -match '^HTTP/' } | Select-Object -Last 1)
    if ($gzLastHdr -match '(?im)^content-encoding:\s*gzip\b') {
      & python -c "import gzip, pathlib, sys; pathlib.Path(sys.argv[2]).write_bytes(gzip.decompress(pathlib.Path(sys.argv[1]).read_bytes()))" $rootDlJsonGzipRaw $rootDlJsonGzipPath
      if ($LASTEXITCODE -ne 0) { throw "Failed to decompress gzip response from $rootDlJsonUrl" }
    } else {
      Copy-Item -LiteralPath $rootDlJsonGzipRaw -Destination $rootDlJsonGzipPath -Force
    }
    $rootDlGzipActual = (Get-FileHash -LiteralPath $rootDlJsonGzipPath -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($rootDlGzipActual -ne $localHashes['downloads.json']) {
      throw "Public root downloads.json (gzip) SHA-256 mismatch: expected=$($localHashes['downloads.json']) actual=$rootDlGzipActual"
    }
    $rootDlGzipMeta = Get-Content -LiteralPath $rootDlJsonGzipPath -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($rootDlGzipMeta.version -ne $Version) {
      throw "Public root downloads.json (gzip) version mismatch: expected '$Version', got '$($rootDlGzipMeta.version)'"
    }
  }

  if (-not [string]::IsNullOrWhiteSpace($CnPublicBaseUrl) -and $CnPublicBaseUrl.TrimEnd('/') -ne $baseTrimmed) {
    $cnTrimmed = $CnPublicBaseUrl.TrimEnd('/')
    $cnOrigin = ([Uri]$CnPublicBaseUrl).GetLeftPart([System.UriPartial]::Authority)
    $cnHealth = Invoke-CurlStatusOnly "$cnOrigin/health"
    if ($cnHealth -ne "204") { throw "Expected $cnOrigin/health HTTP 204, got $cnHealth" }
    $cnPageCode = Invoke-CurlStatusOnly "${cnTrimmed}/"
    if ($cnPageCode -ne "200") { throw "Expected ${cnTrimmed}/ HTTP 200, got $cnPageCode" }
    foreach ($manifestRel in @("latest.json", "v${Version}/latest.json")) {
      $cnManifestFile = Join-Path $verifyTmp ("cn-" + ($manifestRel -replace '/', '-'))
      & curl.exe -fsSL --max-time 30 "${cnTrimmed}/${manifestRel}" -o $cnManifestFile
      if ($LASTEXITCODE -ne 0) { throw "Failed to download ${cnTrimmed}/${manifestRel}" }
      $cnManifest = Get-Content -LiteralPath $cnManifestFile -Raw -Encoding UTF8 | ConvertFrom-Json
      if ($cnManifest.version -ne $Version) {
        throw "Public ${cnTrimmed}/${manifestRel} version mismatch: expected '$Version', got '$($cnManifest.version)'"
      }
      foreach ($prop in $cnManifest.platforms.PSObject.Properties) {
        $platUrl = [string]$prop.Value.url
        if (-not $platUrl.StartsWith("${cnTrimmed}/v${Version}/")) {
          throw "Public ${cnTrimmed}/${manifestRel} platform '$($prop.Name)' URL '$platUrl' does not point to ${cnTrimmed}/v${Version}/"
        }
      }
    }
    if ($localHashes.ContainsKey('downloads.json')) {
      $cnDlUrl = "${cnTrimmed}/downloads.json"
      $cnDlFile = Join-Path $verifyTmp "cn-downloads.json"
      & curl.exe -fsSL --max-time 30 -H "Accept-Encoding: identity" $cnDlUrl -o $cnDlFile
      if ($LASTEXITCODE -ne 0) { throw "Failed to download $cnDlUrl" }
      $cnDlActual = (Get-FileHash -LiteralPath $cnDlFile -Algorithm SHA256).Hash.ToLowerInvariant()
      if ($cnDlActual -ne $localHashes['downloads.json']) {
        throw "Public ${cnDlUrl} SHA-256 mismatch: expected=$($localHashes['downloads.json']) actual=$cnDlActual"
      }
      $cnDlMeta = Get-Content -LiteralPath $cnDlFile -Raw -Encoding UTF8 | ConvertFrom-Json
      if ($cnDlMeta.version -ne $Version) {
        throw "Public ${cnDlUrl} version mismatch: expected '$Version', got '$($cnDlMeta.version)'"
      }
    }
    Write-Host "PUBLISH_CN_MIRROR_VERIFY_OK version=$Version base=$cnTrimmed"
  }

  Write-Host "PUBLISH_PUBLIC_VERIFY_OK version=$Version platforms=$($pubManifest.platforms.PSObject.Properties.Name -join ',') portable_sha256=$downloadedPortableHash"
} finally {
  if (Test-Path -LiteralPath $tempRoot) {
    Remove-Item -LiteralPath $tempRoot -Recurse -Force -ErrorAction SilentlyContinue
  }
}
