#!/usr/bin/env python3
"""Assemble LuchiKey Switch release artifacts into static updater layout."""

from __future__ import annotations

import argparse
import datetime
import hashlib
import json
import pathlib
import shutil
import sys


def read_signature(ver_dir: pathlib.Path, filename: str) -> str:
    sig_file = ver_dir / f"{filename}.sig"
    if not sig_file.is_file():
        raise SystemExit(f"Missing signature file: {sig_file}")
    sig = sig_file.read_text(encoding="utf-8").strip()
    if not sig:
        raise SystemExit(f"Empty signature file: {sig_file}")
    return sig


def build_bundle(
    version: str,
    win_dir: pathlib.Path,
    mac_dir: pathlib.Path,
    out_root: pathlib.Path,
    base_origin: str = "https://static.luchikey.com/luchikey-switch",
) -> None:
    base_url = f"{base_origin.rstrip('/')}/v{version}"
    ver_dir = out_root / f"v{version}"
    ver_dir.mkdir(parents=True, exist_ok=True)

    if win_dir.is_dir():
        for item in sorted(win_dir.iterdir()):
            if item.is_file():
                shutil.copy2(item, ver_dir / item.name)

    if mac_dir.is_dir():
        for item in sorted(mac_dir.rglob("*")):
            if item.is_file():
                shutil.copy2(item, ver_dir / item.name)

    msi_name = f"LuchiKey-Switch_{version}_x64_en-US.msi"
    nsis_name = f"LuchiKey-Switch_{version}_x64-setup.exe"
    if not (ver_dir / msi_name).is_file():
        raise SystemExit(f"Missing {msi_name}")
    if not (ver_dir / nsis_name).is_file():
        raise SystemExit(f"Missing {nsis_name}")

    msi_sig = read_signature(ver_dir, msi_name)
    nsis_sig = read_signature(ver_dir, nsis_name)

    platforms = {
        "windows-x86_64": {"signature": msi_sig, "url": f"{base_url}/{msi_name}"},
        "windows-x86_64-msi": {"signature": msi_sig, "url": f"{base_url}/{msi_name}"},
        "windows-x86_64-nsis": {
            "signature": nsis_sig,
            "url": f"{base_url}/{nsis_name}",
        },
    }

    for arch, platform_key in [("aarch64", "darwin-aarch64"), ("x86_64", "darwin-x86_64")]:
        tar_name = f"LuchiKey-Switch_{version}_{arch}.app.tar.gz"
        if (ver_dir / tar_name).is_file():
            platforms[platform_key] = {
                "signature": read_signature(ver_dir, tar_name),
                "url": f"{base_url}/{tar_name}",
            }

    for required in [
        "windows-x86_64",
        "windows-x86_64-msi",
        "windows-x86_64-nsis",
        "darwin-aarch64",
    ]:
        if required not in platforms:
            raise SystemExit(f"Required platform entry missing in latest.json: {required}")

    manifest = {
        "version": version,
        "notes": f"LuchiKey Switch v{version}",
        "pub_date": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "platforms": platforms,
    }
    latest_path = out_root / "latest.json"
    latest_path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")

    sums = []
    for item in sorted(ver_dir.iterdir()):
        if item.is_file() and item.name != "SHA256SUMS.txt":
            digest = hashlib.sha256(item.read_bytes()).hexdigest()
            sums.append(f"{digest}  {item.name}")
    (ver_dir / "SHA256SUMS.txt").write_text("\n".join(sums) + "\n", encoding="utf-8")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--version", required=True)
    parser.add_argument("--win-dir", required=True, type=pathlib.Path)
    parser.add_argument("--mac-dir", required=True, type=pathlib.Path)
    parser.add_argument("--out-dir", required=True, type=pathlib.Path)
    args = parser.parse_args(argv)

    build_bundle(
        version=args.version,
        win_dir=args.win_dir,
        mac_dir=args.mac_dir,
        out_root=args.out_dir,
    )
    print((args.out_dir / "latest.json").read_text(encoding="utf-8"))
    print((args.out_dir / f"v{args.version}" / "SHA256SUMS.txt").read_text(encoding="utf-8"))
    return 0


if __name__ == "__main__":
    sys.exit(main())
