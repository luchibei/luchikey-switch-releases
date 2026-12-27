#!/usr/bin/env python3
"""Assemble LuchiKey Switch release artifacts into static updater layout."""

from __future__ import annotations

import argparse
import base64
import datetime
import hashlib
import json
import pathlib
import shutil
import sys


ALLOWED_RELEASE_SUFFIXES = (
    ".exe",
    ".exe.sig",
    ".msi",
    ".msi.sig",
    ".zip",
    ".dmg",
    ".app.tar.gz",
    ".app.tar.gz.sig",
    ".deb",
    ".deb.sig",
    ".rpm",
    ".rpm.sig",
    ".appimage",
    ".appimage.sig",
    ".tar.gz",
)


def is_release_artifact(path: pathlib.Path) -> bool:
    name = path.name.lower()
    return not path.is_symlink() and path.is_file() and any(
        name.endswith(suffix) for suffix in ALLOWED_RELEASE_SUFFIXES
    )


def read_signature(ver_dir: pathlib.Path, filename: str) -> str:
    sig_file = ver_dir / f"{filename}.sig"
    if not sig_file.is_file():
        raise SystemExit(f"Missing signature file: {sig_file}")
    sig = sig_file.read_text(encoding="utf-8").strip()
    if not sig:
        raise SystemExit(f"Empty signature file: {sig_file}")
    if not sig.startswith("untrusted comment:"):
        try:
            decoded = base64.b64decode(sig, validate=True).decode("utf-8")
        except Exception as exc:
            raise SystemExit(f"Invalid signature encoding in {sig_file}: {exc}") from exc
        if not decoded.startswith("untrusted comment:"):
            raise SystemExit(f"Signature missing untrusted comment header: {sig_file}")
    return sig


CHUNK_SIZE = 1024 * 1024


def sha256_file(path: pathlib.Path, cache: dict[str, str] | None = None) -> str:
    key = str(path)
    if cache is not None and key in cache:
        return cache[key]
    digest = hashlib.sha256()
    with path.open("rb") as fh:
        while True:
            chunk = fh.read(CHUNK_SIZE)
            if not chunk:
                break
            digest.update(chunk)
    hex_digest = digest.hexdigest()
    if cache is not None:
        cache[key] = hex_digest
    return hex_digest


def copy_unique_file(src: pathlib.Path, dst_dir: pathlib.Path, seen: dict[str, pathlib.Path]) -> None:
    dst = dst_dir / src.name
    if src.name in seen:
        raise SystemExit(
            f"Duplicate filename '{src.name}' across release inputs: '{seen[src.name]}' vs '{src}'"
        )
    seen[src.name] = src
    shutil.copy2(src, dst)


def classify_artifact(
    *,
    version: str,
    path: pathlib.Path,
    ver_dir: pathlib.Path,
    platforms: dict[str, dict[str, str]],
    sha256_cache: dict[str, str] | None = None,
) -> dict[str, object] | None:
    name = path.name
    lower = name.lower()
    if lower.endswith(".sig"):
        return None
    sha256 = sha256_file(path, sha256_cache)
    size = path.stat().st_size
    sig_name = f"{name}.sig"
    has_sig = (ver_dir / sig_name).is_file()

    if lower.endswith("-setup.exe"):
        return {
            "id": "windows-x64-nsis",
            "os": "windows",
            "arch": "x64",
            "format": "nsis",
            "label": "Windows 安装版 (NSIS)",
            "filename": name,
            "size": size,
            "sha256": sha256,
            "recommended": True,
            "updaterPlatform": "windows-x86_64-nsis" if "windows-x86_64-nsis" in platforms else None,
            "signatureFilename": sig_name if has_sig else None,
        }
    if lower.endswith("-portable.zip"):
        return {
            "id": "windows-x64-portable",
            "os": "windows",
            "arch": "x64",
            "format": "portable-zip",
            "label": "Windows 绿色便携版 (.zip)",
            "filename": name,
            "size": size,
            "sha256": sha256,
            "recommended": False,
            "updaterPlatform": None,
            "signatureFilename": None,
        }
    if lower.endswith(".msi"):
        return {
            "id": "windows-x64-msi",
            "os": "windows",
            "arch": "x64",
            "format": "msi",
            "label": "Windows MSI 安装包",
            "filename": name,
            "size": size,
            "sha256": sha256,
            "recommended": False,
            "updaterPlatform": "windows-x86_64-msi" if "windows-x86_64-msi" in platforms else None,
            "signatureFilename": sig_name if has_sig else None,
        }
    if lower.endswith(".dmg"):
        arch = "aarch64" if "aarch64" in lower or "arm64" in lower else "x64"
        arch_label = "Apple Silicon" if arch == "aarch64" else "Intel"
        return {
            "id": f"macos-{arch}-dmg",
            "os": "macos",
            "arch": arch,
            "format": "dmg",
            "label": f"macOS {arch_label} (.dmg)",
            "filename": name,
            "size": size,
            "sha256": sha256,
            "recommended": arch == "aarch64",
            "updaterPlatform": None,
            "signatureFilename": None,
        }
    if lower.endswith(".app.tar.gz"):
        arch = "aarch64" if "aarch64" in lower or "arm64" in lower else "x64"
        plat_key = f"darwin-{'aarch64' if arch == 'aarch64' else 'x86_64'}"
        arch_label = "Apple Silicon" if arch == "aarch64" else "Intel"
        return {
            "id": f"macos-{arch}-app",
            "os": "macos",
            "arch": arch,
            "format": "app-tar-gz",
            "label": f"macOS {arch_label} (.app.tar.gz)",
            "filename": name,
            "size": size,
            "sha256": sha256,
            "recommended": False,
            "updaterPlatform": plat_key if plat_key in platforms else None,
            "signatureFilename": sig_name if has_sig else None,
        }
    if lower.endswith(".deb"):
        return {
            "id": "linux-x64-deb",
            "os": "linux",
            "arch": "x64",
            "format": "deb",
            "label": "Linux Debian / Ubuntu (.deb)",
            "filename": name,
            "size": size,
            "sha256": sha256,
            "recommended": True,
            "updaterPlatform": "linux-x86_64-deb" if "linux-x86_64-deb" in platforms else None,
            "signatureFilename": sig_name if has_sig else None,
        }
    if lower.endswith(".appimage"):
        return {
            "id": "linux-x64-appimage",
            "os": "linux",
            "arch": "x64",
            "format": "appimage",
            "label": "Linux 通用包 (.AppImage)",
            "filename": name,
            "size": size,
            "sha256": sha256,
            "recommended": False,
            "updaterPlatform": "linux-x86_64-appimage" if "linux-x86_64-appimage" in platforms else None,
            "signatureFilename": sig_name if has_sig else None,
        }
    if lower.endswith(".rpm"):
        return {
            "id": "linux-x64-rpm",
            "os": "linux",
            "arch": "x64",
            "format": "rpm",
            "label": "Linux Fedora / RHEL (.rpm)",
            "filename": name,
            "size": size,
            "sha256": sha256,
            "recommended": False,
            "updaterPlatform": "linux-x86_64-rpm" if "linux-x86_64-rpm" in platforms else None,
            "signatureFilename": sig_name if has_sig else None,
        }
    if lower.endswith(".tar.gz"):
        return {
            "id": "linux-x64-tar",
            "os": "linux",
            "arch": "x64",
            "format": "tar-gz",
            "label": "Linux 通用便携包 (.tar.gz)",
            "filename": name,
            "size": size,
            "sha256": sha256,
            "recommended": False,
            "updaterPlatform": None,
            "signatureFilename": None,
        }
    return None


def build_bundle(
    *,
    version: str,
    win_dir: pathlib.Path | None,
    mac_dir: pathlib.Path | None,
    linux_dir: pathlib.Path | None = None,
    out_root: pathlib.Path,
    default_windows: str = "nsis",
    notes: str | None = None,
    pub_date: str | None = None,
    required_platforms: list[str] | None = None,
    base_origin: str = "https://static.luchikey.com/luchikey-switch",
) -> None:
    base_url = f"{base_origin.rstrip('/')}/v{version}"
    ver_dir = out_root / f"v{version}"
    ver_dir.mkdir(parents=True, exist_ok=True)

    seen_files: dict[str, pathlib.Path] = {}
    if win_dir is not None and win_dir.is_dir():
        for item in sorted(win_dir.iterdir()):
            if is_release_artifact(item):
                copy_unique_file(item, ver_dir, seen_files)

    if mac_dir is not None and mac_dir.is_dir():
        for item in sorted(mac_dir.rglob("*")):
            if is_release_artifact(item):
                copy_unique_file(item, ver_dir, seen_files)

    if linux_dir is not None and linux_dir.is_dir():
        for item in sorted(linux_dir.rglob("*")):
            if is_release_artifact(item):
                copy_unique_file(item, ver_dir, seen_files)

    platforms: dict[str, dict[str, str]] = {}

    msi_name = f"LuchiKey-Switch_{version}_x64_en-US.msi"
    nsis_name = f"LuchiKey-Switch_{version}_x64-setup.exe"
    if (ver_dir / nsis_name).is_file():
        platforms["windows-x86_64-nsis"] = {
            "signature": read_signature(ver_dir, nsis_name),
            "url": f"{base_url}/{nsis_name}",
        }
    if (ver_dir / msi_name).is_file():
        platforms["windows-x86_64-msi"] = {
            "signature": read_signature(ver_dir, msi_name),
            "url": f"{base_url}/{msi_name}",
        }

    default_key = f"windows-x86_64-{default_windows}"
    if default_key not in platforms:
        raise SystemExit(
            f"Default Windows platform '{default_key}' artifact is missing under {ver_dir}"
        )
    platforms["windows-x86_64"] = dict(platforms[default_key])

    for arch, platform_key in [("aarch64", "darwin-aarch64"), ("x86_64", "darwin-x86_64")]:
        tar_name = f"LuchiKey-Switch_{version}_{arch}.app.tar.gz"
        if (ver_dir / tar_name).is_file():
            platforms[platform_key] = {
                "signature": read_signature(ver_dir, tar_name),
                "url": f"{base_url}/{tar_name}",
            }

    appimage_name = f"LuchiKey-Switch_{version}_amd64.AppImage"
    if (ver_dir / appimage_name).is_file():
        appimage_entry = {
            "signature": read_signature(ver_dir, appimage_name),
            "url": f"{base_url}/{appimage_name}",
        }
        platforms["linux-x86_64-appimage"] = appimage_entry
        platforms["linux-x86_64"] = dict(appimage_entry)

    rpm_name = f"LuchiKey-Switch_{version}_x86_64.rpm"
    if (ver_dir / rpm_name).is_file():
        platforms["linux-x86_64-rpm"] = {
            "signature": read_signature(ver_dir, rpm_name),
            "url": f"{base_url}/{rpm_name}",
        }

    deb_name = f"LuchiKey-Switch_{version}_amd64.deb"
    if (ver_dir / deb_name).is_file():
        platforms["linux-x86_64-deb"] = {
            "signature": read_signature(ver_dir, deb_name),
            "url": f"{base_url}/{deb_name}",
        }

    for required in required_platforms or ["windows-x86_64"]:
        if required not in platforms:
            raise SystemExit(f"Required platform entry missing in latest.json: {required}")

    resolved_pub_date = (pub_date or "").strip() or datetime.datetime.now(
        datetime.timezone.utc
    ).strftime("%Y-%m-%dT%H:%M:%SZ")
    resolved_notes = (notes or "").strip() or f"LuchiKey Switch v{version}"

    manifest = {
        "version": version,
        "notes": resolved_notes,
        "pub_date": resolved_pub_date,
        "platforms": platforms,
    }
    latest_path = out_root / "latest.json"
    latest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    sha256_cache: dict[str, str] = {}
    artifacts: list[dict[str, object]] = []
    for item in sorted(ver_dir.iterdir()):
        if item.is_file() and item.name not in ("SHA256SUMS.txt", "downloads.json"):
            entry = classify_artifact(
                version=version,
                path=item,
                ver_dir=ver_dir,
                platforms=platforms,
                sha256_cache=sha256_cache,
            )
            if entry is not None:
                artifacts.append(entry)

    downloads_manifest = {
        "version": version,
        "pub_date": resolved_pub_date,
        "notes": resolved_notes,
        "artifacts": artifacts,
    }
    (ver_dir / "downloads.json").write_text(
        json.dumps(downloads_manifest, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )

    sums = []
    for item in sorted(ver_dir.iterdir()):
        if item.is_file() and item.name != "SHA256SUMS.txt":
            digest = sha256_file(item, sha256_cache)
            sums.append(f"{digest}  {item.name}")
    (ver_dir / "SHA256SUMS.txt").write_text("\n".join(sums) + "\n", encoding="utf-8", newline="\n")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--version", required=True)
    parser.add_argument("--win-dir", type=pathlib.Path, default=None)
    parser.add_argument("--mac-dir", type=pathlib.Path, default=None)
    parser.add_argument("--linux-dir", type=pathlib.Path, default=None)
    parser.add_argument("--out-dir", required=True, type=pathlib.Path)
    parser.add_argument(
        "--default-windows",
        choices=["nsis", "msi"],
        default="nsis",
        help="Default installer variant bound to windows-x86_64 (default: nsis)",
    )
    parser.add_argument("--notes", default="", help="Release notes string")
    parser.add_argument("--notes-file", type=pathlib.Path, default=None)
    parser.add_argument("--pub-date", default="", help="ISO-8601 UTC pub_date override")
    parser.add_argument(
        "--require-platforms",
        default="",
        help="Comma-separated list of platform keys required in latest.json",
    )
    parser.add_argument(
        "--base-origin",
        default="https://static.luchikey.com/luchikey-switch",
        help="Base static URL prefix for platform download URLs (default: https://static.luchikey.com/luchikey-switch)",
    )
    args = parser.parse_args(argv)

    notes_text = args.notes
    if args.notes_file is not None:
        notes_text = args.notes_file.read_text(encoding="utf-8")

    required = [
        item.strip()
        for item in args.require_platforms.split(",")
        if item.strip()
    ] or None

    build_bundle(
        version=args.version,
        win_dir=args.win_dir,
        mac_dir=args.mac_dir,
        linux_dir=args.linux_dir,
        out_root=args.out_dir,
        default_windows=args.default_windows,
        notes=notes_text,
        pub_date=args.pub_date,
        required_platforms=required,
        base_origin=args.base_origin,
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
