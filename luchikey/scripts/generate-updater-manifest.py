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


def copy_unique_file(src: pathlib.Path, dst_dir: pathlib.Path, seen: dict[str, pathlib.Path]) -> None:
    dst = dst_dir / src.name
    if src.name in seen:
        raise SystemExit(
            f"Duplicate filename '{src.name}' across release inputs: '{seen[src.name]}' vs '{src}'"
        )
    seen[src.name] = src
    shutil.copy2(src, dst)


def build_bundle(
    *,
    version: str,
    win_dir: pathlib.Path | None,
    mac_dir: pathlib.Path | None,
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

    sums = []
    for item in sorted(ver_dir.iterdir()):
        if item.is_file() and item.name != "SHA256SUMS.txt":
            digest = hashlib.sha256(item.read_bytes()).hexdigest()
            sums.append(f"{digest}  {item.name}")
    (ver_dir / "SHA256SUMS.txt").write_text("\n".join(sums) + "\n", encoding="utf-8")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--version", required=True)
    parser.add_argument("--win-dir", type=pathlib.Path, default=None)
    parser.add_argument("--mac-dir", type=pathlib.Path, default=None)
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
        out_root=args.out_dir,
        default_windows=args.default_windows,
        notes=notes_text,
        pub_date=args.pub_date,
        required_platforms=required,
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
