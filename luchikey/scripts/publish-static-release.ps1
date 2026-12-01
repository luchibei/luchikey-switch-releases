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
  [Parameter(Mandatory = $true)]
  [string]$Version,

  [Parameter(Mandatory = $true)]
  [string]$DistDir,

  [string]$PubKeyPath = (Join-Path $env:USERPROFILE ".luchikey-signing\luchikey-updater.key.pub"),

  [string]$LogoPath = "",

  [string]$NotesFile = "",

  [string]$RemoteHost = "luchikey-us-prod",

  [string]$RemoteRoot = "/var/www/static.luchikey.com/luchikey-switch",

  [string]$PublicBaseUrl = "https://static.luchikey.com/luchikey-switch",

  [switch]$AllowOverwritePublishedVersion,

  [switch]$DryRun
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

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

$distResolved = (Resolve-Path -LiteralPath $DistDir).Path
$versionDir = Join-Path $distResolved ("v" + $Version)
if (-not (Test-Path -LiteralPath $versionDir -PathType Container)) {
  throw "Version artifact directory not found: $versionDir"
}

$manifestPath = Resolve-ExistingFile (Join-Path $distResolved "latest.json") "Updater manifest"
$sumsPath = Resolve-ExistingFile (Join-Path $versionDir "SHA256SUMS.txt") "SHA256SUMS.txt"
$pubKeyResolved = Resolve-ExistingFile $PubKeyPath "Minisign public key"
$logoResolved = Resolve-ExistingFile $LogoPath "Brand logo PNG"
$verifyPy = Resolve-ExistingFile (Join-Path $PSScriptRoot "verify-minisign.py") "verify-minisign.py"
$renderPy = Resolve-ExistingFile (Join-Path $PSScriptRoot "render-download-page.py") "render-download-page.py"

$setupName = "LuchiKey-Switch_${Version}_x64-setup.exe"
$portableName = "LuchiKey-Switch_${Version}_x64-portable.zip"
$setupExe = Resolve-ExistingFile (Join-Path $versionDir $setupName) "Windows NSIS installer"
$setupSig = Resolve-ExistingFile (Join-Path $versionDir "${setupName}.sig") "Installer .sig"
$portableZip = Resolve-ExistingFile (Join-Path $versionDir $portableName) "Portable ZIP"
$logoHash = (Get-FileHash -LiteralPath $logoResolved -Algorithm SHA256).Hash.ToLowerInvariant()

$manifest = Get-Content -LiteralPath $manifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
if ($manifest.version -ne $Version) {
  throw "latest.json version mismatch: expected '$Version', got '$($manifest.version)'"
}

$winEntry = $manifest.platforms."windows-x86_64"
if (-not $winEntry -or [string]::IsNullOrWhiteSpace($winEntry.url)) {
  throw "latest.json missing platforms.windows-x86_64.url"
}
$expectedSuffix = "/v${Version}/${setupName}"
if (-not $winEntry.url.EndsWith($expectedSuffix)) {
  throw "latest.json windows-x86_64.url '$($winEntry.url)' does not end with '$expectedSuffix'"
}

Write-Host "[publish] Verifying local SHA256SUMS.txt..."
$sumLines = Get-Content -LiteralPath $sumsPath -Encoding UTF8 | Where-Object { -not [string]::IsNullOrWhiteSpace($_) }
if ($sumLines.Count -lt 2) {
  throw "SHA256SUMS.txt unexpectedly short: $sumsPath"
}
$localHashes = @{}
foreach ($line in $sumLines) {
  $parts = ($line.Trim() -split '\s+')
  if ($parts.Count -ne 2) {
    throw "Malformed SHA256SUMS line (expected exactly 2 columns): $line"
  }
  $expectedHash = $parts[0].ToLowerInvariant()
  if ($expectedHash -notmatch '^[0-9a-f]{64}$') {
    throw "Malformed SHA-256 digest in SHA256SUMS.txt: '$expectedHash'"
  }
  $fileName = $parts[1].TrimStart('*')
  if ($fileName -notmatch '^[A-Za-z0-9._-]+$' -or $fileName -match '\.\.') {
    throw "Unsafe filename in SHA256SUMS.txt: '$fileName'"
  }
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

$workId = [Guid]::NewGuid().ToString("N").Substring(0, 8)
$tempRoot = Join-Path ([System.IO.Path]::GetTempPath()) ("luchikey-publish-${Version}-${workId}")
$stageDir = Join-Path $tempRoot "stage"
$verifyTmp = Join-Path $tempRoot "verify"
$tarPath = Join-Path $tempRoot "bundle.tgz"

try {
  New-Item -ItemType Directory -Path $stageDir, $verifyTmp -Force | Out-Null
  $stageVerDir = Join-Path $stageDir ("v" + $Version)
  Copy-Item -LiteralPath $versionDir -Destination $stageVerDir -Recurse -Force
  Copy-Item -LiteralPath $manifestPath -Destination (Join-Path $stageDir "latest.json") -Force
  Copy-Item -LiteralPath $logoResolved -Destination (Join-Path $stageDir "logo.png") -Force
  Copy-Item -LiteralPath $logoResolved -Destination (Join-Path $stageVerDir "logo.png") -Force

  $baseTrimmed = $PublicBaseUrl.TrimEnd('/')
  $renderArgs = @(
    $renderPy,
    "--manifest", $manifestPath,
    "--version-dir", $versionDir,
    "--logo-path", $logoResolved,
    "--base-url", "${baseTrimmed}/",
    "--out", (Join-Path $stageDir "index.html")
  )
  if (-not [string]::IsNullOrWhiteSpace($NotesFile)) {
    $notesResolved = Resolve-ExistingFile $NotesFile "Release notes file"
    $renderArgs += @("--notes-file", $notesResolved)
  }
  & python @renderArgs
  if ($LASTEXITCODE -ne 0) { throw "render-download-page.py failed with exit $LASTEXITCODE" }

  $renderedBytes = (Get-Item -LiteralPath (Join-Path $stageDir "index.html")).Length
  if ($DryRun) {
    Write-Host "[publish] DryRun staging ready ($renderedBytes bytes index.html):"
    Get-ChildItem -LiteralPath $stageDir -Recurse -File | ForEach-Object {
      Write-Host ("  " + $_.FullName.Substring($stageDir.Length + 1) + " (" + $_.Length + " bytes)")
    }
    Write-Host "PUBLISH_DRYRUN_OK version=$Version"
    return
  }

  $sshCommon = @("-o", "BatchMode=yes", "-o", "ProxyCommand=none", "-o", "ConnectTimeout=15")
  $allowOverwriteFlag = if ($AllowOverwritePublishedVersion) { "1" } else { "0" }

  Write-Host "[publish] Creating release tarball..."
  & tar.exe -C $stageDir -czf $tarPath .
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
SWAPPED=0

rollback() {
  local rc=$?
  if [ "$SWAPPED" -eq 1 ]; then
    echo "ERROR: deploy failed after swap, restoring previous state..." >&2
    for f in logo.png index.html latest.json; do
      if [ -f "$BACKUP/$f" ]; then
        mv -f "$BACKUP/$f" "$TARGET_ROOT/$f" || true
      fi
    done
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
  rm -rf "$STAGE" "$BACKUP" "$REMOTE_TAR" "$SELF_SCRIPT"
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
test -f "$STAGE/latest.json"
test -f "$STAGE/index.html"
test -f "$STAGE/logo.png"

(cd "$STAGE/v${VERSION}" && sha256sum -c SHA256SUMS.txt)

chmod 0755 "$STAGE" "$STAGE/v${VERSION}"
find "$STAGE" -type f -exec chmod 0644 {} +

for f in logo.png index.html latest.json; do
  if [ -f "$TARGET_ROOT/$f" ]; then
    cp -a "$TARGET_ROOT/$f" "$BACKUP/$f"
  fi
done
if [ -d "$TARGET_ROOT/v${VERSION}" ]; then
  mv "$TARGET_ROOT/v${VERSION}" "$BACKUP/v${VERSION}"
fi

SWAPPED=1
mv "$STAGE/v${VERSION}" "$TARGET_ROOT/v${VERSION}"
mv -f "$STAGE/logo.png" "$TARGET_ROOT/logo.png"
mv -f "$STAGE/index.html" "$TARGET_ROOT/index.html"
mv -f "$STAGE/latest.json" "$TARGET_ROOT/latest.json"
chmod 0755 "$TARGET_ROOT"

(cd "$TARGET_ROOT/v${VERSION}" && sha256sum -c SHA256SUMS.txt)
SWAPPED=0
echo "PUBLISH_REMOTE_OK version=${VERSION}"
'@ -replace "`r`n", "`n"

  $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
  [System.IO.File]::WriteAllText($localRemoteScript, $remoteScript, $utf8NoBom)

  Write-Host "[publish] Uploading bundle and deploy script to ${RemoteHost}..."
  & scp @sshCommon $tarPath "${RemoteHost}:${remoteTar}"
  if ($LASTEXITCODE -ne 0) { throw "scp bundle upload failed with exit $LASTEXITCODE" }
  & scp @sshCommon $localRemoteScript "${RemoteHost}:${remoteScriptPath}"
  if ($LASTEXITCODE -ne 0) { throw "scp deploy script upload failed with exit $LASTEXITCODE" }

  Write-Host "[publish] Executing locked atomic deploy via /usr/local/sbin/luchikey-ops-release..."
  $remoteCmd = "/usr/local/sbin/luchikey-ops-release bash '$remoteScriptPath' '$Version' '$remoteTar' '$RemoteRoot' '$allowOverwriteFlag' '$remoteScriptPath'"
  & ssh -n @sshCommon $RemoteHost $remoteCmd
  if ($LASTEXITCODE -ne 0) { throw "Remote deploy failed with exit $LASTEXITCODE" }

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
  $publicLogoPath = Join-Path $verifyTmp "versioned-logo.png"
  & curl.exe -fsSL --max-time 30 $versionedLogoUrl -o $publicLogoPath
  if ($LASTEXITCODE -ne 0) { throw "Failed to download $versionedLogoUrl" }
  $publicLogoHash = (Get-FileHash -LiteralPath $publicLogoPath -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($publicLogoHash -ne $logoHash) {
    throw "Public v${Version}/logo.png SHA-256 mismatch: expected=$logoHash actual=$publicLogoHash"
  }

  $publicManifestPath = Join-Path $verifyTmp "public-latest.json"
  $manifestHeaders = Invoke-CurlHead "${baseTrimmed}/latest.json"
  if ($manifestHeaders -notmatch '(?im)^cache-control:.*no-store') {
    throw "Expected Cache-Control: no-store for latest.json`n$manifestHeaders"
  }
  & curl.exe -fsSL --max-time 30 "${baseTrimmed}/latest.json" -o $publicManifestPath
  if ($LASTEXITCODE -ne 0) { throw "Failed to download public latest.json" }
  $pubManifest = Get-Content -LiteralPath $publicManifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
  if ($pubManifest.version -ne $Version) {
    throw "Public latest.json version mismatch: expected '$Version', got '$($pubManifest.version)'"
  }

  $setupUrl = "${baseTrimmed}/v${Version}/${setupName}"
  $portableUrl = "${baseTrimmed}/v${Version}/${portableName}"
  $setupHeaders = Invoke-CurlHead $setupUrl
  $portableHeaders = Invoke-CurlHead $portableUrl
  if ($setupHeaders -notmatch '(?im)^cache-control:.*immutable') {
    throw "Expected immutable Cache-Control on $setupUrl`n$setupHeaders"
  }
  if ($portableHeaders -notmatch '(?im)^cache-control:.*immutable') {
    throw "Expected immutable Cache-Control on $portableUrl`n$portableHeaders"
  }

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
  }

  $downloadedPortable = Join-Path $verifyTmp $portableName
  Write-Host "[publish] Downloading public portable ZIP for SHA-256 verification..."
  & curl.exe -fsSL --max-time 180 $portableUrl -o $downloadedPortable
  if ($LASTEXITCODE -ne 0) { throw "Failed to download $portableUrl" }
  $downloadedPortableHash = (Get-FileHash -LiteralPath $downloadedPortable -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($downloadedPortableHash -ne $localHashes[$portableName]) {
    throw "Public portable ZIP SHA-256 mismatch: expected=$($localHashes[$portableName]) actual=$downloadedPortableHash"
  }

  $downloadedSetup = Join-Path $verifyTmp $setupName
  Write-Host "[publish] Downloading public installer for end-to-end SHA-256 + Ed25519 verification..."
  & curl.exe -fsSL --max-time 180 $setupUrl -o $downloadedSetup
  if ($LASTEXITCODE -ne 0) { throw "Failed to download $setupUrl" }

  $downloadedHash = (Get-FileHash -LiteralPath $downloadedSetup -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($downloadedHash -ne $localHashes[$setupName]) {
    throw "Public installer SHA-256 mismatch: expected=$($localHashes[$setupName]) actual=$downloadedHash"
  }
  & python $verifyPy --pubkey $pubKeyResolved --file $downloadedSetup --manifest $publicManifestPath --platform "windows-x86_64" --expected-version $Version
  if ($LASTEXITCODE -ne 0) { throw "Public installer Ed25519 verification failed with exit $LASTEXITCODE" }

  Write-Host "PUBLISH_PUBLIC_VERIFY_OK version=$Version sha256=$downloadedHash portable_sha256=$downloadedPortableHash"
} finally {
  if (Test-Path -LiteralPath $tempRoot) {
    Remove-Item -LiteralPath $tempRoot -Recurse -Force -ErrorAction SilentlyContinue
  }
}
