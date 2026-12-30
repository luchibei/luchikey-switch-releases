#!/usr/bin/env python3
"""Render the self-contained LuchiKey static download page."""

from __future__ import annotations

import argparse
import datetime
import gzip
import hashlib
import html
import json
import pathlib
import shutil
import subprocess
import sys


def parse_sha256sums(sums_path: pathlib.Path) -> dict[str, str]:
    mapping: dict[str, str] = {}
    if not sums_path.is_file():
        return mapping
    for raw_line in sums_path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line:
            continue
        parts = line.split()
        if len(parts) >= 2:
            digest = parts[0].strip().lower()
            filename = parts[-1].lstrip("*").strip()
            mapping[filename] = digest
    return mapping


def format_size(num_bytes: int) -> str:
    mib = num_bytes / (1024 * 1024)
    return f"{mib:.1f} MB ({num_bytes:,} 字节)"


def format_pub_date(raw_date: str) -> str:
    raw = (raw_date or "").strip()
    if not raw:
        return "待发布"
    try:
        dt = datetime.datetime.fromisoformat(raw.replace("Z", "+00:00"))
        bjt = dt.astimezone(datetime.timezone(datetime.timedelta(hours=8)))
        return bjt.strftime("%Y-%m-%d %H:%M (北京时间)")
    except ValueError:
        return raw


def normalize_notes(raw_notes: str, version: str) -> list[str]:
    lines = [
        line.strip().lstrip("-*•").strip()
        for line in (raw_notes or "").splitlines()
        if line.strip()
    ]
    if lines and not (len(lines) == 1 and lines[0] == f"LuchiKey Switch v{version}"):
        return lines
    return [
        "应用内直连 static.luchikey.com 自动检测更新并校验证书签名与版本绑定",
        "支持 Windows 安装版静默覆盖升级与绿色便携版免安装运行",
        "自适应系统托盘图标与代理长连接压缩优化",
    ]


def resolve_mac_downloads(
    version: str,
    version_dir: pathlib.Path,
    platforms: dict[str, dict[str, str]],
) -> list[tuple[str, str]]:
    """Return list of (label, relative_or_url_href) for available macOS builds."""
    links: list[tuple[str, str]] = []
    for arch, plat_key, arch_title in [
        ("aarch64", "darwin-aarch64", "Apple Silicon"),
        ("x86_64", "darwin-x86_64", "Intel"),
    ]:
        label = f"macOS {arch_title} (dmg / tar.gz)"
        dmg_name = f"LuchiKey-Switch_{version}_{arch}.dmg"
        tar_name = f"LuchiKey-Switch_{version}_{arch}.app.tar.gz"
        if (version_dir / dmg_name).is_file():
            links.append((f"macOS {arch_title} · .dmg", f"./v{version}/{dmg_name}"))
        elif (version_dir / tar_name).is_file():
            links.append((label, f"./v{version}/{tar_name}"))
        elif isinstance(platforms.get(plat_key), dict) and platforms[plat_key].get("url"):
            links.append((label, str(platforms[plat_key]["url"])))
    return links


def resolve_mac_curl_install_cmd(
    version: str,
    version_dir: pathlib.Path,
    platforms: dict[str, dict[str, str]],
    base_url: str,
) -> str | None:
    """Return a macOS Terminal one-liner that downloads .app.tar.gz via curl (no browser quarantine)."""
    arm_name = f"LuchiKey-Switch_{version}_aarch64.app.tar.gz"
    x64_name = f"LuchiKey-Switch_{version}_x86_64.app.tar.gz"
    has_arm = (version_dir / arm_name).is_file() or bool(
        isinstance(platforms.get("darwin-aarch64"), dict) and platforms["darwin-aarch64"].get("url")
    )
    has_x64 = (version_dir / x64_name).is_file() or bool(
        isinstance(platforms.get("darwin-x86_64"), dict) and platforms["darwin-x86_64"].get("url")
    )
    if not has_arm and not has_x64:
        return None
    base = base_url.rstrip("/")
    if has_arm and has_x64:
        arch_prefix = 'a=$(uname -m); [ "$a" = arm64 ] && a=aarch64; '
        tar_name = f"LuchiKey-Switch_{version}_${{a}}.app.tar.gz"
    elif has_arm:
        arch_prefix = ""
        tar_name = arm_name
    else:
        arch_prefix = ""
        tar_name = x64_name
    tar_url = f"{base}/v{version}/{tar_name}"
    sums_url = f"{base}/v{version}/SHA256SUMS.txt"
    return (
        '( '
        f'{arch_prefix}'
        'd=/Applications; [ -w "$d" ] || { d="$HOME/Applications"; mkdir -p "$d"; }; '
        'f=""; s=""; '
        'trap \'[ -n "$f" ] && rm -f "$f"; [ -n "$s" ] && rm -rf "$s"\' EXIT; '
        'f=$(mktemp /tmp/luchikey.XXXXXX) && '
        's=$(mktemp -d "$d/.luchikey-stage.XXXXXX") && '
        f'curl -fSL "{tar_url}" -o "$f" && '
        f'expected=$(curl -fsSL "{sums_url}" | awk -v t="{tar_name}" \'{{sub(/\\r$/,"")}} $2 == t || $2 == "*" t || $2 == "./" t {{print tolower($1); exit}}\') && '
        '[ -n "$expected" ] && '
        'actual=$(shasum -a 256 "$f" | awk \'{print tolower($1)}\') && '
        '[ "$actual" = "$expected" ] && '
        'tar -tzf "$f" >/dev/null && '
        'tar -xzf "$f" -C "$s" && '
        '[ -d "$s/LuchiKey Switch.app" ] && '
        '{ if pgrep -f \'LuchiKey Switch\\.app/Contents/MacOS/\' >/dev/null 2>&1; then '
        'osascript -e \'quit app "LuchiKey Switch"\' 2>/dev/null || true; '
        'i=0; while pgrep -f \'LuchiKey Switch\\.app/Contents/MacOS/\' >/dev/null 2>&1 && [ "$i" -lt 50 ]; do sleep 0.1; i=$((i+1)); done; '
        'fi; } && '
        'rm -rf "$d/LuchiKey Switch.app.old" && '
        '{ [ ! -e "$d/LuchiKey Switch.app" ] || mv "$d/LuchiKey Switch.app" "$d/LuchiKey Switch.app.old"; } && '
        'mv "$s/LuchiKey Switch.app" "$d/LuchiKey Switch.app" && '
        'rm -rf "$d/LuchiKey Switch.app.old" && '
        '{ xattr -cr "$d/LuchiKey Switch.app" 2>/dev/null || true; } && '
        'open "$d/LuchiKey Switch.app" )'
    )


def resolve_mac_hash_entries(
    version: str,
    version_dir: pathlib.Path,
    sums: dict[str, str],
) -> list[tuple[str, str, str]]:
    """Return list of (arch_title, filename, sha256) for macOS DMGs present with checksums."""
    entries: list[tuple[str, str, str]] = []
    for arch, arch_title in [("aarch64", "macOS Apple Silicon"), ("x86_64", "macOS Intel")]:
        dmg_name = f"LuchiKey-Switch_{version}_{arch}.dmg"
        digest = sums.get(dmg_name)
        if (version_dir / dmg_name).is_file() and digest:
            entries.append((arch_title, dmg_name, digest))
    return entries


def resolve_windows_msi(
    version: str,
    version_dir: pathlib.Path,
    sums: dict[str, str],
) -> tuple[str, int, str] | None:
    """Return (filename, size, sha256) for Windows MSI installer if present with checksum."""
    candidates = [
        version_dir / f"LuchiKey-Switch_{version}_x64_en-US.msi",
        *sorted(version_dir.glob(f"LuchiKey-Switch_{version}_x64*.msi")),
    ]
    for path in candidates:
        if path.is_file():
            digest = sums.get(path.name)
            if digest:
                return (path.name, path.stat().st_size, digest)
    return None


def resolve_linux_downloads(
    version: str,
    version_dir: pathlib.Path,
) -> list[tuple[str, str]]:
    """Return list of (label, relative_href) for available Linux builds."""
    candidates = [
        ("Linux Debian/Ubuntu · .deb", f"LuchiKey-Switch_{version}_amd64.deb"),
        ("Linux 通用 · .AppImage", f"LuchiKey-Switch_{version}_amd64.AppImage"),
        ("Linux Fedora/RHEL · .rpm", f"LuchiKey-Switch_{version}_x86_64.rpm"),
        ("Linux 便携包 · .tar.gz", f"LuchiKey-Switch_{version}_linux-x64.tar.gz"),
    ]
    links: list[tuple[str, str]] = []
    for label, filename in candidates:
        if (version_dir / filename).is_file():
            links.append((label, f"./v{version}/{filename}"))
    return links


def resolve_linux_hash_entries(
    version: str,
    version_dir: pathlib.Path,
    sums: dict[str, str],
) -> list[tuple[str, str, str]]:
    """Return list of (title, filename, sha256) for Linux packages present with checksums."""
    candidates = [
        ("Linux .deb", f"LuchiKey-Switch_{version}_amd64.deb"),
        ("Linux .AppImage", f"LuchiKey-Switch_{version}_amd64.AppImage"),
        ("Linux .rpm", f"LuchiKey-Switch_{version}_x86_64.rpm"),
        ("Linux .tar.gz", f"LuchiKey-Switch_{version}_linux-x64.tar.gz"),
    ]
    entries: list[tuple[str, str, str]] = []
    for title, filename in candidates:
        digest = sums.get(filename)
        if (version_dir / filename).is_file() and digest:
            entries.append((title, filename, digest))
    return entries


def build_manifest_webmanifest(logo_src: str | None = None) -> str:
    """Return a valid Web App Manifest for the Switch download page with real-sized PNG icons."""
    _ = logo_src
    manifest = {
        "name": "LuchiKey Switch 桌面客户端下载",
        "short_name": "LuchiKey Switch",
        "description": "LuchiKey 官方静态分发站：下载桌面客户端并核验 SHA-256 与 Ed25519 签名。",
        "lang": "zh-CN",
        "start_url": "./",
        "scope": "./",
        "display": "standalone",
        "background_color": "#f3f5fb",
        "theme_color": "#16224a",
        "icons": [
            {
                "src": "./icon-192.png",
                "sizes": "192x192",
                "type": "image/png",
                "purpose": "any",
            },
            {
                "src": "./icon-512.png",
                "sizes": "512x512",
                "type": "image/png",
                "purpose": "any",
            },
            {
                "src": "./icon-maskable-512.png",
                "sizes": "512x512",
                "type": "image/png",
                "purpose": "maskable",
            },
        ],
    }
    return json.dumps(manifest, ensure_ascii=False, indent=2) + "\n"


def compress_brotli(raw: bytes) -> bytes:
    """Compress bytes with Brotli using python brotli, brotli CLI, or Node zlib."""
    try:
        import brotli as _brotli  # type: ignore[import-not-found]

        return _brotli.compress(raw, quality=11)
    except ImportError:
        pass
    brotli_bin = shutil.which("brotli")
    if brotli_bin:
        proc = subprocess.run(
            [brotli_bin, "-q", "11", "-c"],
            input=raw,
            capture_output=True,
            check=True,
        )
        return proc.stdout
    node_bin = shutil.which("node")
    if node_bin:
        js = (
            "const fs=require('fs'),z=require('zlib');"
            "const buf=fs.readFileSync(0);"
            "const out=z.brotliCompressSync(buf,{params:{[z.constants.BROTLI_PARAM_QUALITY]:11}});"
            "fs.writeFileSync(1,out);"
        )
        proc = subprocess.run(
            [node_bin, "-e", js],
            input=raw,
            capture_output=True,
            check=True,
        )
        return proc.stdout
    raise RuntimeError(
        "No Brotli compressor found (install Python 'brotli', 'brotli' CLI, or Node.js)."
    )


def write_compressed_sidecars(
    path: pathlib.Path,
    *,
    emit_gz: bool = False,
    emit_br: bool = False,
) -> list[pathlib.Path]:
    """Write deterministic .gz / .br sidecars alongside path."""
    raw = path.read_bytes()
    written: list[pathlib.Path] = []
    if emit_gz:
        gz_path = path.with_name(path.name + ".gz")
        gz_path.write_bytes(gzip.compress(raw, compresslevel=9, mtime=0))
        written.append(gz_path)
    if emit_br:
        br_path = path.with_name(path.name + ".br")
        br_path.write_bytes(compress_brotli(raw))
        written.append(br_path)
    return written


def build_html(
    *,
    version: str,
    pub_date: str,
    setup_name: str,
    setup_size: int,
    setup_sha: str,
    portable_name: str,
    portable_size: int,
    portable_sha: str,
    notes: list[str],
    mac_downloads: list[tuple[str, str]],
    mac_hash_entries: list[tuple[str, str, str]] | None = None,
    mac_curl_install_cmd: str | None = None,
    windows_msi: tuple[str, int, str] | None = None,
    linux_downloads: list[tuple[str, str]] | None = None,
    linux_hash_entries: list[tuple[str, str, str]] | None = None,
    logo_src: str,
    base_url: str,
) -> str:
    ver_esc = html.escape(version)
    ver_js = json.dumps(version)
    pub_esc = html.escape(format_pub_date(pub_date))
    setup_name_esc = html.escape(setup_name)
    portable_name_esc = html.escape(portable_name)
    setup_sha_esc = html.escape(setup_sha)
    portable_sha_esc = html.escape(portable_sha)
    setup_size_esc = html.escape(format_size(setup_size))
    portable_size_esc = html.escape(format_size(portable_size))
    setup_href = html.escape(f"./v{version}/{setup_name}")
    portable_href = html.escape(f"./v{version}/{portable_name}")
    sums_href = html.escape(f"./v{version}/SHA256SUMS.txt")
    logo_src_esc = html.escape(logo_src)
    canonical_url = base_url.rstrip("/") + "/"
    canonical_esc = html.escape(canonical_url)
    og_image_url = base_url.rstrip("/") + "/og-switch-1200x630.png"
    og_image_esc = html.escape(og_image_url)
    ps_setup_cmd = html.escape(f"Get-FileHash .\\{setup_name} -Algorithm SHA256")
    ps_portable_cmd = html.escape(f"Get-FileHash .\\{portable_name} -Algorithm SHA256")

    if windows_msi is not None:
        msi_name, msi_size, msi_sha = windows_msi
        msi_name_esc = html.escape(msi_name)
        msi_size_esc = html.escape(format_size(msi_size))
        msi_sha_esc = html.escape(msi_sha)
        msi_href = html.escape(f"./v{version}/{msi_name}")
        ps_msi_cmd = html.escape(f"Get-FileHash .\\{msi_name} -Algorithm SHA256")
        msi_cta_block = f"""
          <div class="mac-row" aria-label="Windows MSI 安装包">
            <span class="mac-label">Windows MSI：</span>
            <a id="lk-msi-link" class="mac-pill" href="{msi_href}" download="{msi_name_esc}">{msi_name_esc} · {msi_size_esc}</a>
          </div>"""
        msi_hash_item_html = f"""
          <div class="hash-item">
            <div class="hash-meta">
              <div class="hash-file">{msi_name_esc}</div>
              <code class="hash-code">{msi_sha_esc}</code>
            </div>
            <button type="button" class="copy-btn" data-copy="{msi_sha_esc}" data-label="Windows MSI SHA-256 摘要">复制摘要</button>
          </div>"""
        msi_cmd_box_html = f"""
          <div class="cmd-box">
            <code>{ps_msi_cmd}</code>
            <button type="button" class="copy-btn" data-copy="{ps_msi_cmd}" data-label="Windows MSI PowerShell 校验命令">复制 MSI 校验命令</button>
          </div>"""
    else:
        msi_cta_block = ""
        msi_hash_item_html = ""
        msi_cmd_box_html = ""
    notes_items = "".join(f"<li>{html.escape(item)}</li>" for item in notes)

    if mac_downloads:
        mac_links_html = " · ".join(
            f'<a href="{html.escape(href)}">{html.escape(label)}</a>'
            for label, href in mac_downloads
        )
        mac_cta_html = "".join(
            f'<a class="mac-pill" href="{html.escape(href)}">{html.escape(label)}</a>'
            for label, href in mac_downloads
        )
        mac_cta_block = f"""
          <div class="mac-row" aria-label="macOS 安装包">
            <span class="mac-label">macOS：</span>
            {mac_cta_html}
          </div>"""
    else:
        mac_links_html = (
            "随后续多平台构建发布，当前 Windows x64 与 Linux x64 已可下载"
            if linux_downloads
            else "随后续多平台构建发布，当前 Windows x64 已可下载"
        )
        mac_cta_block = ""

    os_parts = ["Windows 10 / 11 (x64)"]
    if mac_downloads:
        os_parts.append("macOS 12+")
    linux_downloads = linux_downloads or []
    if linux_downloads:
        os_parts.append("Linux (x64)")
    os_spec_text = " · ".join(os_parts)

    if linux_downloads:
        linux_links_html = " · ".join(
            f'<a href="{html.escape(href)}">{html.escape(label)}</a>'
            for label, href in linux_downloads
        )
        linux_cta_html = "".join(
            f'<a class="mac-pill" href="{html.escape(href)}">{html.escape(label)}</a>'
            for label, href in linux_downloads
        )
        linux_cta_block = f"""
          <div class="mac-row" aria-label="Linux 安装包">
            <span class="mac-label">Linux：</span>
            {linux_cta_html}
          </div>"""
        linux_spec_row = f"""
            <div class="spec-row">
              <dt>Linux</dt>
              <dd>{linux_links_html}</dd>
            </div>"""
    else:
        linux_cta_block = ""
        linux_spec_row = ""

    linux_hash_entries = linux_hash_entries or []
    linux_hash_items_html = "".join(
        f"""
          <div class="hash-item">
            <div class="hash-meta">
              <div class="hash-file">{html.escape(pkg_name)}</div>
              <code class="hash-code">{html.escape(pkg_sha)}</code>
            </div>
            <button type="button" class="copy-btn" data-copy="{html.escape(pkg_sha)}" data-label="{html.escape(pkg_title)} SHA-256 摘要">复制摘要</button>
          </div>"""
        for pkg_title, pkg_name, pkg_sha in linux_hash_entries
    )
    linux_cmd_boxes_html = "".join(
        f"""
          <div class="cmd-box">
            <code>{html.escape(f'sha256sum ./{pkg_name}')}</code>
            <button type="button" class="copy-btn" data-copy="{html.escape(f'sha256sum ./{pkg_name}')}" data-label="{html.escape(pkg_title)} sha256sum 校验命令">复制 Linux 校验命令</button>
          </div>"""
        for pkg_title, pkg_name, _ in linux_hash_entries
    )
    has_mac_dmg = any(href.lower().endswith(".dmg") for _, href in mac_downloads)
    mac_xattr_cmd = 'xattr -dr com.apple.quarantine "/Applications/LuchiKey Switch.app"'
    mac_gatekeeper_html = (
        f'\n            <div style="margin-top:6px;">macOS 尚未配置 Apple 公证，通过 Chrome/Safari 下载 .dmg 首次打开时提示“已损坏，无法打开”或“无法验证开发者”属正常拦截（包本身完好）：点“取消”，拖入「应用程序」后在终端执行 <code>{html.escape(mac_xattr_cmd)}</code>，或直接使用左侧终端一行直装命令。</div>'
        if has_mac_dmg
        else ""
    )
    mac_guide_steps: list[str] = []
    if mac_curl_install_cmd:
        curl_esc = html.escape(mac_curl_install_cmd)
        mac_guide_steps.append(
            f"""
            <div class="mac-guide-item">
              <div class="mac-guide-step"><strong>方式 1（推荐 · 终端一行直装，完全不弹“已损坏”）</strong>：命令行下载不带浏览器隔离标记，自动识别 Apple Silicon / Intel 并安装打开。</div>
              <div class="cmd-box">
                <code id="lk-mac-curl-code">{curl_esc}</code>
                <button type="button" id="lk-mac-curl-btn" class="copy-btn" data-copy="{curl_esc}" data-label="macOS 终端一行直装命令">复制直装命令</button>
              </div>
            </div>"""
        )
    if has_mac_dmg:
        xattr_esc = html.escape(mac_xattr_cmd)
        mac_guide_steps.append(
            f"""
            <div class="mac-guide-item">
              <div class="mac-guide-step"><strong>方式 2（已用浏览器下载 .dmg 提示“已损坏，无法打开”）</strong>：点“取消”不要移到废纸篓，拖入「应用程序」文件夹后，在终端执行下方命令放行：</div>
              <div class="cmd-box">
                <code>{xattr_esc}</code>
                <button type="button" class="copy-btn" data-copy="{xattr_esc}" data-label="macOS Gatekeeper 放行命令">复制放行命令</button>
              </div>
            </div>"""
        )
    if mac_guide_steps:
        mac_guide_html = f"""
          <div class="mac-guide-card" aria-label="macOS 安装与首次打开提示">
            <div class="mac-guide-title">macOS 首次打开提示（未公证免报错指南）</div>
            <p class="mac-guide-lead">因尚未购买 Apple 官方公证，从浏览器下载 .dmg 首次打开可能提示“已损坏，无法打开”——安装包本身完好，任选下方一种方式即可直接启动：</p>{"".join(mac_guide_steps)}
          </div>"""
    else:
        mac_guide_html = ""
    mac_hash_entries = mac_hash_entries or []
    mac_hash_items_html = "".join(
        f"""
          <div class="hash-item">
            <div class="hash-meta">
              <div class="hash-file">{html.escape(dmg_name)}</div>
              <code class="hash-code">{html.escape(dmg_sha)}</code>
            </div>
            <button type="button" class="copy-btn" data-copy="{html.escape(dmg_sha)}" data-label="{html.escape(arch_title)} SHA-256 摘要">复制摘要</button>
          </div>"""
        for arch_title, dmg_name, dmg_sha in mac_hash_entries
    )
    mac_cmd_boxes_html = "".join(
        f"""
          <div class="cmd-box">
            <code>{html.escape(f'shasum -a 256 ./{dmg_name}')}</code>
            <button type="button" class="copy-btn" data-copy="{html.escape(f'shasum -a 256 ./{dmg_name}')}" data-label="{html.escape(arch_title)} shasum 校验命令">复制 macOS 校验命令</button>
          </div>"""
        for arch_title, dmg_name, _ in mac_hash_entries
    )

    json_ld_payload = {
        "@context": "https://schema.org",
        "@type": "SoftwareApplication",
        "name": "LuchiKey Switch",
        "alternateName": "LuchiKey 桌面客户端",
        "description": "在一个轻量桌面应用中查看中转站余额、创建与管理 API Key，并一键切换 Claude Code、Codex 与 Gemini CLI 配置。",
        "applicationCategory": "DeveloperApplication",
        "operatingSystem": ", ".join(os_parts),
        "softwareVersion": version,
        "datePublished": pub_date or None,
        "url": canonical_url,
        "downloadUrl": f"{base_url.rstrip('/')}/v{version}/{setup_name}",
        "image": og_image_url,
        "offers": {
            "@type": "Offer",
            "price": "0",
            "priceCurrency": "CNY",
        },
        "publisher": {
            "@type": "Organization",
            "name": "LuchiKey",
            "url": "https://luchikeyai.com/",
        },
    }
    if not pub_date:
        json_ld_payload.pop("datePublished", None)
    json_ld_script = json.dumps(json_ld_payload, ensure_ascii=False, indent=2).replace(
        "</", "<\\/"
    )

    return f"""<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>下载 LuchiKey v{ver_esc} — 桌面客户端</title>
  <meta name="description" content="下载 LuchiKey 桌面客户端 v{ver_esc}：查看余额、管理 API Key，一键切换 Claude Desktop、Claude Code、Codex 与 Gemini CLI 配置。">
  <meta name="theme-color" content="#f3f5fb" media="(prefers-color-scheme: light)">
  <meta name="theme-color" content="#0f1424" media="(prefers-color-scheme: dark)">
  <link rel="canonical" href="{canonical_esc}">
  <meta property="og:type" content="website">
  <meta property="og:title" content="下载 LuchiKey v{ver_esc} — 桌面客户端">
  <meta property="og:description" content="LuchiKey 官方静态分发站：提供 Windows / macOS / Linux 安装包下载及 Ed25519 / SHA-256 完整性校验。">
  <meta property="og:url" content="{canonical_esc}">
  <meta property="og:image" content="{og_image_esc}">
  <meta property="og:image:width" content="1200">
  <meta property="og:image:height" content="630">
  <meta property="og:image:alt" content="LuchiKey Switch 桌面客户端下载">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="下载 LuchiKey v{ver_esc} — 桌面客户端">
  <meta name="twitter:description" content="查余额、管 API Key，一键切换 Claude Desktop、Claude Code、Codex 与 Gemini CLI。">
  <meta name="twitter:image" content="{og_image_esc}">
  <link rel="dns-prefetch" href="https://luchikeyai.com">
  <link rel="manifest" href="./manifest.webmanifest">
  <link rel="apple-touch-icon" href="./icon-192.png">
  <link rel="icon" type="image/png" href="{logo_src_esc}">
  <script type="application/ld+json">
{json_ld_script}
  </script>
  <style>
    :root {{
      --lk-window: #f3f5fb;
      --lk-window-glow: rgba(47, 91, 234, 0.08);
      --lk-page: #ffffff;
      --lk-panel: #f2f4fa;
      --lk-panel-2: #f6f8fc;
      --lk-line: #e4e8f1;
      --lk-line-strong: #d5dceb;
      --lk-ink-1: #141b34;
      --lk-ink-2: #3b4462;
      --lk-ink-3: #525b78;
      --lk-navy: #16224a;
      --lk-navy-hover: #22306a;
      --lk-navy-fg: #ffffff;
      --lk-accent: #274fd1;
      --lk-green-bg: #e7f6ee;
      --lk-green-fg: #116943;
      --lk-amber-bg: #fff5e4;
      --lk-amber-fg: #7a4a00;
      --lk-font-sans: "Segoe UI Variable Text", "Microsoft YaHei UI", "PingFang SC", -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
      --lk-font-mono: "Cascadia Mono", Consolas, ui-monospace, SFMono-Regular, monospace;
    }}

    @media (prefers-color-scheme: dark) {{
      :root {{
        --lk-window: #0f1424;
        --lk-window-glow: rgba(91, 134, 245, 0.14);
        --lk-page: #161c2e;
        --lk-panel: #1c2236;
        --lk-panel-2: #191f32;
        --lk-line: #27304b;
        --lk-line-strong: #323e61;
        --lk-ink-1: #f0f4ff;
        --lk-ink-2: #c2cbe4;
        --lk-ink-3: #9aa6c8;
        --lk-navy: #2f5be0;
        --lk-navy-hover: #3d68ea;
        --lk-navy-fg: #ffffff;
        --lk-accent: #8cb0ff;
        --lk-green-bg: rgba(31, 179, 114, 0.16);
        --lk-green-fg: #7de2b1;
        --lk-amber-bg: rgba(245, 166, 35, 0.16);
        --lk-amber-fg: #ffd685;
      }}
    }}

    * {{
      box-sizing: border-box;
    }}

    html, body {{
      overflow-x: hidden;
    }}

    body {{
      margin: 0;
      min-height: 100vh;
      font-family: var(--lk-font-sans);
      color: var(--lk-ink-1);
      background:
        radial-gradient(960px 420px at 14% -4%, var(--lk-window-glow), transparent 65%),
        var(--lk-window);
      line-height: 1.55;
      -webkit-font-smoothing: antialiased;
    }}

    a {{
      color: var(--lk-accent);
      text-decoration: none;
    }}

    a:hover {{
      text-decoration: underline;
    }}

    a:focus-visible,
    button:focus-visible {{
      outline: 2px solid var(--lk-accent);
      outline-offset: 2px;
    }}

    button {{
      font: inherit;
      cursor: pointer;
    }}

    .visually-hidden {{
      position: absolute;
      width: 1px;
      height: 1px;
      padding: 0;
      margin: -1px;
      overflow: hidden;
      clip: rect(0, 0, 0, 0);
      white-space: nowrap;
      border: 0;
    }}

    .shell {{
      max-width: 1080px;
      margin: 0 auto;
      padding: 20px 20px 44px;
    }}

    .topbar {{
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
      padding: 4px 6px 18px;
      flex-wrap: wrap;
    }}

    .brand {{
      display: inline-flex;
      align-items: center;
      gap: 12px;
      color: var(--lk-ink-1);
      min-width: 0;
    }}

    .brand img {{
      width: 34px;
      height: 34px;
      border-radius: 10px;
      box-shadow: 0 2px 8px rgba(14, 27, 66, 0.22);
      flex-shrink: 0;
    }}

    .brand-text {{
      min-width: 0;
      display: flex;
      flex-wrap: wrap;
      align-items: baseline;
      gap: 2px 8px;
    }}

    .brand-name {{
      font-size: 16px;
      font-weight: 700;
      letter-spacing: -0.01em;
    }}

    .brand-sub {{
      font-size: 13px;
      color: var(--lk-ink-3);
      font-weight: 500;
    }}

    .top-links {{
      display: flex;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
    }}

    .nav-pill {{
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      min-height: 44px;
      padding: 0 16px;
      border-radius: 999px;
      border: 1px solid var(--lk-line-strong);
      background: var(--lk-page);
      color: var(--lk-ink-2);
      font-size: 13px;
      font-weight: 500;
      transition: background-color 140ms ease, border-color 140ms ease;
    }}

    .nav-pill:hover {{
      text-decoration: none;
      background: var(--lk-panel);
      color: var(--lk-ink-1);
    }}

    .stale-banner {{
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      flex-wrap: wrap;
      margin-bottom: 18px;
      padding: 12px 16px;
      border-radius: 16px;
      background: var(--lk-amber-bg);
      color: var(--lk-amber-fg);
      border: 1px solid rgba(245, 166, 35, 0.35);
      font-size: 13.5px;
      font-weight: 500;
    }}

    .stale-banner[hidden] {{
      display: none;
    }}

    .stale-refresh-btn {{
      flex-shrink: 0;
      height: 32px;
      padding: 0 14px;
      border-radius: 999px;
      border: 1px solid currentColor;
      background: var(--lk-page);
      color: var(--lk-ink-1);
      font-size: 12.5px;
      font-weight: 600;
    }}

    .sheet {{
      background: var(--lk-page);
      border: 1px solid var(--lk-line);
      border-radius: 28px;
      box-shadow: 0 12px 36px rgba(17, 26, 56, 0.06);
      padding: 32px;
    }}

    .hero {{
      display: grid;
      grid-template-columns: minmax(0, 1.15fr) minmax(0, 0.85fr);
      gap: 28px;
      align-items: start;
    }}

    .status-tag {{
      display: inline-flex;
      align-items: center;
      gap: 8px;
      padding: 5px 12px;
      border-radius: 999px;
      background: var(--lk-green-bg);
      color: var(--lk-green-fg);
      font-size: 13px;
      font-weight: 600;
    }}

    .status-dot {{
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: currentColor;
    }}

    h1 {{
      margin: 14px 0 10px;
      font-size: clamp(24px, 3.2vw, 34px);
      line-height: 1.2;
      letter-spacing: -0.02em;
      font-weight: 800;
    }}

    .lead {{
      margin: 0 0 22px;
      color: var(--lk-ink-2);
      font-size: 15px;
      max-width: 58ch;
    }}

    .cta-group {{
      display: flex;
      flex-direction: column;
      gap: 12px;
      max-width: 480px;
    }}

    .btn-primary,
    .btn-secondary {{
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      flex-wrap: wrap;
      width: 100%;
      min-height: 56px;
      padding: 12px 16px;
      border-radius: 16px;
      text-decoration: none;
      transition: transform 120ms ease, background-color 140ms ease, border-color 140ms ease;
    }}

    .btn-primary:hover,
    .btn-secondary:hover {{
      text-decoration: none;
    }}

    .btn-primary {{
      background: var(--lk-navy);
      color: var(--lk-navy-fg);
      border: 1px solid transparent;
      box-shadow: 0 8px 20px rgba(22, 34, 74, 0.2);
    }}

    .btn-primary:hover {{
      background: var(--lk-navy-hover);
      transform: translateY(-1px);
    }}

    .btn-secondary {{
      background: var(--lk-panel-2);
      color: var(--lk-ink-1);
      border: 1px solid var(--lk-line-strong);
    }}

    .btn-secondary:hover {{
      background: var(--lk-panel);
      border-color: var(--lk-accent);
    }}

    .btn-main {{
      display: flex;
      align-items: center;
      gap: 12px;
      min-width: 0;
      flex: 1 1 200px;
    }}

    .btn-main > span {{
      min-width: 0;
    }}

    .btn-title {{
      display: block;
      font-size: 15px;
      font-weight: 700;
      line-height: 1.3;
    }}

    .btn-sub {{
      display: block;
      font-size: 12.5px;
      opacity: 0.92;
      font-variant-numeric: tabular-nums;
      word-break: break-word;
    }}

    .btn-badge {{
      flex-shrink: 0;
      padding: 4px 10px;
      border-radius: 999px;
      font-size: 12px;
      font-weight: 600;
      background: rgba(255, 255, 255, 0.2);
    }}

    .btn-secondary .btn-badge {{
      background: var(--lk-page);
      color: var(--lk-ink-2);
      border: 1px solid var(--lk-line);
    }}

    .mac-row {{
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
      margin-top: 14px;
      font-size: 13px;
    }}

    .mac-label {{
      color: var(--lk-ink-3);
      font-weight: 600;
    }}

    .mac-pill {{
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-height: 44px;
      padding: 8px 14px;
      border-radius: 999px;
      border: 1px solid var(--lk-line-strong);
      background: var(--lk-panel-2);
      color: var(--lk-ink-1);
      font-weight: 500;
    }}

    .mirror-bar {{
      margin-top: 14px;
      padding: 10px 12px;
      border-radius: 16px;
      border: 1px solid var(--lk-line);
      background: var(--lk-panel-2);
      display: grid;
      gap: 8px;
      max-width: 480px;
    }}

    .mirror-head {{
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      font-size: 12.5px;
      color: var(--lk-ink-3);
      font-weight: 600;
    }}

    .mirror-pills {{
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }}

    .mirror-pill {{
      display: inline-flex;
      align-items: center;
      gap: 6px;
      min-height: 36px;
      padding: 0 12px;
      border-radius: 999px;
      border: 1px solid var(--lk-line-strong);
      background: var(--lk-page);
      color: var(--lk-ink-2);
      font-size: 12.5px;
      font-weight: 500;
      transition: background-color 140ms ease, border-color 140ms ease, color 140ms ease;
    }}

    .mirror-pill:hover {{
      background: var(--lk-panel);
      color: var(--lk-ink-1);
    }}

    .mirror-pill[aria-pressed="true"] {{
      background: var(--lk-navy);
      color: var(--lk-navy-fg);
      border-color: transparent;
    }}

    .mirror-rtt {{
      font-family: var(--lk-font-mono);
      font-size: 11px;
      opacity: 0.85;
      font-variant-numeric: tabular-nums;
    }}

    .alt-dl-row {{
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
      margin-top: 8px;
      font-size: 12.5px;
      color: var(--lk-ink-3);
    }}

    .alt-dl-link {{
      display: inline-flex;
      align-items: center;
      min-height: 32px;
      padding: 0 10px;
      border-radius: 999px;
      border: 1px solid var(--lk-line-strong);
      background: var(--lk-page);
      color: var(--lk-accent);
      font-size: 12px;
      font-weight: 500;
    }}

    .alt-dl-link:hover {{
      text-decoration: none;
      background: var(--lk-panel);
    }}

    .mode-notes {{
      margin: 18px 0 0;
      padding: 0;
      list-style: none;
      display: grid;
      gap: 8px;
      font-size: 13.5px;
      color: var(--lk-ink-2);
    }}

    .mode-notes strong {{
      color: var(--lk-ink-1);
    }}

    .mode-notes code {{
      font-family: var(--lk-font-mono);
      font-size: 12px;
      word-break: break-all;
    }}

    .mac-guide-card {{
      margin-top: 14px;
      padding: 14px 16px;
      border-radius: 16px;
      border: 1px solid var(--lk-line-strong);
      background: var(--lk-panel-2);
      display: grid;
      gap: 10px;
    }}

    .mac-guide-title {{
      font-size: 13.5px;
      font-weight: 700;
      color: var(--lk-ink-1);
    }}

    .mac-guide-lead {{
      margin: 0;
      font-size: 12.5px;
      line-height: 1.55;
      color: var(--lk-ink-2);
    }}

    .mac-guide-item {{
      display: grid;
      gap: 6px;
    }}

    .mac-guide-step {{
      font-size: 12.5px;
      line-height: 1.5;
      color: var(--lk-ink-2);
    }}

    .mac-guide-step strong {{
      color: var(--lk-ink-1);
    }}

    .spec-panel {{
      background: var(--lk-panel);
      border: 1px solid var(--lk-line);
      border-radius: 22px;
      padding: 20px 22px;
      min-width: 0;
    }}

    .spec-panel h2 {{
      margin: 0 0 14px;
      font-size: 15px;
      font-weight: 700;
      color: var(--lk-ink-1);
    }}

    .spec-grid {{
      margin: 0;
      display: grid;
      gap: 11px;
    }}

    .spec-row {{
      display: flex;
      justify-content: space-between;
      gap: 12px;
      font-size: 13.5px;
      border-bottom: 1px solid var(--lk-line);
      padding-bottom: 9px;
    }}

    .spec-row:last-child {{
      border-bottom: 0;
      padding-bottom: 0;
    }}

    .spec-row dt {{
      color: var(--lk-ink-3);
      flex-shrink: 0;
    }}

    .spec-row dd {{
      margin: 0;
      color: var(--lk-ink-1);
      font-weight: 600;
      text-align: right;
      font-variant-numeric: tabular-nums;
      word-break: break-word;
    }}

    .notes-box {{
      margin-top: 16px;
      padding-top: 14px;
      border-top: 1px solid var(--lk-line-strong);
    }}

    .notes-box h3 {{
      margin: 0 0 8px;
      font-size: 13.5px;
      font-weight: 700;
      color: var(--lk-ink-1);
    }}

    .notes-box ul {{
      margin: 0;
      padding-left: 18px;
      font-size: 13px;
      color: var(--lk-ink-2);
      display: grid;
      gap: 5px;
    }}

    .smartscreen-note {{
      margin-top: 14px;
      padding: 11px 13px;
      border-radius: 14px;
      background: var(--lk-amber-bg);
      color: var(--lk-amber-fg);
      font-size: 12.5px;
      line-height: 1.5;
    }}

    .verify-section {{
      margin-top: 28px;
      padding-top: 24px;
      border-top: 1px solid var(--lk-line);
    }}

    .verify-head {{
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 14px;
      flex-wrap: wrap;
      margin-bottom: 14px;
    }}

    .verify-head h2 {{
      margin: 0;
      font-size: 16px;
      font-weight: 700;
    }}

    .verify-links {{
      display: flex;
      gap: 16px;
      font-size: 13px;
      flex-wrap: wrap;
    }}

    .hash-list {{
      display: grid;
      gap: 10px;
    }}

    .hash-item {{
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 14px;
      padding: 12px 14px;
      border-radius: 16px;
      background: var(--lk-panel-2);
      border: 1px solid var(--lk-line);
      flex-wrap: wrap;
    }}

    .hash-meta {{
      min-width: 0;
      flex: 1 1 260px;
    }}

    .hash-file {{
      font-size: 13.5px;
      font-weight: 600;
      color: var(--lk-ink-1);
      word-break: break-word;
    }}

    .hash-code {{
      display: block;
      margin-top: 4px;
      font-family: var(--lk-font-mono);
      font-size: 12px;
      color: var(--lk-ink-2);
      word-break: break-all;
    }}

    .copy-btn {{
      flex-shrink: 0;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-height: 44px;
      min-width: 44px;
      padding: 0 14px;
      border-radius: 999px;
      border: 1px solid var(--lk-line-strong);
      background: var(--lk-page);
      color: var(--lk-ink-2);
      font-size: 12.5px;
      font-weight: 500;
    }}

    .copy-btn:hover {{
      background: var(--lk-panel);
      color: var(--lk-ink-1);
    }}

    .copy-btn[data-copied="1"] {{
      border-color: var(--lk-green-fg);
      color: var(--lk-green-fg);
    }}

    .cmd-list {{
      margin-top: 10px;
      display: grid;
      gap: 8px;
    }}

    .cmd-box {{
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 11px 14px;
      border-radius: 14px;
      background: var(--lk-panel);
      border: 1px solid var(--lk-line);
      flex-wrap: wrap;
    }}

    .cmd-box code {{
      font-family: var(--lk-font-mono);
      font-size: 12.5px;
      color: var(--lk-ink-1);
      word-break: break-all;
      min-width: 0;
      flex: 1 1 220px;
    }}

    .footer {{
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      flex-wrap: wrap;
      margin-top: 18px;
      padding: 0 6px;
      font-size: 12.5px;
      color: var(--lk-ink-3);
    }}

    .showcase-panel {{
      margin-top: 26px;
      padding: 18px;
      border-radius: 22px;
      background: var(--lk-panel-2);
      border: 1px solid var(--lk-line);
    }}

    .showcase-head {{
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 8px 16px;
      margin-bottom: 14px;
    }}

    .showcase-head h2 {{
      margin: 0;
      font-size: 16px;
      font-weight: 800;
      color: var(--lk-ink-1);
    }}

    .showcase-head p {{
      margin: 0;
      font-size: 13px;
      color: var(--lk-ink-3);
    }}

    .showcase-frame {{
      margin: 0;
      border-radius: 16px;
      overflow: hidden;
      background: #09152f;
      border: 1px solid var(--lk-line);
      aspect-ratio: 1200 / 680;
    }}

    .showcase-frame img {{
      display: block;
      width: 100%;
      height: 100%;
      object-fit: cover;
    }}

    @media (max-width: 820px) {{
      .shell {{
        padding: 14px 12px 32px;
      }}
      .sheet {{
        padding: 20px 18px;
        border-radius: 22px;
      }}
      .hero {{
        grid-template-columns: 1fr;
        gap: 20px;
      }}
    }}

    @media (max-width: 480px) {{
      .sheet {{
        padding: 16px 14px;
        border-radius: 18px;
      }}
      .spec-panel {{
        padding: 16px 14px;
      }}
      .spec-row {{
        flex-wrap: wrap;
        gap: 4px 10px;
      }}
      .spec-row dd {{
        text-align: left;
      }}
      .hash-meta,
      .cmd-box code {{
        flex-basis: 100%;
      }}
    }}

    @media (prefers-reduced-motion: reduce) {{
      *, *::before, *::after {{
        transition-duration: 0.01ms !important;
        animation-duration: 0.01ms !important;
      }}
    }}
  </style>
</head>
<body>
  <main class="shell">
    <header class="topbar">
      <div class="brand">
        <img src="{logo_src_esc}" alt="LuchiKey" width="34" height="34">
        <div class="brand-text">
          <span class="brand-name">LuchiKey</span>
          <span class="brand-sub">官方静态分发站</span>
        </div>
      </div>
      <nav class="top-links" aria-label="常用入口">
        <a class="nav-pill" id="lk-console-link" href="https://luchikeyai.com" target="_blank" rel="noopener noreferrer">控制台首页</a>
        <a class="nav-pill" id="lk-docs-link" href="https://luchikeyai.com/api-docs" target="_blank" rel="noopener noreferrer">接口文档</a>
        <a class="nav-pill" id="lk-mirror-link" hidden style="display:none"></a>
      </nav>
    </header>

    <section class="sheet">
      <div id="lk-stale-banner" class="stale-banner" hidden role="status">
        <span id="lk-stale-text"></span>
        <button type="button" class="stale-refresh-btn" id="lk-stale-refresh">刷新页面</button>
      </div>

      <div class="hero">
        <div>
          <span class="status-tag">
            <span class="status-dot" aria-hidden="true"></span>
            <span id="lk-version-badge">当前最新版本 v{ver_esc}</span>
          </span>
          <h1>下载 LuchiKey 桌面客户端</h1>
          <p class="lead">
            在一个轻量桌面应用中查看中转站余额、创建与管理 API Key，并一键切换 Claude Desktop、Claude Code、Codex 与 Gemini CLI 配置。所有安装包均托管于 LuchiKey 自建静态加速源。
          </p>

          <div class="cta-group">
            <a id="lk-setup-link" class="btn-primary" href="{setup_href}" download="{setup_name_esc}">
              <span class="btn-main">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
                  <polyline points="7 10 12 15 17 10"/>
                  <line x1="12" y1="15" x2="12" y2="3"/>
                </svg>
                <span>
                  <span class="btn-title">下载 Windows 安装版</span>
                  <span class="btn-sub">{setup_name_esc} · {setup_size_esc}</span>
                </span>
              </span>
              <span class="btn-badge">推荐 · 自动更新</span>
            </a>

            <a id="lk-portable-link" class="btn-secondary" href="{portable_href}" download="{portable_name_esc}">
              <span class="btn-main">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <rect x="3" y="4" width="18" height="16" rx="3"/>
                  <path d="M8 10h8"/>
                  <path d="M8 14h5"/>
                </svg>
                <span>
                  <span class="btn-title">下载 Windows 便携压缩包</span>
                  <span class="btn-sub">{portable_name_esc} · {portable_size_esc}</span>
                </span>
              </span>
              <span class="btn-badge">免安装 ZIP</span>
            </a>
          </div>
          <div class="alt-dl-row" id="lk-alt-downloads" aria-label="Windows 安装包备用下载">
            <span>备用下载：</span>
            <a class="alt-dl-link" data-mirror-host="app.luchikey.org" data-rel="{setup_href}" href="https://app.luchikey.org/luchikey-switch/v{ver_esc}/{setup_name_esc}" download="{setup_name_esc}">.org 备用源</a>
            <a class="alt-dl-link" data-mirror-host="static.luchi.cc" data-rel="{setup_href}" href="https://static.luchi.cc/luchikey-switch/v{ver_esc}/{setup_name_esc}" download="{setup_name_esc}">.cc 备用源</a>
          </div>
          <div class="mirror-bar" id="lk-mirror-bar" aria-label="下载线路切换">
            <div class="mirror-head">
              <span>下载线路</span>
              <span id="lk-mirror-hint">点击可切换全部安装包下载源</span>
            </div>
            <div class="mirror-pills" role="group" aria-label="选择下载镜像">
              <button type="button" class="mirror-pill" data-select-mirror="static.luchikey.com" aria-pressed="true">主源 (static.luchikey.com) <span class="mirror-rtt" data-rtt-for="static.luchikey.com"></span></button>
              <button type="button" class="mirror-pill" data-select-mirror="app.luchikey.org" aria-pressed="false">备用 (.org) <span class="mirror-rtt" data-rtt-for="app.luchikey.org"></span></button>
              <button type="button" class="mirror-pill" data-select-mirror="static.luchi.cc" aria-pressed="false">备用 (.cc) <span class="mirror-rtt" data-rtt-for="static.luchi.cc"></span></button>
            </div>
          </div>{msi_cta_block}{mac_cta_block}{mac_guide_html}{linux_cta_block}

          <ul class="mode-notes">
            <li><strong>安装版 (.exe)</strong>：支持应用内检测新版本、Ed25519 验签（含版本防降级绑定）与一键静默覆盖升级，不丢失现有配置与登录状态。</li>
            <li><strong>便携版 (.zip)</strong>：内含 <code>luchikey-switch.exe</code> 与 <code>portable.ini</code> 标记（MinGW 交叉构建另附带 <code>WebView2Loader.dll</code>），解压后即开即用；升级时下载新版压缩包解压覆盖原有程序及同目录运行库（保留 <code>portable.ini</code>），配置与数据保存在 <code>%USERPROFILE%\\.luchikey-switch</code>，不会因覆盖而丢失。</li>
            <li><strong>Windows WebView2 运行时说明</strong>：为保持安装包轻量，本程序不内置百兆离线 WebView2 安装包；若较老的 Windows 10 / LTSC 或便携版首次启动提示缺少 WebView2 Runtime，请前往微软官网安装 <a href="https://developer.microsoft.com/microsoft-edge/webview2/" target="_blank" rel="noopener noreferrer">Microsoft Edge WebView2 运行时</a>，或在终端执行 <code>winget install Microsoft.EdgeWebView2Runtime</code> 后重新打开。</li>
          </ul>
        </div>

        <aside class="spec-panel" aria-label="版本信息">
          <h2>发布规格</h2>
          <dl class="spec-grid">
            <div class="spec-row">
              <dt>版本号</dt>
              <dd id="lk-spec-version">v{ver_esc}</dd>
            </div>
            <div class="spec-row">
              <dt>发布时间</dt>
              <dd id="lk-spec-date">{pub_esc}</dd>
            </div>
            <div class="spec-row">
              <dt>运行系统</dt>
              <dd>{os_spec_text}</dd>
            </div>
            <div class="spec-row">
              <dt>更新验签</dt>
              <dd>Ed25519 (minisign)</dd>
            </div>
            <div class="spec-row">
              <dt>macOS</dt>
              <dd>{mac_links_html}</dd>
            </div>{linux_spec_row}
          </dl>

          <div class="notes-box">
            <h3>版本更新说明</h3>
            <ul id="lk-release-notes">
              {notes_items}
            </ul>
          </div>

          <div class="smartscreen-note">
            提示：首次安装若遇 Windows SmartScreen 拦截提示，可点击“更多信息 → 仍要运行”，并在下方比对安装包 SHA-256 摘要确认文件完整一致。{mac_gatekeeper_html}
          </div>
        </aside>
      </div>

      <section class="showcase-panel" id="lk-showcase-panel" aria-label="客户端界面预览">
        <div class="showcase-head">
          <h2>客户端界面预览</h2>
          <p>一屏掌控余额、API Key 与四款主力工具的中转 / 官方无感切换</p>
        </div>
        <figure class="showcase-frame">
          <img
            src="./switch-showcase.webp"
            alt="LuchiKey Switch 桌面客户端界面预览：左侧会员卡包与导航，右侧 Claude Desktop、Claude Code、Codex、Gemini CLI 工具切换卡"
            width="1200"
            height="680"
            loading="lazy"
            decoding="async"
            onerror="var p=document.getElementById('lk-showcase-panel');if(p)p.hidden=true;"
          >
        </figure>
      </section>

      <section class="verify-section" aria-label="完整性校验">
        <div class="verify-head">
          <h2>文件完整性校验 (SHA-256)</h2>
          <div class="verify-links">
            <a href="{sums_href}">查看 SHA256SUMS.txt</a>
            <a href="./latest.json">查看更新清单 latest.json</a>
          </div>
        </div>
        <span id="lk-copy-status" class="visually-hidden" aria-live="polite"></span>

        <div class="hash-list">
          <div class="hash-item">
            <div class="hash-meta">
              <div class="hash-file">{setup_name_esc}</div>
              <code class="hash-code">{setup_sha_esc}</code>
            </div>
            <button type="button" class="copy-btn" data-copy="{setup_sha_esc}" data-label="安装版 SHA-256 摘要">复制摘要</button>
          </div>

          <div class="hash-item">
            <div class="hash-meta">
              <div class="hash-file">{portable_name_esc}</div>
              <code class="hash-code">{portable_sha_esc}</code>
            </div>
            <button type="button" class="copy-btn" data-copy="{portable_sha_esc}" data-label="便携版 SHA-256 摘要">复制摘要</button>
          </div>{msi_hash_item_html}{mac_hash_items_html}{linux_hash_items_html}
        </div>

        <div class="cmd-list">
          <div class="cmd-box">
            <code>{ps_setup_cmd}</code>
            <button type="button" class="copy-btn" data-copy="{ps_setup_cmd}" data-label="安装版 PowerShell 校验命令">复制安装版校验命令</button>
          </div>
          <div class="cmd-box">
            <code>{ps_portable_cmd}</code>
            <button type="button" class="copy-btn" data-copy="{ps_portable_cmd}" data-label="便携版 PowerShell 校验命令">复制便携版校验命令</button>
          </div>{msi_cmd_box_html}{mac_cmd_boxes_html}{linux_cmd_boxes_html}
        </div>
      </section>
    </section>

    <footer class="footer">
      <span>基于开源项目 <a href="https://github.com/farion1231/cc-switch" target="_blank" rel="noopener noreferrer">CC Switch</a>（MIT License）构建 · <a href="https://luchikey-hub-qf2nozuurq-uc.a.run.app" target="_blank" rel="noopener noreferrer">异地状态与容灾中心</a>。</span>
      <span id="lk-footer-source">更新来源：static.luchikey.com/luchikey-switch</span>
    </footer>
  </main>

  <script>
    (function () {{
      var pageVersion = {ver_js};
      var statusEl = document.getElementById("lk-copy-status");

      function fallbackCopy(text) {{
        var area = document.createElement("textarea");
        area.value = text;
        area.setAttribute("readonly", "");
        area.style.position = "fixed";
        area.style.opacity = "0";
        document.body.appendChild(area);
        area.select();
        var copied = false;
        try {{
          copied = Boolean(document.execCommand("copy"));
        }} finally {{
          document.body.removeChild(area);
        }}
        return copied;
      }}

      document.querySelectorAll("[data-copy]").forEach(function (btn) {{
        var originalText = btn.textContent;
        var resetTimer = null;
        btn.addEventListener("click", function () {{
          var value = btn.getAttribute("data-copy") || "";
          var label = btn.getAttribute("data-label") || "内容";
          var done = function () {{
            if (resetTimer !== null) clearTimeout(resetTimer);
            btn.setAttribute("data-copied", "1");
            btn.textContent = "已复制";
            if (statusEl) statusEl.textContent = "已复制 " + label;
            resetTimer = setTimeout(function () {{
              btn.removeAttribute("data-copied");
              btn.textContent = originalText;
              resetTimer = null;
            }}, 1800);
          }};
          var fail = function () {{
            if (statusEl) statusEl.textContent = "自动复制失败，请手动选中复制 " + label;
          }};
          if (navigator.clipboard && navigator.clipboard.writeText) {{
            navigator.clipboard.writeText(value).then(done).catch(function () {{
              if (fallbackCopy(value)) done();
              else fail();
            }});
          }} else if (fallbackCopy(value)) {{
            done();
          }} else {{
            fail();
          }}
        }});
      }});

      function parseSemver(ver) {{
        var cleaned = String(ver || "").trim().replace(/^[vV]/, "");
        var plusIdx = cleaned.indexOf("+");
        if (plusIdx !== -1) cleaned = cleaned.slice(0, plusIdx);
        var dashIdx = cleaned.indexOf("-");
        var core = dashIdx === -1 ? cleaned : cleaned.slice(0, dashIdx);
        var pre = dashIdx === -1 ? "" : cleaned.slice(dashIdx + 1);
        var parts = core.split(".");
        if (parts.length !== 3) return null;
        var nums = [];
        for (var i = 0; i < 3; i += 1) {{
          if (!/^\\d+$/.test(parts[i])) return null;
          nums.push(Number(parts[i]));
        }}
        return {{ nums: nums, pre: pre ? pre.split(".") : [] }};
      }}

      function compareSemver(a, b) {{
        var pa = parseSemver(a);
        var pb = parseSemver(b);
        if (!pa || !pb) return String(a) === String(b) ? 0 : null;
        for (var i = 0; i < 3; i += 1) {{
          if (pa.nums[i] !== pb.nums[i]) return pa.nums[i] > pb.nums[i] ? 1 : -1;
        }}
        if (pa.pre.length === 0 && pb.pre.length === 0) return 0;
        if (pa.pre.length === 0) return 1;
        if (pb.pre.length === 0) return -1;
        var len = Math.max(pa.pre.length, pb.pre.length);
        for (var j = 0; j < len; j += 1) {{
          var xa = pa.pre[j];
          var xb = pb.pre[j];
          if (xa === undefined) return -1;
          if (xb === undefined) return 1;
          if (xa === xb) continue;
          var na = /^\\d+$/.test(xa);
          var nb = /^\\d+$/.test(xb);
          if (na && nb) return Number(xa) > Number(xb) ? 1 : -1;
          if (na !== nb) return na ? -1 : 1;
          return xa > xb ? 1 : -1;
        }}
        return 0;
      }}

      fetch("./latest.json", {{ cache: "no-store" }})
        .then(function (resp) {{
          return resp.ok ? resp.json() : null;
        }})
        .then(function (manifest) {{
          if (!manifest || !manifest.version) return;
          var latestVer = String(manifest.version).trim();
          if (!latestVer || latestVer === pageVersion) return;
          var cmp = compareSemver(latestVer, pageVersion);
          if (cmp === 0) return;
          var banner = document.getElementById("lk-stale-banner");
          var textEl = document.getElementById("lk-stale-text");
          var refreshBtn = document.getElementById("lk-stale-refresh");
          if (textEl) {{
            textEl.textContent =
              cmp !== null && cmp < 0
                ? "检测到线上当前生效版本已切换为 v" + latestVer + "，当前页面为缓存页 v" + pageVersion + "，请刷新获取最新下载地址与校验和。"
                : "检测到最新正式版本 v" + latestVer + " 已发布，当前页面为缓存页 v" + pageVersion + "，请刷新获取最新下载地址与校验和。";
          }}
          if (refreshBtn) {{
            refreshBtn.addEventListener("click", function () {{
              window.location.replace(window.location.pathname + "?r=" + Date.now());
            }});
          }}
          if (banner) banner.hidden = false;
        }})
        .catch(function () {{}});
      (function () {{
        var mirrorEl = document.getElementById("lk-mirror-link");
        var consoleEl = document.getElementById("lk-console-link");
        var docsEl = document.getElementById("lk-docs-link");
        var footerEl = document.getElementById("lk-footer-source");
        var host = String((window.location && window.location.hostname) || "").toLowerCase();
        var aiHost = ["luchikeyai", "com"].join(".");
        var orgHost = ["app", "luchikey", "org"].join(".");
        var ccHost = ["static", "luchi", "cc"].join(".");
        var comHost = ["static", "luchikey", "com"].join(".");
        var cnHost = ["static", "luchikey", "cn"].join(".");
        var relayOrigin = "";
        var targetHost = "";
        var label = "";
        if (host === aiHost) {{
          relayOrigin = "https://" + aiHost;
          targetHost = orgHost;
          label = "备用下载 (app.luchikey.org)";
        }} else if (host === orgHost) {{
          relayOrigin = "https://" + orgHost;
          targetHost = comHost;
          label = "主下载站 (static.luchikey.com)";
        }} else if (host === ccHost) {{
          relayOrigin = "https://" + ["sub2api", "luchi", "cc"].join(".");
          targetHost = comHost;
          label = "主下载站 (static.luchikey.com)";
        }} else if (host === comHost) {{
          relayOrigin = "https://" + aiHost;
          targetHost = orgHost;
          label = "备用下载 (app.luchikey.org)";
        }} else if (host === cnHost) {{
          relayOrigin = "https://" + ["sub2api", "luchikey", "cn"].join(".");
          targetHost = comHost;
          label = "主下载站 (static.luchikey.com)";
        }} else {{
          return;
        }}
        var macCurlCode = document.getElementById("lk-mac-curl-code");
        var macCurlBtn = document.getElementById("lk-mac-curl-btn");
        var curOrigin = String((window.location && window.location.origin) || "");
        if (curOrigin && /^https:\\/\\//i.test(curOrigin)) {{
          var basePrefix = curOrigin + "/luchikey-switch/v";
          var curlUrlRe = /https:\\/\\/[^\\/"\\s]+\\/luchikey-switch\\/v/g;
          if (macCurlCode && macCurlCode.textContent) {{
            macCurlCode.textContent = macCurlCode.textContent.replace(curlUrlRe, basePrefix);
          }}
          if (macCurlBtn) {{
            var rawCopy = macCurlBtn.getAttribute("data-copy");
            if (rawCopy) {{
              macCurlBtn.setAttribute("data-copy", rawCopy.replace(curlUrlRe, basePrefix));
            }}
          }}
        }}
        if (consoleEl) consoleEl.href = relayOrigin;
        if (docsEl) docsEl.href = relayOrigin + "/api-docs";
        if (footerEl) footerEl.textContent = "更新来源：" + host + "/luchikey-switch";
        if (!mirrorEl) return;
        var path = String((window.location && window.location.pathname) || "/");
        var search = String((window.location && window.location.search) || "");
        var hash = String((window.location && window.location.hash) || "");
        mirrorEl.href = "https://" + targetHost + path + search + hash;
        mirrorEl.rel = "noopener";
        mirrorEl.textContent = label;
        mirrorEl.title = targetHost;
        mirrorEl.hidden = false;
        mirrorEl.removeAttribute("style");
      }})();
      (function () {{
        var mirrorBar = document.getElementById("lk-mirror-bar");
        if (!mirrorBar) return;
        var currentHost = String((window.location && window.location.hostname) || "").toLowerCase();
        var comHost = ["static", "luchikey", "com"].join(".");
        var orgHost = ["app", "luchikey", "org"].join(".");
        var ccHost = ["static", "luchi", "cc"].join(".");
        var mirrors = [comHost, orgHost, ccHost];
        var mirrorLabels = {{}};
        mirrorLabels[comHost] = "static.luchikey.com";
        mirrorLabels[orgHost] = ".org";
        mirrorLabels[ccHost] = ".cc";
        var activeMirror = mirrors.indexOf(currentHost) !== -1 ? currentHost : comHost;
        var relLinks = [];
        document.querySelectorAll('a[href^="./v"]').forEach(function (a) {{
          var rawHref = a.getAttribute("href");
          if (rawHref) relLinks.push({{ el: a, rel: rawHref }});
        }});
        var hintEl = document.getElementById("lk-mirror-hint");
        var altLinks = document.querySelectorAll("#lk-alt-downloads a[data-mirror-host]");

        function applyMirror(targetHost) {{
          activeMirror = targetHost;
          var sameHost = targetHost === currentHost;
          relLinks.forEach(function (item) {{
            item.el.setAttribute(
              "href",
              sameHost ? item.rel : "https://" + targetHost + "/luchikey-switch/" + item.rel.slice(2)
            );
          }});
          mirrorBar.querySelectorAll("[data-select-mirror]").forEach(function (btn) {{
            btn.setAttribute(
              "aria-pressed",
              btn.getAttribute("data-select-mirror") === targetHost ? "true" : "false"
            );
          }});
          var alts = mirrors.filter(function (m) {{ return m !== targetHost; }});
          altLinks.forEach(function (a, idx) {{
            var altHost = alts[idx];
            if (!altHost) return;
            var rel = a.getAttribute("data-rel") || "";
            a.setAttribute("data-mirror-host", altHost);
            a.setAttribute("href", "https://" + altHost + "/luchikey-switch/" + rel.slice(2));
            a.textContent = mirrorLabels[altHost] + " 备用源";
          }});
        }}

        mirrorBar.querySelectorAll("[data-select-mirror]").forEach(function (btn) {{
          btn.addEventListener("click", function () {{
            var m = btn.getAttribute("data-select-mirror");
            if (!m) return;
            applyMirror(m);
            if (hintEl) hintEl.textContent = "已切换至 " + m;
          }});
        }});

        applyMirror(activeMirror);

        function probeMirrors() {{
          if (typeof fetch !== "function" || typeof AbortController !== "function") return;
          var best = null;
          var done = 0;
          mirrors.forEach(function (mHost) {{
            var badge = mirrorBar.querySelector('[data-rtt-for="' + mHost + '"]');
            var ctrl = new AbortController();
            var timer = setTimeout(function () {{ ctrl.abort(); }}, 2500);
            var start = (window.performance && performance.now) ? performance.now() : Date.now();
            fetch("https://" + mHost + "/luchikey-switch/latest.json?probe=1", {{
              method: "GET",
              cache: "no-store",
              mode: "cors",
              signal: ctrl.signal
            }})
              .then(function (resp) {{
                clearTimeout(timer);
                if (!resp || !resp.ok) return;
                var end = (window.performance && performance.now) ? performance.now() : Date.now();
                var rtt = Math.max(1, Math.round(end - start));
                if (badge) badge.textContent = rtt + "ms";
                if (!best || rtt < best.rtt) best = {{ host: mHost, rtt: rtt }};
              }})
              .catch(function () {{
                clearTimeout(timer);
                if (badge) badge.textContent = "";
              }})
              .finally(function () {{
                done += 1;
                if (done === mirrors.length && best && hintEl) {{
                  hintEl.textContent = "推荐最快：" + mirrorLabels[best.host] + " (" + best.rtt + "ms)";
                }}
              }});
          }});
        }}

        if (typeof window.requestIdleCallback === "function") {{
          window.requestIdleCallback(probeMirrors, {{ timeout: 1500 }});
        }} else {{
          setTimeout(probeMirrors, 200);
        }}
      }})();
    }})();
  </script>
</body>
</html>
"""


def _resolve_from_downloads_json(
    downloads: dict,
    version: str,
    base_url: str,
) -> dict:
    """Extract installer/platform metadata directly from a live downloads.json."""
    artifacts = downloads.get("artifacts") or []
    by_id = {
        str(a.get("id")): a for a in artifacts if isinstance(a, dict) and a.get("id")
    }
    setup = by_id.get("windows-x64-nsis")
    portable = by_id.get("windows-x64-portable")
    if not setup or not portable:
        raise SystemExit("downloads.json missing windows-x64-nsis or windows-x64-portable")

    mac_downloads: list[tuple[str, str]] = []
    mac_hash_entries: list[tuple[str, str, str]] = []
    mac_platforms: dict[str, dict[str, str]] = {}
    for arch, plat_key, arch_title, dmg_id, app_id in [
        ("aarch64", "darwin-aarch64", "Apple Silicon", "macos-aarch64-dmg", "macos-aarch64-app"),
        ("x86_64", "darwin-x86_64", "Intel", "macos-x64-dmg", "macos-x64-app"),
    ]:
        dmg = by_id.get(dmg_id)
        app = by_id.get(app_id)
        if app and app.get("filename"):
            mac_platforms[plat_key] = {
                "url": f"{base_url.rstrip('/')}/v{version}/{app['filename']}"
            }
        if dmg and dmg.get("filename"):
            mac_downloads.append((f"macOS {arch_title} · .dmg", f"./v{version}/{dmg['filename']}"))
            if dmg.get("sha256"):
                mac_hash_entries.append((f"macOS {arch_title}", str(dmg["filename"]), str(dmg["sha256"]).lower()))
        elif app and app.get("filename"):
            mac_downloads.append((f"macOS {arch_title} (dmg / tar.gz)", f"./v{version}/{app['filename']}"))

    windows_msi = None
    msi = by_id.get("windows-x64-msi")
    if msi and msi.get("filename") and msi.get("sha256"):
        windows_msi = (str(msi["filename"]), int(msi["size"]), str(msi["sha256"]).lower())

    linux_downloads: list[tuple[str, str]] = []
    linux_hash_entries: list[tuple[str, str, str]] = []
    for art_id, label, hash_title in [
        ("linux-x64-deb", "Linux Debian/Ubuntu · .deb", "Linux .deb"),
        ("linux-x64-appimage", "Linux 通用 · .AppImage", "Linux .AppImage"),
        ("linux-x64-rpm", "Linux Fedora/RHEL · .rpm", "Linux .rpm"),
        ("linux-x64-tar", "Linux 便携包 · .tar.gz", "Linux .tar.gz"),
    ]:
        art = by_id.get(art_id)
        if art and art.get("filename"):
            linux_downloads.append((label, f"./v{version}/{art['filename']}"))
            if art.get("sha256"):
                linux_hash_entries.append((hash_title, str(art["filename"]), str(art["sha256"]).lower()))

    has_arm = "darwin-aarch64" in mac_platforms
    has_x64 = "darwin-x86_64" in mac_platforms
    mac_curl_cmd = None
    if has_arm or has_x64:
        base = base_url.rstrip("/")
        if has_arm and has_x64:
            arch_prefix = 'a=$(uname -m); [ "$a" = arm64 ] && a=aarch64; '
            tar_name = f"LuchiKey-Switch_{version}_${{a}}.app.tar.gz"
        elif has_arm:
            arch_prefix = ""
            tar_name = f"LuchiKey-Switch_{version}_aarch64.app.tar.gz"
        else:
            arch_prefix = ""
            tar_name = f"LuchiKey-Switch_{version}_x86_64.app.tar.gz"
        tar_url = f"{base}/v{version}/{tar_name}"
        sums_url = f"{base}/v{version}/SHA256SUMS.txt"
        mac_curl_cmd = (
            '( '
            f'{arch_prefix}'
            'd=/Applications; [ -w "$d" ] || { d="$HOME/Applications"; mkdir -p "$d"; }; '
            'f=""; s=""; '
            'trap \'[ -n "$f" ] && rm -f "$f"; [ -n "$s" ] && rm -rf "$s"\' EXIT; '
            'f=$(mktemp /tmp/luchikey.XXXXXX) && '
            's=$(mktemp -d "$d/.luchikey-stage.XXXXXX") && '
            f'curl -fSL "{tar_url}" -o "$f" && '
            f'expected=$(curl -fsSL "{sums_url}" | awk -v t="{tar_name}" \'{{sub(/\\r$/,"")}} $2 == t || $2 == "*" t || $2 == "./" t {{print tolower($1); exit}}\') && '
            '[ -n "$expected" ] && '
            'actual=$(shasum -a 256 "$f" | awk \'{print tolower($1)}\') && '
            '[ "$actual" = "$expected" ] && '
            'tar -tzf "$f" >/dev/null && '
            'tar -xzf "$f" -C "$s" && '
            '[ -d "$s/LuchiKey Switch.app" ] && '
            '{ if pgrep -f \'LuchiKey Switch\\.app/Contents/MacOS/\' >/dev/null 2>&1; then '
            'osascript -e \'quit app "LuchiKey Switch"\' 2>/dev/null || true; '
            'i=0; while pgrep -f \'LuchiKey Switch\\.app/Contents/MacOS/\' >/dev/null 2>&1 && [ "$i" -lt 50 ]; do sleep 0.1; i=$((i+1)); done; '
            'fi; } && '
            'rm -rf "$d/LuchiKey Switch.app.old" && '
            '{ [ ! -e "$d/LuchiKey Switch.app" ] || mv "$d/LuchiKey Switch.app" "$d/LuchiKey Switch.app.old"; } && '
            'mv "$s/LuchiKey Switch.app" "$d/LuchiKey Switch.app" && '
            'rm -rf "$d/LuchiKey Switch.app.old" && '
            '{ xattr -cr "$d/LuchiKey Switch.app" 2>/dev/null || true; } && '
            'open "$d/LuchiKey Switch.app" )'
        )

    return {
        "setup_name": str(setup["filename"]),
        "setup_size": int(setup["size"]),
        "setup_sha": str(setup["sha256"]).lower(),
        "portable_name": str(portable["filename"]),
        "portable_size": int(portable["size"]),
        "portable_sha": str(portable["sha256"]).lower(),
        "mac_downloads": mac_downloads,
        "mac_hash_entries": mac_hash_entries,
        "mac_curl_install_cmd": mac_curl_cmd,
        "windows_msi": windows_msi,
        "linux_downloads": linux_downloads,
        "linux_hash_entries": linux_hash_entries,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--manifest", required=False, type=pathlib.Path, default=None)
    parser.add_argument("--downloads-json", required=False, type=pathlib.Path, default=None)
    parser.add_argument("--version-dir", required=False, type=pathlib.Path, default=None)
    parser.add_argument("--out", required=True, type=pathlib.Path)
    parser.add_argument("--logo-path", type=pathlib.Path, default=None)
    parser.add_argument(
        "--base-url",
        default="https://static.luchikey.com/luchikey-switch/",
        help="Public base URL for canonical/OpenGraph tags",
    )
    parser.add_argument("--notes", default="")
    parser.add_argument("--notes-file", type=pathlib.Path)
    parser.add_argument("--manifest-out", type=pathlib.Path, default=None)
    parser.add_argument("--emit-gz", action="store_true")
    parser.add_argument("--emit-br", action="store_true")
    args = parser.parse_args(argv)

    if args.downloads_json is not None:
        downloads = json.loads(args.downloads_json.read_text(encoding="utf-8"))
        version = str(downloads.get("version") or "").strip()
        if not version:
            raise SystemExit(f"Missing version in {args.downloads_json}")
        pub_date = str(downloads.get("pub_date") or "")
        raw_notes = args.notes
        if args.notes_file is not None:
            raw_notes = args.notes_file.read_text(encoding="utf-8")
        elif not raw_notes:
            raw_notes = str(downloads.get("notes") or "")
        meta = _resolve_from_downloads_json(downloads, version, args.base_url)
    else:
        if args.manifest is None or args.version_dir is None:
            raise SystemExit("Either --downloads-json or both --manifest and --version-dir are required.")
        manifest = json.loads(args.manifest.read_text(encoding="utf-8"))
        version = str(manifest.get("version") or "").strip()
        if not version:
            raise SystemExit(f"Missing version in {args.manifest}")
        pub_date = str(manifest.get("pub_date") or "")

        setup_name = f"LuchiKey-Switch_{version}_x64-setup.exe"
        portable_name = f"LuchiKey-Switch_{version}_x64-portable.zip"
        setup_path = args.version_dir / setup_name
        portable_path = args.version_dir / portable_name
        if not setup_path.is_file():
            raise SystemExit(f"Missing installer: {setup_path}")
        if not portable_path.is_file():
            raise SystemExit(f"Missing portable archive: {portable_path}")

        sums = parse_sha256sums(args.version_dir / "SHA256SUMS.txt")
        setup_sha = sums.get(setup_name)
        portable_sha = sums.get(portable_name)
        if not setup_sha or not portable_sha:
            raise SystemExit(
                f"Missing SHA-256 entries in {args.version_dir / 'SHA256SUMS.txt'}"
            )
        raw_notes = args.notes
        if args.notes_file is not None:
            raw_notes = args.notes_file.read_text(encoding="utf-8")
        elif not raw_notes:
            raw_notes = str(manifest.get("notes") or "")
        platforms = manifest.get("platforms") or {}
        meta = {
            "setup_name": setup_name,
            "setup_size": setup_path.stat().st_size,
            "setup_sha": setup_sha,
            "portable_name": portable_name,
            "portable_size": portable_path.stat().st_size,
            "portable_sha": portable_sha,
            "mac_downloads": resolve_mac_downloads(version, args.version_dir, platforms),
            "mac_hash_entries": resolve_mac_hash_entries(version, args.version_dir, sums),
            "mac_curl_install_cmd": resolve_mac_curl_install_cmd(
                version, args.version_dir, platforms, args.base_url
            ),
            "windows_msi": resolve_windows_msi(version, args.version_dir, sums),
            "linux_downloads": resolve_linux_downloads(version, args.version_dir),
            "linux_hash_entries": resolve_linux_hash_entries(version, args.version_dir, sums),
        }

    logo_src = "./logo.png"
    if args.logo_path is not None:
        if not args.logo_path.is_file():
            raise SystemExit(f"Logo file not found: {args.logo_path}")
        logo_sha8 = hashlib.sha256(args.logo_path.read_bytes()).hexdigest()[:8]
        logo_src = f"./v{version}/logo.png?v={logo_sha8}"

    rendered = build_html(
        version=version,
        pub_date=pub_date,
        setup_name=meta["setup_name"],
        setup_size=meta["setup_size"],
        setup_sha=meta["setup_sha"],
        portable_name=meta["portable_name"],
        portable_size=meta["portable_size"],
        portable_sha=meta["portable_sha"],
        notes=normalize_notes(raw_notes, version),
        mac_downloads=meta["mac_downloads"],
        mac_hash_entries=meta["mac_hash_entries"],
        mac_curl_install_cmd=meta["mac_curl_install_cmd"],
        windows_msi=meta["windows_msi"],
        linux_downloads=meta["linux_downloads"],
        linux_hash_entries=meta["linux_hash_entries"],
        logo_src=logo_src,
        base_url=args.base_url,
    )
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(rendered, encoding="utf-8", newline="\n")
    if args.emit_gz or args.emit_br:
        write_compressed_sidecars(args.out, emit_gz=args.emit_gz, emit_br=args.emit_br)
    if args.manifest_out is not None:
        args.manifest_out.parent.mkdir(parents=True, exist_ok=True)
        args.manifest_out.write_text(
            build_manifest_webmanifest(logo_src), encoding="utf-8", newline="\n"
        )
        if args.emit_gz or args.emit_br:
            write_compressed_sidecars(
                args.manifest_out, emit_gz=args.emit_gz, emit_br=args.emit_br
            )
    print(f"RENDERED_DOWNLOAD_PAGE={args.out} version={version}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
