<#
.SYNOPSIS
Windows Authenticode 代码签名与验签脚本（支持商业 .pfx 证书与本地自签名测试证书）。

.DESCRIPTION
- 商业证书模式（默认 / CI）：通过 -PfxPath 或环境变量 WINDOWS_CERT_PFX_BASE64 + WINDOWS_CERT_PASSWORD
  使用 signtool.exe（优先）或 PowerShell Set-AuthenticodeSignature + RFC3161 时间戳签名。
- 本地自签名测试模式（-SelfSignedTest）：若测试证书不存在则在 CurrentUser\My 生成代码签名证书，
  导出 PFX 到用户目录外（默认 $env:USERPROFILE\.luchikey-signing\luchikey-test-codesign.pfx），
  并对目标文件签名与输出 Get-AuthenticodeSignature 详细结果。
  注意：自签名证书仅用于验证构建与签名流水线闭环，未受 Windows 受信任根信任，不能消除外部用户 SmartScreen。
- 验签模式（-VerifyOnly）：仅读取签名状态、证书主题、指纹与文件 SHA256。

作为 Tauri `bundle.windows.signCommand` 对象语法使用示例：
  "signCommand": {
    "cmd": "powershell",
    "args": ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", "C:\\abs\\path\\luchikey\\scripts\\sign-windows.ps1", "-Files", "%1"]
  }
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true, ValueFromRemainingArguments = $true)]
  [string[]]$Files,

  [string]$PfxPath = $env:WINDOWS_CERT_PFX_PATH,

  [string]$PfxPassword = $env:WINDOWS_CERT_PASSWORD,

  [string[]]$TimestampServers = @(
    "http://timestamp.digicert.com",
    "http://timestamp.sectigo.com",
    "http://timestamp.globalsign.com/tsa/r6advanced1"
  ),

  [string]$TimestampServer = "",

  [switch]$SelfSignedTest,

  [switch]$VerifyOnly,

  [string]$SelfSignedPfxPath = (Join-Path $env:USERPROFILE ".luchikey-signing\luchikey-test-codesign.pfx"),

  [string]$CertSubject = "CN=LuchiKey Switch (Local Test Self-Signed)"
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

function Resolve-SignTool {
  $cmd = Get-Command "signtool.exe" -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }

  $kitRoots = @(
    "${env:ProgramFiles(x86)}\Windows Kits\10\bin",
    "${env:ProgramFiles}\Windows Kits\10\bin"
  ) | Where-Object { $_ -and (Test-Path -LiteralPath $_) }

  foreach ($root in $kitRoots) {
    $candidate = Get-ChildItem -Path $root -Recurse -Filter "signtool.exe" -ErrorAction SilentlyContinue |
      Where-Object { $_.FullName -match '\\x64\\' } |
      Sort-Object FullName -Descending |
      Select-Object -First 1
    if ($candidate) { return $candidate.FullName }
  }
  return $null
}

function Ensure-PrivateDirectory([string]$DirPath) {
  if (-not (Test-Path -LiteralPath $DirPath)) {
    New-Item -ItemType Directory -Path $DirPath -Force | Out-Null
  }
  $currentUser = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
  icacls $DirPath /inheritance:r /grant:r "${currentUser}:(OI)(CI)F" | Out-Null
  if ($LASTEXITCODE -ne 0) {
    throw "Failed to tighten directory ACL on $DirPath"
  }
}

function Get-OrCreateSelfSignedCert([string]$OutPfxPath, [string]$SubjectName) {
  $dir = Split-Path -Parent $OutPfxPath
  Ensure-PrivateDirectory $dir

  $existing = Get-ChildItem -Path Cert:\CurrentUser\My |
    Where-Object { $_.Subject -eq $SubjectName -and $_.HasPrivateKey -and $_.NotAfter -gt (Get-Date).AddDays(7) } |
    Sort-Object NotAfter -Descending |
    Select-Object -First 1

  if (-not $existing) {
    Write-Host "[sign-windows] Generating self-signed CodeSigning certificate: $SubjectName"
    $existing = New-SelfSignedCertificate `
      -Type CodeSigningCert `
      -Subject $SubjectName `
      -KeyAlgorithm RSA `
      -KeyLength 2048 `
      -HashAlgorithm SHA256 `
      -CertStoreLocation "Cert:\CurrentUser\My" `
      -NotAfter (Get-Date).AddYears(2)
  } else {
    Write-Host "[sign-windows] Reusing existing self-signed certificate: $($existing.Thumbprint)"
  }

  # 仅本机测试用空口令 PFX 落盘并收紧单用户 ACL（绝不提交仓库）
  $emptyPwd = [System.Security.SecureString]::new()
  Export-PfxCertificate -Cert $existing -FilePath $OutPfxPath -Password $emptyPwd | Out-Null
  $currentUser = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
  icacls $OutPfxPath /inheritance:r /grant:r "${currentUser}:F" | Out-Null
  if ($LASTEXITCODE -ne 0) {
    throw "Failed to tighten file ACL on $OutPfxPath"
  }

  return $existing
}

function Load-PfxCertificate([string]$Path, [string]$Password) {
  if ([string]::IsNullOrEmpty($Password)) {
    return [System.Security.Cryptography.X509Certificates.X509Certificate2]::new(
      $Path,
      "",
      [System.Security.Cryptography.X509Certificates.X509KeyStorageFlags]::EphemeralKeySet
    )
  }
  return [System.Security.Cryptography.X509Certificates.X509Certificate2]::new(
    $Path,
    $Password,
    [System.Security.Cryptography.X509Certificates.X509KeyStorageFlags]::EphemeralKeySet
  )
}

function Show-SignatureStatus([string]$FilePath, [switch]$AllowUntrustedRoot) {
  $sig = Get-AuthenticodeSignature -LiteralPath $FilePath
  $sha256 = (Get-FileHash -LiteralPath $FilePath -Algorithm SHA256).Hash.ToLowerInvariant()
  $subject = if ($sig.SignerCertificate) { $sig.SignerCertificate.Subject } else { "<none>" }
  $thumb = if ($sig.SignerCertificate) { $sig.SignerCertificate.Thumbprint } else { "<none>" }
  $algo = if ($sig.SignerCertificate) { $sig.SignerCertificate.SignatureAlgorithm.FriendlyName } else { "<none>" }
  $ts = if ($sig.TimeStamperCertificate) { $sig.TimeStamperCertificate.Subject } else { "<none>" }

  Write-Host "FILE: $FilePath"
  Write-Host "  SHA256: $sha256"
  Write-Host "  Status: $($sig.Status) ($($sig.StatusMessage))"
  Write-Host "  Subject: $subject"
  Write-Host "  Thumbprint: $thumb"
  Write-Host "  CertAlgorithm: $algo"
  Write-Host "  TimeStamper: $ts"

  if (-not $sig.SignerCertificate) {
    throw "No embedded Authenticode SignerCertificate found on $FilePath"
  }
  if (-not $AllowUntrustedRoot -and $sig.Status -ne [System.Management.Automation.SignatureStatus]::Valid) {
    throw "Authenticode signature status is '$($sig.Status)' on ${FilePath}: $($sig.StatusMessage)"
  }
}

$resolvedFiles = @()
foreach ($entry in $Files) {
  if ([string]::IsNullOrWhiteSpace($entry)) { continue }
  $trimmedEntry = $entry.Trim()
  $directItem = Get-Item -LiteralPath $trimmedEntry -ErrorAction SilentlyContinue
  if ($directItem) {
    $resolvedFiles += $directItem.FullName
    continue
  }
  if ($trimmedEntry.Contains(',')) {
    foreach ($itemPath in ($trimmedEntry -split ',')) {
      $trimmed = $itemPath.Trim()
      if ([string]::IsNullOrWhiteSpace($trimmed)) { continue }
      $item = Get-Item -LiteralPath $trimmed -ErrorAction SilentlyContinue
      if ($item) {
        $resolvedFiles += $item.FullName
      } else {
        throw "Target file not found: $trimmed"
      }
    }
  } else {
    throw "Target file not found: $trimmedEntry"
  }
}
if ($resolvedFiles.Count -eq 0) {
  throw "No input files supplied."
}

if ($VerifyOnly) {
  foreach ($f in $resolvedFiles) {
    # VerifyOnly 既允许商业 valid，也允许检视已嵌入自签名证书并把实际 Status 如实打印出来
    $sig = Get-AuthenticodeSignature -LiteralPath $f
    $sha256 = (Get-FileHash -LiteralPath $f -Algorithm SHA256).Hash.ToLowerInvariant()
    $subject = if ($sig.SignerCertificate) { $sig.SignerCertificate.Subject } else { "<none>" }
    $thumb = if ($sig.SignerCertificate) { $sig.SignerCertificate.Thumbprint } else { "<none>" }
    $algo = if ($sig.SignerCertificate) { $sig.SignerCertificate.SignatureAlgorithm.FriendlyName } else { "<none>" }
    $ts = if ($sig.TimeStamperCertificate) { $sig.TimeStamperCertificate.Subject } else { "<none>" }
    Write-Host "FILE: $f"
    Write-Host "  SHA256: $sha256"
    Write-Host "  Status: $($sig.Status) ($($sig.StatusMessage))"
    Write-Host "  Subject: $subject"
    Write-Host "  Thumbprint: $thumb"
    Write-Host "  CertAlgorithm: $algo"
    Write-Host "  TimeStamper: $ts"
  }
  exit 0
}

$tempPfxPath = $null
$signingCert = $null
$signingThumbprint = $null
$existingLeafHadKey = $false
$attemptedPfxImport = $false
$preImportAllThumbprints = @()
$preImportKeyThumbprints = @()
$importedThumbprints = @()
$effectivePfxPath = $null
$effectivePfxPassword = $PfxPassword
$isSelfSigned = [bool]$SelfSignedTest
$tsaList = @()
if (-not [string]::IsNullOrWhiteSpace($TimestampServer)) {
  $tsaList = @($TimestampServer)
} else {
  $tsaList = @($TimestampServers | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
}

try {
  $signTool = Resolve-SignTool
  if ($SelfSignedTest) {
    $signingCert = Get-OrCreateSelfSignedCert -OutPfxPath $SelfSignedPfxPath -SubjectName $CertSubject
    $effectivePfxPath = $SelfSignedPfxPath
    $effectivePfxPassword = ""
  } elseif (-not [string]::IsNullOrWhiteSpace($PfxPath)) {
    if (-not (Test-Path -LiteralPath $PfxPath)) {
      throw "PFX file not found: $PfxPath"
    }
    $effectivePfxPath = (Resolve-Path -LiteralPath $PfxPath).Path
    if (-not $signTool) {
      $signingCert = Load-PfxCertificate -Path $effectivePfxPath -Password $effectivePfxPassword
    }
  } elseif (-not [string]::IsNullOrWhiteSpace($env:WINDOWS_CERT_PFX_BASE64)) {
    $tempPfxPath = Join-Path ([System.IO.Path]::GetTempPath()) ("luchikey-sign-" + [Guid]::NewGuid().ToString("N") + ".pfx")
    [System.IO.File]::WriteAllBytes($tempPfxPath, [System.Convert]::FromBase64String($env:WINDOWS_CERT_PFX_BASE64.Trim()))
    $currentUser = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
    icacls $tempPfxPath /inheritance:r /grant:r "${currentUser}:F" | Out-Null
    if ($LASTEXITCODE -ne 0) {
      throw "Failed to tighten ACL on temporary PFX $tempPfxPath"
    }
    $effectivePfxPath = $tempPfxPath
    if (-not $signTool) {
      $signingCert = Load-PfxCertificate -Path $effectivePfxPath -Password $effectivePfxPassword
    }
  } else {
    throw "No signing certificate provided. Pass -PfxPath, set WINDOWS_CERT_PFX_BASE64, or use -SelfSignedTest for local verification."
  }

  if ($signTool -and -not $isSelfSigned) {
    # 临时导入 CurrentUser\My 后按 /sha1 <thumbprint> 签名，避免 /p 明文口令出现在 signtool 命令行
    $peekCert = Load-PfxCertificate -Path $effectivePfxPath -Password $effectivePfxPassword
    try {
      $signingThumbprint = $peekCert.Thumbprint
    } finally {
      $peekCert.Dispose()
    }
    $existingLeaf = Get-Item -LiteralPath "Cert:\CurrentUser\My\$signingThumbprint" -ErrorAction SilentlyContinue
    $existingLeafHadKey = [bool]($existingLeaf -and $existingLeaf.HasPrivateKey)
    if (-not $existingLeafHadKey) {
      $securePwd = [System.Security.SecureString]::new()
      if (-not [string]::IsNullOrEmpty($effectivePfxPassword)) {
        $securePwd = ConvertTo-SecureString -String $effectivePfxPassword -AsPlainText -Force
      }
      # 仅快照导入前已具备私钥的指纹集合（以及全量指纹用于清理中途导入的链证书），
      # 避免商店原本存在同指纹无私钥叶证书时漏删新导入的私钥。
      $preStoreCerts = @(Get-ChildItem -Path "Cert:\CurrentUser\My" -ErrorAction SilentlyContinue)
      $preImportAllThumbprints = @(
        $preStoreCerts |
          Where-Object { $_ -and -not [string]::IsNullOrWhiteSpace($_.Thumbprint) } |
          ForEach-Object { $_.Thumbprint } |
          Select-Object -Unique
      )
      $preImportKeyThumbprints = @(
        $preStoreCerts |
          Where-Object { $_ -and $_.HasPrivateKey -and -not [string]::IsNullOrWhiteSpace($_.Thumbprint) } |
          ForEach-Object { $_.Thumbprint } |
          Select-Object -Unique
      )
      $attemptedPfxImport = $true
      $importedCerts = @(Import-PfxCertificate -FilePath $effectivePfxPath -CertStoreLocation "Cert:\CurrentUser\My" -Password $securePwd)
      $importedThumbprints = @(
        $importedCerts |
          Where-Object { $_ -and -not [string]::IsNullOrWhiteSpace($_.Thumbprint) -and ($preImportKeyThumbprints -notcontains $_.Thumbprint) } |
          ForEach-Object { $_.Thumbprint } |
          Select-Object -Unique
      )
      $leafWithKey = $importedCerts | Where-Object { $_.Thumbprint -eq $signingThumbprint -and $_.HasPrivateKey } | Select-Object -First 1
      if (-not $leafWithKey) {
        $leafWithKey = $importedCerts | Where-Object { $_.HasPrivateKey } | Select-Object -First 1
      }
      if (-not $leafWithKey) {
        throw "Imported PFX certificate does not expose a private key in Cert:\CurrentUser\My"
      }
      $signingThumbprint = $leafWithKey.Thumbprint
    }
  }

  foreach ($file in $resolvedFiles) {
    Write-Host "[sign-windows] Signing $file ..."
    if ($signTool -and -not $isSelfSigned) {
      $signedOk = $false
      $tsaCandidates = if ($tsaList.Count -gt 0) { $tsaList } else { @("") }
      foreach ($tsa in $tsaCandidates) {
        $signArgs = @("sign", "/fd", "SHA256", "/s", "My", "/sha1", $signingThumbprint)
        if (-not [string]::IsNullOrWhiteSpace($tsa)) {
          $signArgs += @("/tr", $tsa, "/td", "SHA256")
        }
        $signArgs += $file
        & $signTool @signArgs
        if ($LASTEXITCODE -eq 0) {
          $signedOk = $true
          break
        }
        Write-Warning "[sign-windows] signtool attempt failed (tsa='$tsa', exit=$LASTEXITCODE); retrying next TSA if available..."
        Start-Sleep -Seconds 2
      }
      if (-not $signedOk) {
        throw "signtool failed on $file across all TSA servers"
      }
    } else {
      $signedOk = $false
      $tsaCandidates = if (-not $isSelfSigned -and $tsaList.Count -gt 0) { $tsaList } else { @("") }
      foreach ($tsa in $tsaCandidates) {
        $signParams = @{
          LiteralPath = $file
          Certificate = $signingCert
          HashAlgorithm = "SHA256"
        }
        if (-not [string]::IsNullOrWhiteSpace($tsa)) {
          $signParams["TimestampServer"] = $tsa
        }
        try {
          $res = Set-AuthenticodeSignature @signParams
          $tsOk = [string]::IsNullOrWhiteSpace($tsa) -or ($null -ne $res.TimeStamperCertificate)
          if ($null -ne $res -and $null -ne $res.SignerCertificate -and $res.Status -ne [System.Management.Automation.SignatureStatus]::HashMismatch -and $tsOk) {
            $signedOk = $true
            break
          }
          $statusText = if ($res) { "$($res.Status): $($res.StatusMessage)" } else { "null result" }
          Write-Warning "[sign-windows] Set-AuthenticodeSignature attempt did not complete (tsa='$tsa', status='$statusText'); retrying next TSA if available..."
        } catch {
          Write-Warning "[sign-windows] Set-AuthenticodeSignature attempt failed (tsa='$tsa'): $($_.Exception.Message)"
        }
        if (-not [string]::IsNullOrWhiteSpace($tsa)) {
          Start-Sleep -Seconds 2
        }
      }
      if (-not $signedOk) {
        throw "Set-AuthenticodeSignature failed on $file across all TSA servers"
      }
    }

    Show-SignatureStatus -FilePath $file -AllowUntrustedRoot:$isSelfSigned
  }
} finally {
  $cleanupThumbprints = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)
  if ($attemptedPfxImport) {
    # 无论 Import-PfxCertificate 是否中途抛错，均按导入前快照做差集清理；
    # 若导入前叶证书不存在或无私钥，显式纳入 $signingThumbprint 兜底清理私钥/证书。
    foreach ($tp in $importedThumbprints) {
      if (-not [string]::IsNullOrWhiteSpace($tp) -and ($preImportKeyThumbprints -notcontains $tp) -and ($preImportAllThumbprints -notcontains $tp)) {
        [void]$cleanupThumbprints.Add($tp)
      }
    }
    if (-not $existingLeafHadKey -and -not [string]::IsNullOrWhiteSpace($signingThumbprint) -and ($preImportKeyThumbprints -notcontains $signingThumbprint)) {
      [void]$cleanupThumbprints.Add($signingThumbprint)
    }
    $postStoreCerts = @(Get-ChildItem -Path "Cert:\CurrentUser\My" -ErrorAction SilentlyContinue)
    foreach ($certItem in $postStoreCerts) {
      if (-not $certItem -or [string]::IsNullOrWhiteSpace($certItem.Thumbprint)) { continue }
      $tp = $certItem.Thumbprint
      $isNewCert = $preImportAllThumbprints -notcontains $tp
      $isNewKey = $certItem.HasPrivateKey -and ($preImportKeyThumbprints -notcontains $tp)
      if ($isNewCert -or $isNewKey) {
        [void]$cleanupThumbprints.Add($tp)
      }
    }
  }
  foreach ($tp in $cleanupThumbprints) {
    $storeCertPath = "Cert:\CurrentUser\My\$tp"
    if (Test-Path -LiteralPath $storeCertPath) {
      Remove-Item -LiteralPath $storeCertPath -DeleteKey -Force -ErrorAction SilentlyContinue
      if (Test-Path -LiteralPath $storeCertPath) {
        Remove-Item -LiteralPath $storeCertPath -Force -ErrorAction SilentlyContinue
      }
    }
  }
  if ($signingCert) {
    $signingCert.Dispose()
  }
  if ($tempPfxPath -and (Test-Path -LiteralPath $tempPfxPath)) {
    Remove-Item -LiteralPath $tempPfxPath -Force -ErrorAction SilentlyContinue
  }
}
