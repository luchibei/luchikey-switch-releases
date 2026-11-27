#!/usr/bin/env python3
"""Verify a Tauri/minisign Ed25519 signature against an artifact file.

Supports verifying either an explicit `.sig` file or a platform entry in
`latest.json`, and accepts either base64-encoded Tauri public keys or raw
two-line minisign `.pub` files.
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import json
import pathlib
import sys
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey


def _decode_text_or_base64(raw_text: str) -> str:
    stripped = raw_text.strip()
    if stripped.startswith("untrusted comment:"):
        return stripped
    return base64.b64decode(stripped).decode("utf-8")


def verify_minisign(
    pubkey_raw: str, sig_raw_input: str, file_bytes: bytes
) -> tuple[str, str]:
    pub_text = _decode_text_or_base64(pubkey_raw)
    pub_lines = [line.strip() for line in pub_text.splitlines() if line.strip()]
    if len(pub_lines) < 2:
        raise ValueError("Invalid minisign pubkey format")
    pub_raw = base64.b64decode(pub_lines[1])
    if len(pub_raw) != 42:
        raise ValueError(f"Unexpected pubkey raw length: {len(pub_raw)}")
    pub_alg = pub_raw[:2]
    pub_key_id = pub_raw[2:10]
    pub_key_bytes = pub_raw[10:42]
    if pub_alg != b"Ed":
        raise ValueError(f"Unsupported minisign pubkey algorithm: {pub_alg!r}")

    sig_text = _decode_text_or_base64(sig_raw_input)
    sig_lines = [line.rstrip("\r") for line in sig_text.splitlines() if line.strip()]
    if len(sig_lines) < 4 or not sig_lines[2].startswith("trusted comment: "):
        raise ValueError("Invalid minisign signature format")

    sig_raw = base64.b64decode(sig_lines[1])
    if len(sig_raw) != 74:
        raise ValueError(f"Unexpected signature raw length: {len(sig_raw)}")
    sig_alg = sig_raw[:2]
    sig_key_id = sig_raw[2:10]
    sig_bytes = sig_raw[10:74]
    if sig_key_id != pub_key_id:
        raise ValueError(
            f"Key ID mismatch: pub={pub_key_id.hex()} sig={sig_key_id.hex()}"
        )

    trusted_comment = sig_lines[2][len("trusted comment: ") :]
    global_sig = base64.b64decode(sig_lines[3])
    if len(global_sig) != 64:
        raise ValueError(f"Unexpected global signature length: {len(global_sig)}")

    if sig_alg == b"ED":
        payload = hashlib.blake2b(file_bytes, digest_size=64).digest()
    elif sig_alg == b"Ed":
        payload = file_bytes
    else:
        raise ValueError(f"Unsupported minisign signature algorithm: {sig_alg!r}")

    public_key = Ed25519PublicKey.from_public_bytes(pub_key_bytes)
    public_key.verify(sig_bytes, payload)
    public_key.verify(global_sig, sig_bytes + trusted_comment.encode("utf-8"))
    return pub_key_id.hex().upper(), trusted_comment


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    pubkey_group = parser.add_mutually_exclusive_group(required=True)
    pubkey_group.add_argument(
        "--pubkey", type=pathlib.Path, help="Path to minisign .pub file"
    )
    pubkey_group.add_argument(
        "--pubkey-b64", help="Base64-encoded Tauri updater public key string"
    )
    parser.add_argument(
        "--file", required=True, type=pathlib.Path, help="Artifact binary to verify"
    )
    sig_group = parser.add_mutually_exclusive_group(required=True)
    sig_group.add_argument(
        "--sig-file", type=pathlib.Path, help="Path to detached .sig file"
    )
    sig_group.add_argument(
        "--manifest", type=pathlib.Path, help="Path to latest.json manifest"
    )
    parser.add_argument(
        "--platform",
        default="windows-x86_64",
        help="Platform key inside latest.json (default: windows-x86_64)",
    )
    args = parser.parse_args(argv)

    if not args.file.is_file():
        raise SystemExit(f"Target file not found: {args.file}")

    pubkey_raw = (
        args.pubkey.read_text(encoding="utf-8")
        if args.pubkey is not None
        else args.pubkey_b64
    )

    if args.sig_file is not None:
        if not args.sig_file.is_file():
            raise SystemExit(f"Signature file not found: {args.sig_file}")
        sig_raw = args.sig_file.read_text(encoding="utf-8")
    else:
        if not args.manifest.is_file():
            raise SystemExit(f"Manifest file not found: {args.manifest}")
        manifest = json.loads(args.manifest.read_text(encoding="utf-8"))
        platforms = manifest.get("platforms") or {}
        entry = platforms.get(args.platform)
        if not isinstance(entry, dict) or not entry.get("signature"):
            raise SystemExit(
                f"Platform '{args.platform}' signature not found in {args.manifest}"
            )
        sig_raw = str(entry["signature"])

    key_id, trusted = verify_minisign(
        pubkey_raw, sig_raw, args.file.read_bytes()
    )
    print(f"ED25519_VERIFY=PASS key_id={key_id} trusted_comment={trusted}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
