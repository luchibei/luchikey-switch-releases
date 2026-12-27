#!/usr/bin/env python3
"""Verify a Tauri/minisign Ed25519 signature against an artifact file.

Supports verifying either an explicit `.sig` file or a platform entry in
`latest.json`, accepts either base64-encoded Tauri public keys or raw
two-line minisign `.pub` files, streams SHA/BLAKE2b hashing for prehashed
signatures, and verifies version binding in the trusted comment.
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import json
import pathlib
import re
import sys

_BUNDLE_SUFFIX_RE = re.compile(
    r"^v?(?P<ver>\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)(?:_|\.(?:app\.tar\.gz|tar\.gz|appimage|deb|rpm|exe|msi|dmg|zip|sig)|$)",
    re.IGNORECASE,
)


def _decode_text_or_base64(raw_text: str) -> str:
    stripped = raw_text.strip()
    if stripped.startswith("untrusted comment:"):
        return stripped
    return base64.b64decode(stripped, validate=True).decode("utf-8")


def _extract_version_from_filename(file_name: str) -> str | None:
    for idx, ch in enumerate(file_name):
        if ch != "_":
            continue
        m = _BUNDLE_SUFFIX_RE.match(file_name[idx + 1 :])
        if m:
            ver = m.group("ver")
            # Strip trailing file suffix if prerelease accidentally swallowed extension dots
            ver = re.sub(
                r"\.(?:app\.tar\.gz|tar\.gz|appimage|deb|rpm|exe|msi|dmg|zip|sig)$",
                "",
                ver,
                flags=re.IGNORECASE,
            )
            if ver:
                return ver
    return None


def _split_trusted_comment_fields(comment: str) -> list[str]:
    fields: list[str] = []
    for tab_part in comment.split("\t"):
        part = tab_part.strip()
        if not part:
            continue
        pos = 0
        while pos < len(part):
            remaining = part[pos:]
            offsets = [
                remaining.find(kw) + 1
                for kw in (" timestamp:", " version:", " file:")
                if remaining.find(kw) != -1
            ]
            next_key = min(offsets) if offsets else None
            if next_key is not None and next_key > 0:
                fields.append(remaining[:next_key].strip())
                pos += next_key
            else:
                fields.append(remaining.strip())
                break
    return fields


def verify_trusted_comment_version(
    trusted_comment: str, expected_version: str
) -> str:
    expected = expected_version.strip().lstrip("vV")
    if not expected:
        raise ValueError("Expected version cannot be empty")

    signed_version: str | None = None
    file_version: str | None = None
    for field in _split_trusted_comment_fields(trusted_comment):
        if field.startswith("version:"):
            ver = field[len("version:") :].strip().lstrip("vV")
            if not ver:
                raise ValueError("Empty version: token in trusted comment")
            if signed_version is not None and signed_version != ver:
                raise ValueError(
                    f"Conflicting version tokens in trusted comment: {signed_version} vs {ver}"
                )
            signed_version = ver
        elif field.startswith("file:"):
            fv = _extract_version_from_filename(field[len("file:") :].strip())
            if fv is not None:
                if file_version is not None and file_version != fv:
                    raise ValueError(
                        f"Conflicting file versions in trusted comment: {file_version} vs {fv}"
                    )
                file_version = fv

    if signed_version is not None and file_version is not None and signed_version != file_version:
        raise ValueError(
            f"Trusted comment version/file mismatch: version={signed_version}, file={file_version}"
        )

    bound = signed_version or file_version
    if bound is None:
        raise ValueError(
            "Signature trusted comment missing version binding (version: or versioned file:)"
        )
    if bound != expected:
        raise ValueError(
            f"Signature version mismatch: expected={expected_version}, signed={bound}"
        )
    return bound


def verify_minisign(
    pubkey_raw: str,
    sig_raw_input: str,
    target: pathlib.Path | bytes,
    expected_version: str | None = None,
) -> tuple[str, str]:
    pub_text = _decode_text_or_base64(pubkey_raw)
    pub_lines = [line.strip() for line in pub_text.splitlines() if line.strip()]
    if len(pub_lines) < 2 or not pub_lines[0].startswith("untrusted comment:"):
        raise ValueError("Invalid minisign pubkey format")
    pub_raw = base64.b64decode(pub_lines[1], validate=True)
    if len(pub_raw) != 42:
        raise ValueError(f"Unexpected pubkey raw length: {len(pub_raw)}")
    pub_alg = pub_raw[:2]
    pub_key_id = pub_raw[2:10]
    pub_key_bytes = pub_raw[10:42]
    if pub_alg != b"Ed":
        raise ValueError(f"Unsupported minisign pubkey algorithm: {pub_alg!r}")

    sig_text = _decode_text_or_base64(sig_raw_input)
    sig_lines = [line.rstrip("\r") for line in sig_text.splitlines() if line.strip()]
    if (
        len(sig_lines) < 4
        or not sig_lines[0].startswith("untrusted comment:")
        or not sig_lines[2].startswith("trusted comment: ")
    ):
        raise ValueError("Invalid minisign signature format")

    sig_raw = base64.b64decode(sig_lines[1], validate=True)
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
    global_sig = base64.b64decode(sig_lines[3], validate=True)
    if len(global_sig) != 64:
        raise ValueError(f"Unexpected global signature length: {len(global_sig)}")

    if expected_version is not None:
        verify_trusted_comment_version(trusted_comment, expected_version)

    if sig_alg == b"ED":
        hasher = hashlib.blake2b(digest_size=64)
        if isinstance(target, pathlib.Path):
            with target.open("rb") as fh:
                while chunk := fh.read(1024 * 1024):
                    hasher.update(chunk)
        else:
            hasher.update(target)
        payload = hasher.digest()
    elif sig_alg == b"Ed":
        payload = target.read_bytes() if isinstance(target, pathlib.Path) else target
    else:
        raise ValueError(f"Unsupported minisign signature algorithm: {sig_alg!r}")

    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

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
    parser.add_argument(
        "--expected-version",
        default=None,
        help="Verify trusted comment binds this release version (required automatically when --manifest is used)",
    )
    args = parser.parse_args(argv)

    if not args.file.is_file():
        raise SystemExit(f"Target file not found: {args.file}")

    pubkey_raw = (
        args.pubkey.read_text(encoding="utf-8")
        if args.pubkey is not None
        else args.pubkey_b64
    )

    expected_version = args.expected_version
    if args.sig_file is not None:
        if not args.sig_file.is_file():
            raise SystemExit(f"Signature file not found: {args.sig_file}")
        sig_raw = args.sig_file.read_text(encoding="utf-8")
    else:
        if not args.manifest.is_file():
            raise SystemExit(f"Manifest file not found: {args.manifest}")
        manifest = json.loads(args.manifest.read_text(encoding="utf-8"))
        manifest_ver = str(manifest.get("version") or "").strip()
        if not manifest_ver:
            raise SystemExit(f"Manifest missing version field: {args.manifest}")
        if expected_version is not None:
            if expected_version.strip().lstrip("vV") != manifest_ver.lstrip("vV"):
                raise SystemExit(
                    f"Manifest version '{manifest_ver}' != --expected-version '{expected_version}'"
                )
        else:
            expected_version = manifest_ver

        platforms = manifest.get("platforms") or {}
        entry = platforms.get(args.platform)
        if not isinstance(entry, dict) or not entry.get("signature"):
            raise SystemExit(
                f"Platform '{args.platform}' signature not found in {args.manifest}"
            )
        sig_raw = str(entry["signature"])

    key_id, trusted = verify_minisign(
        pubkey_raw, sig_raw, args.file, expected_version=expected_version
    )
    print(f"ED25519_VERIFY=PASS key_id={key_id} trusted_comment={trusted}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
