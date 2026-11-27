<#
.SYNOPSIS
LuchiKey Switch 静态更新源与下载页一键发布脚本（基于 static.luchikey.com）。

.DESCRIPTION
1. 本地预检：校验 v<Version>/SHA256SUMS.txt、latest.json 版本号与平台链接、使用 verify-minisign.py
   对本地安装程序执行 Ed25519（minisign）验签，并调用 render-download-page.py 生成静态下载页 index.html。
2. 远端原子上线（非 -DryRun）：将暂存压缩包传至 luchikey-us-prod，全程在
   `/usr/local/sbin/luchikey-ops-release` 与 `/run/luchikey-frontend-acceleration.lock` 排他锁保护下
   解包、远端 sha256sum 校验并原子切换 v<Version>/、logo.png、index.html、latest.json，同时保留历史版本目录。
3. 公网验收：通过 curl.exe 核对 /health、/luchikey-switch、/luchikey-switch/、logo.png、latest.json、
   安装包与便携包响应头和大小，并下载公网安装程序执行端到端 Ed25519 验签。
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
  if ($parts.Count -lt 2) {
    throw "Malformed SHA256SUMS line: $line"
  }
  $expectedHash = $parts[0].ToLowerInvariant()
  $fileName = $parts[$parts.Count - 1].TrimStart('*')
  $targetFile = Resolve-ExistingFile (Join-Path $versionDir $fileName) "Artifact listed in SHA256SUMS.txt"
  $actualHash = (Get-FileHash -LiteralPath $targetFile -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($actualHash -ne $expectedHash) {
    throw "SHA-256 mismatch for ${fileName}: expected=$expectedHash actual=$actualHash"
  }
  $localHashes[$fileName] = $actualHash
}
Write-Host "[publish] Local SHA-256 verified ($($sumLines.Count) files)."

Write-Host "[publish] Verifying local Ed25519 signature (sig file + latest.json)..."
& python $verifyPy --pubkey $pubKeyResolved --file $setupExe --sig-file $setupSig
if ($LASTEXITCODE -ne 0) { throw "verify-minisign.py (.sig) failed with exit $LASTEXITCODE" }
& python $verifyPy --pubkey $pubKeyResolved --file $setupExe --manifest $manifestPath --platform "windows-x86_64"
if ($LASTEXITCODE -ne 0) { throw "verify-minisign.py (manifest) failed with exit $LASTEXITCODE" }

$workId = [Guid]::NewGuid().ToString("N").Substring(0, 8)
$tempRoot = Join-Path ([System.IO.Path]::GetTempPath()) ("luchikey-publish-${Version}-${workId}")
$stageDir = Join-Path $tempRoot "stage"
$verifyTmp = Join-Path $tempRoot "verify"
$tarPath = Join-Path $tempRoot "bundle.tgz"

try {
  New-Item -ItemType Directory -Path $stageDir, $verifyTmp -Force | Out-Null
  Copy-Item -LiteralPath $versionDir -Destination (Join-Path $stageDir ("v" + $Version)) -Recurse -Force
  Copy-Item -LiteralPath $manifestPath -Destination (Join-Path $stageDir "latest.json") -Force
  Copy-Item -LiteralPath $logoResolved -Destination (Join-Path $stageDir "logo.png") -Force

  $renderArgs = @(
    $renderPy,
    "--manifest", $manifestPath,
    "--version-dir", $versionDir,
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
  if (-not $AllowOverwritePublishedVersion) {
    $existsOnOrigin = & ssh -n @sshCommon $RemoteHost "test -d '$RemoteRoot/v$Version' && echo EXISTS || echo ABSENT"
    if ($LASTEXITCODE -ne 0) {
      throw "Origin overwrite precheck via SSH failed with exit $LASTEXITCODE"
    }
    if (($existsOnOrigin | Out-String).Trim() -eq "EXISTS") {
      throw "Refusing to overwrite already-published immutable release '$RemoteRoot/v$Version' on $RemoteHost. Bump the version number instead, or pass -AllowOverwritePublishedVersion explicitly."
    }
  }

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
SELF_SCRIPT="$4"

exec 201>/run/luchikey-frontend-acceleration.lock
flock -x -w 30 201 || { echo "ERROR: timeout waiting for luchikey-frontend-acceleration.lock" >&2; exit 75; }

STAGE="$TARGET_ROOT/.staging-${VERSION}-$$"
cleanup() {
  rm -rf "$STAGE" "$REMOTE_TAR" "$SELF_SCRIPT"
}
trap cleanup EXIT

mkdir -p "$TARGET_ROOT" "$STAGE"
tar -xzf "$REMOTE_TAR" -C "$STAGE"
test -f "$STAGE/v${VERSION}/SHA256SUMS.txt"
test -f "$STAGE/latest.json"
test -f "$STAGE/index.html"
test -f "$STAGE/logo.png"

(cd "$STAGE/v${VERSION}" && sha256sum -c SHA256SUMS.txt)

chmod 0755 "$STAGE" "$STAGE/v${VERSION}"
find "$STAGE" -type f -exec chmod 0644 {} +

if [ -d "$TARGET_ROOT/v${VERSION}" ]; then
  mv "$TARGET_ROOT/v${VERSION}" "$STAGE/previous-v${VERSION}"
fi
mv "$STAGE/v${VERSION}" "$TARGET_ROOT/v${VERSION}"
mv -f "$STAGE/logo.png" "$TARGET_ROOT/logo.png"
mv -f "$STAGE/index.html" "$TARGET_ROOT/index.html"
mv -f "$STAGE/latest.json" "$TARGET_ROOT/latest.json"
chmod 0755 "$TARGET_ROOT"

(cd "$TARGET_ROOT/v${VERSION}" && sha256sum -c SHA256SUMS.txt)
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
  $remoteCmd = "/usr/local/sbin/luchikey-ops-release bash '$remoteScriptPath' '$Version' '$remoteTar' '$RemoteRoot' '$remoteScriptPath'"
  & ssh -n @sshCommon $RemoteHost $remoteCmd
  if ($LASTEXITCODE -ne 0) { throw "Remote deploy failed with exit $LASTEXITCODE" }

  Write-Host "[publish] Verifying public HTTPS endpoints on $PublicBaseUrl..."
  $origin = ([Uri]$PublicBaseUrl).GetLeftPart([System.UriPartial]::Authority)
  $baseTrimmed = $PublicBaseUrl.TrimEnd('/')

  $healthCode = Invoke-CurlStatusOnly "$origin/health"
  if ($healthCode -ne "204") { throw "Expected $origin/health HTTP 204, got $healthCode" }

  $redirCode = Invoke-CurlStatusOnly $baseTrimmed
  if ($redirCode -ne "301") { throw "Expected $baseTrimmed HTTP 301, got $redirCode" }

  $pageHeaders = Invoke-CurlHead "${baseTrimmed}/"
  if ($pageHeaders -notmatch '(?im)^content-type:\s*text/html') {
    throw "Expected text/html for ${baseTrimmed}/`n$pageHeaders"
  }

  $logoHeaders = Invoke-CurlHead "${baseTrimmed}/logo.png"
  if ($logoHeaders -notmatch '(?im)^content-type:\s*image/png') {
    throw "Expected image/png for ${baseTrimmed}/logo.png`n$logoHeaders"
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

  $downloadedSetup = Join-Path $verifyTmp $setupName
  Write-Host "[publish] Downloading public installer for end-to-end SHA-256 + Ed25519 verification..."
  & curl.exe -fsSL --max-time 180 $setupUrl -o $downloadedSetup
  if ($LASTEXITCODE -ne 0) { throw "Failed to download $setupUrl" }

  $downloadedHash = (Get-FileHash -LiteralPath $downloadedSetup -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($downloadedHash -ne $localHashes[$setupName]) {
    throw "Public installer SHA-256 mismatch: expected=$($localHashes[$setupName]) actual=$downloadedHash"
  }
  & python $verifyPy --pubkey $pubKeyResolved --file $downloadedSetup --manifest $publicManifestPath --platform "windows-x86_64"
  if ($LASTEXITCODE -ne 0) { throw "Public installer Ed25519 verification failed with exit $LASTEXITCODE" }

  Write-Host "PUBLISH_PUBLIC_VERIFY_OK version=$Version sha256=$downloadedHash"
} finally {
  if (Test-Path -LiteralPath $tempRoot) {
    Remove-Item -LiteralPath $tempRoot -Recurse -Force -ErrorAction SilentlyContinue
  }
}
