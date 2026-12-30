#!/usr/bin/env python3
"""Unit tests for LuchiKey release/updater/download-page scripts."""

from __future__ import annotations

import base64
import importlib.util
import json
import pathlib
import tempfile
import unittest

SCRIPTS_DIR = pathlib.Path(__file__).resolve().parent.parent


def load_module(name: str, filename: str):
    spec = importlib.util.spec_from_file_location(name, SCRIPTS_DIR / filename)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


verify_mod = load_module("verify_minisign", "verify-minisign.py")
manifest_mod = load_module("generate_updater_manifest", "generate-updater-manifest.py")
render_mod = load_module("render_download_page", "render-download-page.py")


def make_fake_sig(comment: str) -> str:
    raw = "\n".join(
        [
            "untrusted comment: signature from tauri secret key",
            "RWQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
            f"trusted comment: {comment}",
            "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==",
        ]
    )
    return base64.b64encode(raw.encode("utf-8")).decode("ascii")


class VerifyMinisignVersionBindingTests(unittest.TestCase):
    def test_accepts_explicit_version_and_matching_filename(self) -> None:
        self.assertEqual(
            verify_mod.verify_trusted_comment_version(
                "timestamp:1\tfile:LuchiKey-Switch_1.0.5_x64-setup.exe\tversion:1.0.5",
                "1.0.5",
            ),
            "1.0.5",
        )
        self.assertEqual(
            verify_mod.verify_trusted_comment_version(
                "timestamp:1\tfile:LuchiKey-Switch_1.0.5_aarch64.app.tar.gz",
                "1.0.5",
            ),
            "1.0.5",
        )
        self.assertEqual(
            verify_mod.verify_trusted_comment_version(
                "timestamp:1\tfile:LuchiKey-Switch_1.0.5_x86_64.rpm\tversion:1.0.5",
                "1.0.5",
            ),
            "1.0.5",
        )
        self.assertEqual(
            verify_mod.verify_trusted_comment_version(
                "timestamp:1\tfile:LuchiKey-Switch_1.0.5-rc.1_x86_64.rpm",
                "1.0.5-rc.1",
            ),
            "1.0.5-rc.1",
        )
        self.assertEqual(
            verify_mod.verify_trusted_comment_version(
                "timestamp:1\tfile:LuchiKey-Switch_1.0.5_amd64.deb\tversion:1.0.5",
                "1.0.5",
            ),
            "1.0.5",
        )
        self.assertEqual(
            verify_mod.verify_trusted_comment_version(
                "timestamp:1\tfile:LuchiKey-Switch_1.0.5-rc.1_amd64.deb",
                "1.0.5-rc.1",
            ),
            "1.0.5-rc.1",
        )

    def test_rejects_downgrade_missing_and_conflicting_versions(self) -> None:
        with self.assertRaises(ValueError):
            verify_mod.verify_trusted_comment_version(
                "timestamp:1\tfile:LuchiKey-Switch_1.0.4_x64-setup.exe\tversion:1.0.4",
                "1.0.5",
            )
        with self.assertRaises(ValueError):
            verify_mod.verify_trusted_comment_version(
                "timestamp:1\tfile:LuchiKey Switch.app.tar.gz",
                "1.0.5",
            )
        with self.assertRaises(ValueError):
            verify_mod.verify_trusted_comment_version(
                "timestamp:1\tfile:LuchiKey-Switch_1.0.4_x64-setup.exe\tversion:1.0.5",
                "1.0.5",
            )


class GenerateManifestAndRenderTests(unittest.TestCase):
    def test_build_bundle_and_render_with_windows_and_macos(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            win_dir = root / "win"
            mac_dir = root / "mac"
            out_dir = root / "out"
            win_dir.mkdir()
            mac_dir.mkdir()

            ver = "1.0.5"
            exe = win_dir / f"LuchiKey-Switch_{ver}_x64-setup.exe"
            exe.write_bytes(b"setup-binary")
            (win_dir / f"LuchiKey-Switch_{ver}_x64-setup.exe.sig").write_text(
                make_fake_sig(f"timestamp:1\tfile:{exe.name}\tversion:{ver}"),
                encoding="utf-8",
            )
            portable = win_dir / f"LuchiKey-Switch_{ver}_x64-portable.zip"
            portable.write_bytes(b"portable-zip")

            dmg_arm = mac_dir / f"LuchiKey-Switch_{ver}_aarch64.dmg"
            dmg_arm.write_bytes(b"mac-dmg-arm")
            tar_arm = mac_dir / f"LuchiKey-Switch_{ver}_aarch64.app.tar.gz"
            tar_arm.write_bytes(b"mac-tar-arm")
            (mac_dir / f"LuchiKey-Switch_{ver}_aarch64.app.tar.gz.sig").write_text(
                make_fake_sig(f"timestamp:1\tfile:{tar_arm.name}\tversion:{ver}"),
                encoding="utf-8",
            )

            manifest_mod.build_bundle(
                version=ver,
                win_dir=win_dir,
                mac_dir=mac_dir,
                out_root=out_dir,
                default_windows="nsis",
                notes="发布说明行1\n发布说明行2",
                pub_date="2026-12-01T12:00:00Z",
                required_platforms=["windows-x86_64", "windows-x86_64-nsis", "darwin-aarch64"],
            )

            manifest = json.loads((out_dir / "latest.json").read_text(encoding="utf-8"))
            self.assertEqual(manifest["version"], ver)
            self.assertIn("windows-x86_64", manifest["platforms"])
            self.assertIn("windows-x86_64-nsis", manifest["platforms"])
            self.assertIn("darwin-aarch64", manifest["platforms"])

            ver_dir = out_dir / f"v{ver}"
            sums_bytes = (ver_dir / "SHA256SUMS.txt").read_bytes()
            self.assertNotIn(b"\r", sums_bytes)
            self.assertTrue(sums_bytes.endswith(b"\n"))
            sums_text = sums_bytes.decode("utf-8")
            self.assertIn(dmg_arm.name, sums_text)
            self.assertIn(portable.name, sums_text)

            html_out = out_dir / "index.html"
            rc = render_mod.main(
                [
                    "--manifest",
                    str(out_dir / "latest.json"),
                    "--version-dir",
                    str(ver_dir),
                    "--out",
                    str(html_out),
                ]
            )
            self.assertEqual(rc, 0)
            rendered = html_out.read_text(encoding="utf-8")
            self.assertIn("macOS Apple Silicon · .dmg", rendered)
            self.assertNotIn("macOS Apple · .dmg", rendered)
            self.assertIn(f"shasum -a 256 ./{dmg_arm.name}", rendered)
            self.assertIn("Windows 10 / 11 (x64) · macOS 12+", rendered)
            self.assertIn("latestVer === pageVersion", rendered)
            self.assertIn("已切换为 v", rendered)
            self.assertIn("com.apple.quarantine", rendered)
            self.assertIn("MinGW", rendered)

    def test_build_bundle_ignores_dsym_and_non_release_files_across_arches(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            win_dir = root / "win"
            mac_dir = root / "mac"
            out_dir = root / "out"
            win_dir.mkdir()
            (mac_dir / "arm64" / "LuchiKey-Switch.app.dSYM" / "Contents" / "Resources" / "DWARF").mkdir(parents=True)
            (mac_dir / "x86_64" / "LuchiKey-Switch.app.dSYM" / "Contents" / "Resources" / "DWARF").mkdir(parents=True)

            ver = "1.0.6"
            exe = win_dir / f"LuchiKey-Switch_{ver}_x64-setup.exe"
            exe.write_bytes(b"setup-binary")
            (win_dir / f"LuchiKey-Switch_{ver}_x64-setup.exe.sig").write_text(
                make_fake_sig(f"timestamp:1\tfile:{exe.name}\tversion:{ver}"),
                encoding="utf-8",
            )
            (win_dir / f"LuchiKey-Switch_{ver}_x64-portable.zip").write_bytes(b"portable")
            (win_dir / "luchikey_switch.pdb").write_bytes(b"pdb-debug")

            for arch_dir, arch_tag in [("arm64", "aarch64"), ("x86_64", "x86_64")]:
                d = mac_dir / arch_dir
                (d / f"LuchiKey-Switch_{ver}_{arch_tag}.dmg").write_bytes(b"dmg")
                tar_name = f"LuchiKey-Switch_{ver}_{arch_tag}.app.tar.gz"
                (d / tar_name).write_bytes(b"tar")
                (d / f"{tar_name}.sig").write_text(
                    make_fake_sig(f"timestamp:1\tfile:{tar_name}\tversion:{ver}"),
                    encoding="utf-8",
                )
                dsym_contents = d / "LuchiKey-Switch.app.dSYM" / "Contents"
                (dsym_contents / "Info.plist").write_text("plist", encoding="utf-8")
                (dsym_contents / "Resources" / "DWARF" / "luchikey-switch").write_bytes(b"dwarf")

            manifest_mod.build_bundle(
                version=ver,
                win_dir=win_dir,
                mac_dir=mac_dir,
                out_root=out_dir,
                default_windows="nsis",
                required_platforms=["windows-x86_64", "darwin-aarch64", "darwin-x86_64"],
            )

            ver_dir = out_dir / f"v{ver}"
            self.assertFalse((ver_dir / "Info.plist").exists())
            self.assertFalse((ver_dir / "luchikey_switch.pdb").exists())
            sums_text = (ver_dir / "SHA256SUMS.txt").read_text(encoding="utf-8")
            self.assertNotIn("Info.plist", sums_text)
            self.assertNotIn("luchikey_switch.pdb", sums_text)
            manifest = json.loads((out_dir / "latest.json").read_text(encoding="utf-8"))
            self.assertIn("darwin-aarch64", manifest["platforms"])
            self.assertIn("darwin-x86_64", manifest["platforms"])

    def test_render_download_page_shows_gatekeeper_hint_only_when_dmg_present(self) -> None:
        common_kwargs = {
            "version": "1.0.9",
            "pub_date": "2026-12-02T00:00:00Z",
            "setup_name": "LuchiKey-Switch_1.0.9_x64-setup.exe",
            "setup_size": 1024,
            "setup_sha": "a" * 64,
            "portable_name": "LuchiKey-Switch_1.0.9_x64-portable.zip",
            "portable_size": 2048,
            "portable_sha": "b" * 64,
            "notes": ["Fix things"],
            "logo_src": "./luchikey-logo.svg",
            "base_url": "https://static.luchikey.com/luchikey-switch/",
        }
        html_tar_only = render_mod.build_html(
            **common_kwargs,
            mac_downloads=[
                ("Apple Silicon (.app.tar.gz)", "./v1.0.9/LuchiKey-Switch_1.0.9_aarch64.app.tar.gz")
            ],
        )
        self.assertNotIn("com.apple.quarantine", html_tar_only)

        html_with_dmg = render_mod.build_html(
            **common_kwargs,
            mac_downloads=[
                ("Apple Silicon (.dmg)", "./v1.0.9/LuchiKey-Switch_1.0.9_aarch64.dmg")
            ],
        )
        self.assertIn("com.apple.quarantine", html_with_dmg)
        self.assertIn("已损坏，无法打开", html_with_dmg)
        self.assertIn("复制放行命令", html_with_dmg)

    def test_resolve_mac_curl_install_cmd_and_render_dual_arch_one_liner(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            vdir = pathlib.Path(tmp)
            (vdir / "LuchiKey-Switch_1.0.38_aarch64.app.tar.gz").write_bytes(b"arm")
            (vdir / "LuchiKey-Switch_1.0.38_x86_64.app.tar.gz").write_bytes(b"x64")
            cmd = render_mod.resolve_mac_curl_install_cmd(
                "1.0.38",
                vdir,
                {},
                "https://static.luchikey.com/luchikey-switch/",
            )
            self.assertIsNotNone(cmd)
            assert cmd is not None
            self.assertIn('[ "$a" = arm64 ] && a=aarch64', cmd)
            self.assertIn("mktemp /tmp/luchikey.XXXXXX)", cmd)
            self.assertIn(
                'https://static.luchikey.com/luchikey-switch/v1.0.38/LuchiKey-Switch_1.0.38_${a}.app.tar.gz',
                cmd,
            )
            self.assertIn(
                'https://static.luchikey.com/luchikey-switch/v1.0.38/SHA256SUMS.txt',
                cmd,
            )
            self.assertIn('{sub(/\\r$/,"")}', cmd)
            self.assertIn('[ -n "$expected" ] && actual=$(shasum -a 256 "$f" | awk \'{print tolower($1)}\') && [ "$actual" = "$expected" ]', cmd)
            self.assertIn('{ xattr -cr "$d/LuchiKey Switch.app" 2>/dev/null || true; } && open "$d/LuchiKey Switch.app"', cmd)
            self.assertNotIn("com.apple.quarantine", cmd)

            rendered = render_mod.build_html(
                version="1.0.38",
                pub_date="2026-12-16T00:18:41Z",
                setup_name="LuchiKey-Switch_1.0.38_x64-setup.exe",
                setup_size=1024,
                setup_sha="a" * 64,
                portable_name="LuchiKey-Switch_1.0.38_x64-portable.zip",
                portable_size=2048,
                portable_sha="b" * 64,
                notes=["macOS curl install"],
                mac_downloads=[
                    ("macOS Apple Silicon · .dmg", "./v1.0.38/LuchiKey-Switch_1.0.38_aarch64.dmg"),
                    ("macOS Intel · .dmg", "./v1.0.38/LuchiKey-Switch_1.0.38_x86_64.dmg"),
                ],
                mac_curl_install_cmd=cmd,
                logo_src="./logo.png",
                base_url="https://static.luchikey.com/luchikey-switch/",
            )
            self.assertIn("复制直装命令", rendered)
            self.assertIn("复制放行命令", rendered)
            self.assertIn("LuchiKey-Switch_1.0.38_${a}.app.tar.gz", rendered)
            # P0-5: quit running app safely + staging atomic mv
            self.assertIn('osascript -e \'quit app "LuchiKey Switch"\'', cmd)
            self.assertIn('pgrep -f \'LuchiKey Switch\\.app/Contents/MacOS/\'', cmd)
            self.assertIn('s=$(mktemp -d "$d/.luchikey-stage.XXXXXX")', cmd)
            self.assertIn('trap \'[ -n "$f" ] && rm -f "$f"; [ -n "$s" ] && rm -rf "$s"\' EXIT;', cmd)
            self.assertIn('[ -d "$s/LuchiKey Switch.app" ]', cmd)
            self.assertIn('mv "$s/LuchiKey Switch.app" "$d/LuchiKey Switch.app"', cmd)
            self.assertTrue(cmd.startswith('( ') and cmd.endswith(' )'))
            # P1-7: WebView2 Chinese guidance (without offline 100MB bundle)
            self.assertIn("WebView2", rendered)
            self.assertIn("winget install Microsoft.EdgeWebView2Runtime", rendered)
            # P2-10: mirror switch supports luchikeyai.com/app.luchikey.org/.cc/.cn/.com & dynamic console/docs/curl links
            self.assertIn('["luchikeyai", "com"].join(".")', rendered)
            self.assertIn('["app", "luchikey", "org"].join(".")', rendered)
            self.assertIn('["static", "luchi", "cc"].join(".")', rendered)
            self.assertNotIn('["static", "luchikey", "org"].join(".")', rendered)
            self.assertIn('id="lk-console-link"', rendered)
            self.assertIn('id="lk-docs-link"', rendered)
            self.assertIn('id="lk-footer-source"', rendered)
            self.assertIn('id="lk-mac-curl-code"', rendered)
            self.assertIn('id="lk-mac-curl-btn"', rendered)
            import re as _re
            code_match = _re.search(r'<code id="lk-mac-curl-code">(.*?)</code>', rendered, flags=_re.DOTALL)
            btn_match = _re.search(r'<button type="button" id="lk-mac-curl-btn" class="copy-btn" data-copy="(.*?)"', rendered, flags=_re.DOTALL)
            self.assertIsNotNone(code_match)
            self.assertIsNotNone(btn_match)
            assert code_match is not None and btn_match is not None
            self.assertEqual(code_match.group(1), btn_match.group(1))

    def test_mac_curl_awk_strips_crlf_and_matches_prefixes(self) -> None:
        import os
        import re
        import shutil
        import subprocess

        with tempfile.TemporaryDirectory() as tmp:
            vdir = pathlib.Path(tmp)
            tar_name = "LuchiKey-Switch_1.0.65_aarch64.app.tar.gz"
            (vdir / tar_name).write_bytes(b"arm")
            cmd = render_mod.resolve_mac_curl_install_cmd(
                "1.0.65",
                vdir,
                {},
                "https://static.luchikey.com/luchikey-switch/",
            )
            assert cmd is not None
            m = re.search(r"awk -v t=\"([^\"]+)\" '([^']+)'", cmd)
            self.assertIsNotNone(m, f"Expected awk SHA256SUMS extractor in: {cmd}")
            assert m is not None
            awk_target, awk_prog = m.group(1), m.group(2)
            self.assertEqual(awk_target, tar_name)
            self.assertIn(r'{sub(/\r$/,"")}', awk_prog)

            candidates: list[str] = []
            if os.name == "nt":
                git_bin = shutil.which("git")
                if git_bin:
                    git_root = pathlib.Path(git_bin).resolve().parent.parent
                    for rel in ("usr/bin/awk.exe", "bin/awk.exe"):
                        p = git_root / rel
                        if p.is_file():
                            candidates.append(str(p))
            awk_on_path = shutil.which("awk")
            if awk_on_path and awk_on_path not in candidates:
                candidates.append(awk_on_path)
            if not candidates:
                self.skipTest("No awk available on host")
            awk_bin = candidates[0]
            digest = "AB" * 32
            for sample in (
                f"{digest}  {tar_name}\r\n",
                f"{digest}  {tar_name}\n",
                f"{digest} *{tar_name}\r\n",
                f"{digest}  ./{tar_name}\r\n",
            ):
                proc = subprocess.run(
                    [awk_bin, "-v", f"t={awk_target}", awk_prog],
                    input=sample.encode("ascii"),
                    capture_output=True,
                    check=True,
                )
                self.assertEqual(proc.stdout.decode("ascii").strip(), digest.lower())

    def test_manifest_defaults_to_static_luchikey_origin_and_packaging_guards(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            win_dir = root / "win"
            out_dir = root / "out"
            win_dir.mkdir()
            ver = "1.0.38"
            exe = win_dir / f"LuchiKey-Switch_{ver}_x64-setup.exe"
            exe.write_bytes(b"setup-bin")
            (win_dir / f"LuchiKey-Switch_{ver}_x64-setup.exe.sig").write_text(
                make_fake_sig(f"timestamp:1\tfile:{exe.name}\tversion:{ver}"),
                encoding="utf-8",
            )
            manifest_mod.build_bundle(version=ver, win_dir=win_dir, mac_dir=None, out_root=out_dir)
            manifest = json.loads((out_dir / "latest.json").read_text(encoding="utf-8"))
            self.assertTrue(
                manifest["platforms"]["windows-x86_64"]["url"].startswith(
                    "https://static.luchikey.com/luchikey-switch/v1.0.38/"
                )
            )
            sums_bytes = (out_dir / f"v{ver}" / "SHA256SUMS.txt").read_bytes()
            self.assertNotIn(b"\r", sums_bytes)
            self.assertIn(".deb.sig", manifest_mod.ALLOWED_RELEASE_SUFFIXES)

        repo_root = SCRIPTS_DIR.parent.parent
        # P1-7 / P2-4 / R10 P2-3: Linux portable script quotes Exec= paths with spaces and applies
        # FreeDesktop string-value escaping before Exec= double-quote tokenization.
        linux_pkg = (SCRIPTS_DIR / "package-linux-portable.sh").read_text(encoding="utf-8")
        self.assertIn('Exec="$HOME/.local/bin/luchikey-switch" %u', linux_pkg)
        self.assertIn('Exec=\\"${escaped_bin_dir}/luchikey-switch\\" %u', linux_pkg)
        self.assertIn(r"s/\\/\\\\\\\\/g", linux_pkg)
        self.assertIn(r's/"/\\\\"/g', linux_pkg)
        self.assertIn(r"s/\$/\\\\$/g", linux_pkg)
        self.assertIn(r"s/`/\\\\`/g", linux_pkg)
        self.assertIn("s/%/%%/g", linux_pkg)

        # P1-7: WiX cleans HKCU Run only on genuine uninstall (NOT UPGRADINGPRODUCTCODE)
        wxs = (repo_root / "src-tauri" / "wix" / "per-user-main.wxs").read_text(encoding="utf-8")
        self.assertNotIn("<RemoveRegistryValue Id=\"RemoveAutoLaunch\"", wxs)
        self.assertIn('Id="RemoveAutoLaunchOnUninstall"', wxs)
        self.assertIn('(REMOVE = "ALL") AND NOT UPGRADINGPRODUCTCODE', wxs)

        # Canonical default URL and SSH keepalive guards in publish-static-release.ps1
        publish_ps1 = (SCRIPTS_DIR / "publish-static-release.ps1").read_text(encoding="utf-8")
        self.assertIn('[string]$PublicBaseUrl = "https://static.luchikey.com/luchikey-switch"', publish_ps1)
        self.assertIn('"ServerAliveInterval=15"', publish_ps1)
        self.assertIn('"ServerAliveCountMax=3"', publish_ps1)
        self.assertIn('if ($DisableSshProxy)', publish_ps1)
        self.assertIn("newline='\\n'", publish_ps1)

        # Windows signing avoids plaintext /p password on signtool command line
        # and snapshots HasPrivateKey thumbprints + cleans up store diff inside finally.
        sign_ps1 = (SCRIPTS_DIR / "sign-windows.ps1").read_text(encoding="utf-8")
        self.assertNotIn('"/p"', sign_ps1)
        self.assertIn('"/sha1"', sign_ps1)
        self.assertIn("Import-PfxCertificate", sign_ps1)
        self.assertIn("-DeleteKey", sign_ps1)
        self.assertIn("$existingLeafHadKey = [bool]($existingLeaf -and $existingLeaf.HasPrivateKey)", sign_ps1)
        self.assertIn("$_.HasPrivateKey -and -not [string]::IsNullOrWhiteSpace($_.Thumbprint)", sign_ps1)
        self.assertLess(
            sign_ps1.index("$attemptedPfxImport = $true"),
            sign_ps1.index("Import-PfxCertificate -FilePath"),
        )
        finally_block = sign_ps1.split("} finally {", 1)[1]
        self.assertIn("if ($attemptedPfxImport)", finally_block)
        self.assertIn("$postStoreCerts = @(Get-ChildItem -Path \"Cert:\\CurrentUser\\My\"", finally_block)
        self.assertIn("-not $existingLeafHadKey", finally_block)
        self.assertIn("$cleanupThumbprints.Add($signingThumbprint)", finally_block)
        self.assertIn("$isNewKey = $certItem.HasPrivateKey -and ($preImportKeyThumbprints -notcontains $tp)", finally_block)
        self.assertIn("$isNewCert = $preImportAllThumbprints -notcontains $tp", finally_block)
        self.assertIn("foreach ($tp in $cleanupThumbprints)", finally_block)
        self.assertNotIn("$existingThumbprints", sign_ps1)

        # Release workflow requires Linux packages and enforces non-empty .sig without || true swallowing
        workflow_yml = (repo_root / ".github" / "workflows" / "luchikey-release.yml").read_text(encoding="utf-8")
        self.assertIn("linux-x86_64,linux-x86_64-rpm,linux-x86_64-deb", workflow_yml)
        self.assertIn('test -s "${dest_deb}.sig"', workflow_yml)
        self.assertIn('test -s "${dest_rpm}.sig"', workflow_yml)
        self.assertIn('test -s "${dest_appimg}.sig"', workflow_yml)
        self.assertNotIn('find "$release/bundle/rpm" -maxdepth 1 -type f -name "*-${VERSION}-*.x86_64.rpm" | head -1 || true', workflow_yml)
        self.assertNotIn('find "$release/bundle/appimage" -maxdepth 1 -type f -name "*.AppImage" | head -1 || true', workflow_yml)

    def test_linux_portable_desktop_exec_escaping_roundtrips_freedesktop_two_pass(self) -> None:
        import os
        import re
        import shutil
        import subprocess

        linux_pkg = (SCRIPTS_DIR / "package-linux-portable.sh").read_text(encoding="utf-8")
        esc_match = re.search(r"^(escaped_bin_dir=.+)$", linux_pkg, flags=re.MULTILINE)
        sed_match = re.search(
            r'^(sed "s\|\^Exec=\.\*\|Exec=\\"\$\{escaped_bin_dir\}/luchikey-switch\\" %u\|")',
            linux_pkg,
            flags=re.MULTILINE,
        )
        self.assertIsNotNone(esc_match, "escaped_bin_dir assignment missing")
        self.assertIsNotNone(sed_match, "Exec sed rewrite missing")
        assert esc_match is not None and sed_match is not None

        candidates: list[str] = []
        if os.name == "nt":
            git_bin = shutil.which("git")
            if git_bin:
                git_root = pathlib.Path(git_bin).resolve().parent.parent
                for rel in ("bin/bash.exe", "usr/bin/bash.exe"):
                    p = git_root / rel
                    if p.is_file():
                        candidates.append(str(p))
            for fallback in (r"C:\Program Files\Git\bin\bash.exe", r"C:\Program Files\Git\usr\bin\bash.exe"):
                if pathlib.Path(fallback).is_file() and fallback not in candidates:
                    candidates.append(fallback)
        bash_on_path = shutil.which("bash")
        if bash_on_path and bash_on_path not in candidates:
            candidates.append(bash_on_path)

        bash_bin = None
        for cand in candidates:
            probe = subprocess.run(
                [cand, "-c", "printf ok"],
                capture_output=True,
                text=True,
                check=False,
            )
            if probe.returncode == 0 and probe.stdout == "ok":
                bash_bin = cand
                break
        if bash_bin is None:
            self.skipTest("No working POSIX/Git bash available to verify sed output")

        tricky_bin_dir = r'/home/user name/a"b$c`d\e&f|g%20h/%u/100%/.local/bin'
        script = "\n".join(
            [
                "set -euo pipefail",
                'BIN_DIR="$LK_TEST_BIN_DIR"',
                esc_match.group(1),
                """printf '%s\\n' 'Exec="$HOME/.local/bin/luchikey-switch" %u' | """
                + sed_match.group(1),
            ]
        )
        env = dict(os.environ)
        env["LK_TEST_BIN_DIR"] = tricky_bin_dir
        proc = subprocess.run(
            [bash_bin, "-s"],
            input=script,
            env=env,
            capture_output=True,
            text=True,
            check=True,
        )
        emitted = proc.stdout.strip()
        expected_line = (
            r'Exec="/home/user name/a\\"b\\$c\\`d\\\\e&f|g%%20h/%%u/100%%/.local/bin/luchikey-switch" %u'
        )
        self.assertEqual(emitted, expected_line)

        # FreeDesktop Pass 1 (g_key_file string unescape) -> Pass 2 (Exec double-quoted unescape)
        raw_val = emitted[len("Exec=") :]
        after_str_pass: list[str] = []
        i = 0
        while i < len(raw_val):
            ch = raw_val[i]
            if ch == "\\":
                i += 1
                self.assertLess(i, len(raw_val), "dangling string escape")
                esc = raw_val[i]
                mapping = {"\\": "\\", "s": " ", "n": "\n", "t": "\t", "r": "\r"}
                self.assertIn(esc, mapping, f"invalid FreeDesktop string escape: \\{esc}")
                after_str_pass.append(mapping[esc])
            else:
                after_str_pass.append(ch)
            i += 1
        unescaped_str = "".join(after_str_pass)
        self.assertTrue(unescaped_str.startswith('"') and unescaped_str.endswith('" %u'))
        quoted_arg = unescaped_str[1 : -len('" %u')]
        decoded: list[str] = []
        i = 0
        while i < len(quoted_arg):
            ch = quoted_arg[i]
            if ch == "\\":
                i += 1
                self.assertLess(i, len(quoted_arg), "dangling Exec escape")
                self.assertIn(quoted_arg[i], ('"', "`", "$", "\\"))
                decoded.append(quoted_arg[i])
            elif ch == "%":
                i += 1
                self.assertLess(i, len(quoted_arg), "dangling % field code")
                self.assertEqual(quoted_arg[i], "%")
                decoded.append("%")
            else:
                decoded.append(ch)
            i += 1
        self.assertEqual("".join(decoded), f"{tricky_bin_dir}/luchikey-switch")

    def test_build_bundle_and_render_with_linux_and_downloads_json(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            win_dir = root / "win"
            linux_dir = root / "linux"
            out_dir = root / "out"
            win_dir.mkdir()
            linux_dir.mkdir()

            ver = "1.0.15"
            exe = win_dir / f"LuchiKey-Switch_{ver}_x64-setup.exe"
            exe.write_bytes(b"setup-binary")
            (win_dir / f"LuchiKey-Switch_{ver}_x64-setup.exe.sig").write_text(
                make_fake_sig(f"timestamp:1\tfile:{exe.name}\tversion:{ver}"),
                encoding="utf-8",
            )
            (win_dir / f"LuchiKey-Switch_{ver}_x64-portable.zip").write_bytes(b"portable-zip")

            deb = linux_dir / f"LuchiKey-Switch_{ver}_amd64.deb"
            deb.write_bytes(b"deb-bytes")
            (linux_dir / f"LuchiKey-Switch_{ver}_amd64.deb.sig").write_text(
                make_fake_sig(f"timestamp:1\tfile:{deb.name}\tversion:{ver}"),
                encoding="utf-8",
            )
            tar_gz = linux_dir / f"LuchiKey-Switch_{ver}_linux-x64.tar.gz"
            tar_gz.write_bytes(b"linux-tar-bytes")
            appimage = linux_dir / f"LuchiKey-Switch_{ver}_amd64.AppImage"
            appimage.write_bytes(b"appimage-bytes")
            (linux_dir / f"LuchiKey-Switch_{ver}_amd64.AppImage.sig").write_text(
                make_fake_sig(f"timestamp:1\tfile:{appimage.name}\tversion:{ver}"),
                encoding="utf-8",
            )

            manifest_mod.build_bundle(
                version=ver,
                win_dir=win_dir,
                mac_dir=None,
                linux_dir=linux_dir,
                out_root=out_dir,
                default_windows="nsis",
                notes="Linux + Windows",
                pub_date="2026-12-06T12:00:00Z",
                required_platforms=["windows-x86_64", "linux-x86_64", "linux-x86_64-deb"],
            )

            ver_dir = out_dir / f"v{ver}"
            manifest = json.loads((out_dir / "latest.json").read_text(encoding="utf-8"))
            self.assertIn("linux-x86_64", manifest["platforms"])
            self.assertIn("linux-x86_64-appimage", manifest["platforms"])
            self.assertIn("linux-x86_64-deb", manifest["platforms"])

            dl = json.loads((ver_dir / "downloads.json").read_text(encoding="utf-8"))
            self.assertEqual(dl["version"], ver)
            by_id = {item["id"]: item for item in dl["artifacts"]}
            self.assertEqual(by_id["linux-x64-deb"]["updaterPlatform"], "linux-x86_64-deb")
            self.assertEqual(by_id["linux-x64-deb"]["signatureFilename"], f"{deb.name}.sig")
            ids = set(by_id.keys())
            self.assertEqual(
                ids,
                {
                    "windows-x64-nsis",
                    "windows-x64-portable",
                    "linux-x64-deb",
                    "linux-x64-appimage",
                    "linux-x64-tar",
                },
            )
            sums_text = (ver_dir / "SHA256SUMS.txt").read_text(encoding="utf-8")
            self.assertIn("downloads.json", sums_text)
            self.assertIn(deb.name, sums_text)
            self.assertIn(tar_gz.name, sums_text)

            html_out = out_dir / "index.html"
            rc = render_mod.main(
                [
                    "--manifest",
                    str(out_dir / "latest.json"),
                    "--version-dir",
                    str(ver_dir),
                    "--out",
                    str(html_out),
                ]
            )
            self.assertEqual(rc, 0)
            rendered = html_out.read_text(encoding="utf-8")
            self.assertIn("Windows 10 / 11 (x64) · Linux (x64)", rendered)
            self.assertIn("随后续多平台构建发布，当前 Windows x64 与 Linux x64 已可下载", rendered)
            self.assertIn('id="lk-mirror-link"', rendered)
            self.assertIn("min-height: 44px;", rendered)
            self.assertIn(deb.name, rendered)
            self.assertIn(tar_gz.name, rendered)
            self.assertIn(f"sha256sum ./{deb.name}", rendered)

            # Simulate nginx sub_filter on static.luchikey.cn: inline JS must remain valid and not rewrite mirror target
            sub_filtered = rendered.replace("https://static.luchikey.com", "https://static.luchikey.cn")
            self.assertIn('["static", "luchikey", "com"].join(".")', sub_filtered)
            self.assertIn('["static", "luchikey", "cn"].join(".")', sub_filtered)

            win_only = render_mod.build_html(
                version="1.0.9",
                pub_date="2026-12-02T00:00:00Z",
                setup_name="LuchiKey-Switch_1.0.9_x64-setup.exe",
                setup_size=1024,
                setup_sha="a" * 64,
                portable_name="LuchiKey-Switch_1.0.9_x64-portable.zip",
                portable_size=2048,
                portable_sha="b" * 64,
                notes=["Win only"],
                mac_downloads=[],
                logo_src="./luchikey-logo.svg",
                base_url="https://static.luchikey.com/luchikey-switch/",
            )
            self.assertIn("随后续多平台构建发布，当前 Windows x64 已可下载", win_only)

    def test_appimage_without_sig_fails_fast(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            win_dir = root / "win"
            linux_dir = root / "linux"
            out_dir = root / "out"
            win_dir.mkdir()
            linux_dir.mkdir()

            ver = "1.0.15"
            exe = win_dir / f"LuchiKey-Switch_{ver}_x64-setup.exe"
            exe.write_bytes(b"setup-binary")
            (win_dir / f"LuchiKey-Switch_{ver}_x64-setup.exe.sig").write_text(
                make_fake_sig(f"timestamp:1\tfile:{exe.name}\tversion:{ver}"),
                encoding="utf-8",
            )
            (win_dir / f"LuchiKey-Switch_{ver}_x64-portable.zip").write_bytes(b"portable-zip")
            (linux_dir / f"LuchiKey-Switch_{ver}_amd64.AppImage").write_bytes(b"appimage-bytes")

            with self.assertRaises(SystemExit):
                manifest_mod.build_bundle(
                    version=ver,
                    win_dir=win_dir,
                    mac_dir=None,
                    linux_dir=linux_dir,
                    out_root=out_dir,
                )

    def test_rpm_manifest_entry_and_missing_sig_fails_fast(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            win_dir = root / "win"
            linux_dir = root / "linux"
            out_dir = root / "out"
            win_dir.mkdir()
            linux_dir.mkdir()

            ver = "1.0.40"
            exe = win_dir / f"LuchiKey-Switch_{ver}_x64-setup.exe"
            exe.write_bytes(b"setup-binary")
            (win_dir / f"LuchiKey-Switch_{ver}_x64-setup.exe.sig").write_text(
                make_fake_sig(f"timestamp:1\tfile:{exe.name}\tversion:{ver}"),
                encoding="utf-8",
            )
            (win_dir / f"LuchiKey-Switch_{ver}_x64-portable.zip").write_bytes(b"portable-zip")

            appimage = linux_dir / f"LuchiKey-Switch_{ver}_amd64.AppImage"
            appimage.write_bytes(b"appimage-bytes")
            (linux_dir / f"LuchiKey-Switch_{ver}_amd64.AppImage.sig").write_text(
                make_fake_sig(f"timestamp:1\tfile:{appimage.name}\tversion:{ver}"),
                encoding="utf-8",
            )
            rpm = linux_dir / f"LuchiKey-Switch_{ver}_x86_64.rpm"
            rpm.write_bytes(b"rpm-bytes")

            with self.assertRaises(SystemExit):
                manifest_mod.build_bundle(
                    version=ver,
                    win_dir=win_dir,
                    mac_dir=None,
                    linux_dir=linux_dir,
                    out_root=out_dir / "missing-sig",
                )

            (linux_dir / f"LuchiKey-Switch_{ver}_x86_64.rpm.sig").write_text(
                make_fake_sig(f"timestamp:1\tfile:{rpm.name}\tversion:{ver}"),
                encoding="utf-8",
            )
            manifest_mod.build_bundle(
                version=ver,
                win_dir=win_dir,
                mac_dir=None,
                linux_dir=linux_dir,
                out_root=out_dir,
                required_platforms=["windows-x86_64", "linux-x86_64", "linux-x86_64-rpm"],
            )
            manifest = json.loads((out_dir / "latest.json").read_text(encoding="utf-8"))
            self.assertEqual(
                manifest["platforms"]["linux-x86_64-rpm"]["url"],
                f"https://static.luchikey.com/luchikey-switch/v{ver}/{rpm.name}",
            )
            self.assertEqual(
                manifest["platforms"]["linux-x86_64"]["url"],
                f"https://static.luchikey.com/luchikey-switch/v{ver}/{appimage.name}",
            )
            dl = json.loads((out_dir / f"v{ver}" / "downloads.json").read_text(encoding="utf-8"))
            by_id = {item["id"]: item for item in dl["artifacts"]}
            self.assertEqual(by_id["linux-x64-rpm"]["updaterPlatform"], "linux-x86_64-rpm")
            self.assertEqual(by_id["linux-x64-rpm"]["signatureFilename"], f"{rpm.name}.sig")

    def test_deb_without_sig_fails_fast(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            win_dir = root / "win"
            linux_dir = root / "linux"
            out_dir = root / "out"
            win_dir.mkdir()
            linux_dir.mkdir()

            ver = "1.0.40"
            exe = win_dir / f"LuchiKey-Switch_{ver}_x64-setup.exe"
            exe.write_bytes(b"setup-binary")
            (win_dir / f"LuchiKey-Switch_{ver}_x64-setup.exe.sig").write_text(
                make_fake_sig(f"timestamp:1\tfile:{exe.name}\tversion:{ver}"),
                encoding="utf-8",
            )
            (win_dir / f"LuchiKey-Switch_{ver}_x64-portable.zip").write_bytes(b"portable-zip")
            (linux_dir / f"LuchiKey-Switch_{ver}_amd64.deb").write_bytes(b"deb-bytes")

            with self.assertRaises(SystemExit):
                manifest_mod.build_bundle(
                    version=ver,
                    win_dir=win_dir,
                    mac_dir=None,
                    linux_dir=linux_dir,
                    out_root=out_dir,
                )

    def test_download_page_host_switcher_and_mac_curl_rewrite(self) -> None:
        import re
        import shutil
        import subprocess

        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            win_dir = root / "win"
            mac_dir = root / "mac"
            out_dir = root / "out"
            win_dir.mkdir()
            mac_dir.mkdir()

            ver = "1.0.40"
            exe = win_dir / f"LuchiKey-Switch_{ver}_x64-setup.exe"
            exe.write_bytes(b"setup-binary")
            (win_dir / f"LuchiKey-Switch_{ver}_x64-setup.exe.sig").write_text(
                make_fake_sig(f"timestamp:1\tfile:{exe.name}\tversion:{ver}"),
                encoding="utf-8",
            )
            (win_dir / f"LuchiKey-Switch_{ver}_x64-portable.zip").write_bytes(b"portable-zip")
            tar_arm = mac_dir / f"LuchiKey-Switch_{ver}_aarch64.app.tar.gz"
            tar_arm.write_bytes(b"arm")
            (mac_dir / f"{tar_arm.name}.sig").write_text(
                make_fake_sig(f"timestamp:1\tfile:{tar_arm.name}\tversion:{ver}"),
                encoding="utf-8",
            )

            manifest_mod.build_bundle(version=ver, win_dir=win_dir, mac_dir=mac_dir, out_root=out_dir)
            ver_dir = out_dir / f"v{ver}"
            html_out = out_dir / "index.html"
            rc = render_mod.main(
                [
                    "--manifest",
                    str(out_dir / "latest.json"),
                    "--version-dir",
                    str(ver_dir),
                    "--out",
                    str(html_out),
                ]
            )
            self.assertEqual(rc, 0)
            rendered = html_out.read_text(encoding="utf-8")
            self.assertIn('rel="canonical" href="https://static.luchikey.com/luchikey-switch/"', rendered)
            self.assertIn('rel="manifest" href="./manifest.webmanifest"', rendered)
            self.assertIn('content="https://static.luchikey.com/luchikey-switch/og-switch-1200x630.png"', rendered)
            self.assertIn('name="twitter:card" content="summary_large_image"', rendered)
            self.assertIn('Claude Desktop', rendered)
            self.assertIn('id="lk-showcase-panel"', rendered)
            self.assertIn('src="./switch-showcase.webp"', rendered)
            self.assertIn('"@type": "SoftwareApplication"', rendered)
            self.assertIn('https://luchikey-hub-qf2nozuurq-uc.a.run.app', rendered)
            self.assertIn('id="lk-mirror-bar"', rendered)
            self.assertIn('id="lk-alt-downloads"', rendered)
            self.assertNotIn("sub2api.luchikey.com", rendered)
            self.assertIn("更新来源：static.luchikey.com/luchikey-switch", rendered)
            self.assertIn("应用内直连 static.luchikey.com 自动检测更新", rendered)

            manifest_data = json.loads(render_mod.build_manifest_webmanifest())
            self.assertEqual(
                [(i["src"], i["sizes"], i["purpose"]) for i in manifest_data["icons"]],
                [
                    ("./icon-192.png", "192x192", "any"),
                    ("./icon-512.png", "512x512", "any"),
                    ("./icon-maskable-512.png", "512x512", "maskable"),
                ],
            )

            m = re.search(r"<script>(.*?)</script>", rendered, flags=re.DOTALL)
            assert m is not None
            script_body = m.group(1)
            node_bin = shutil.which("node")
            if node_bin:
                harness = r"""
const script = process.env.LK_SCRIPT;
const cases = [
  { host: "luchikeyai.com", origin: "https://luchikeyai.com", expectRelay: "https://luchikeyai.com", expectMirror: "https://app.luchikey.org/luchikey-switch/", expectShown: true },
  { host: "app.luchikey.org", origin: "https://app.luchikey.org", expectRelay: "https://app.luchikey.org", expectMirror: "https://static.luchikey.com/luchikey-switch/", expectShown: true },
  { host: "static.luchikey.cn", origin: "https://static.luchikey.cn", expectRelay: "https://sub2api.luchikey.cn", expectMirror: "https://static.luchikey.com/luchikey-switch/", expectShown: true },
  { host: "static.luchikey.com", origin: "https://static.luchikey.com", expectRelay: "https://luchikeyai.com", expectMirror: "https://app.luchikey.org/luchikey-switch/", expectShown: true },
  { host: "static.luchi.cc", origin: "https://static.luchi.cc", expectRelay: "https://sub2api.luchi.cc", expectMirror: "https://static.luchikey.com/luchikey-switch/", expectShown: true },
  { host: "static.luchikey.org", origin: "https://static.luchikey.org", expectRelay: "", expectMirror: "", expectShown: false },
];
const initialCurl = 'curl -fSL "https://static.luchikey.com/luchikey-switch/v1.0.40/LuchiKey-Switch_1.0.40_aarch64.app.tar.gz" -o "$f" && expected=$(curl -fsSL "https://static.luchikey.com/luchikey-switch/v1.0.40/SHA256SUMS.txt" | awk -v t="LuchiKey-Switch_1.0.40_aarch64.app.tar.gz" \'{sub(/\\r$/,"")} $2 == t\')';
for (const c of cases) {
  const mkEl = (extra = {}) => ({
    attrs: Object.assign({}, extra.attrs || {}),
    hidden: Boolean(extra.hidden),
    textContent: extra.textContent || "",
    href: extra.href || "",
    getAttribute(k) { return this.attrs[k] ?? null; },
    setAttribute(k, v) { this.attrs[k] = String(v); },
    removeAttribute(k) { delete this.attrs[k]; },
    addEventListener() {},
  });
  const els = {
    "lk-mirror-link": mkEl({ hidden: true }),
    "lk-console-link": mkEl({ href: "https://luchikeyai.com" }),
    "lk-docs-link": mkEl({ href: "https://luchikeyai.com/api-docs" }),
    "lk-footer-source": mkEl({ textContent: "更新来源：static.luchikey.com/luchikey-switch" }),
    "lk-mac-curl-code": mkEl({ textContent: initialCurl }),
    "lk-mac-curl-btn": mkEl({ attrs: { "data-copy": initialCurl } }),
  };
  const window = { location: { hostname: c.host, origin: c.origin, pathname: "/luchikey-switch/", search: "", hash: "" } };
  const document = { getElementById: (id) => els[id] || null, querySelectorAll: () => [] };
  const fetch = () => new Promise(() => {});
  new Function("window", "document", "navigator", "fetch", script)(window, document, {}, fetch);
  const mirror = els["lk-mirror-link"];
  if (c.expectShown) {
    if (mirror.hidden) throw new Error(`${c.host}: mirror stayed hidden`);
    if (mirror.href !== c.expectMirror) throw new Error(`${c.host}: mirror href ${mirror.href} != ${c.expectMirror}`);
    if (els["lk-console-link"].href !== c.expectRelay) throw new Error(`${c.host}: console ${els["lk-console-link"].href} != ${c.expectRelay}`);
    if (els["lk-docs-link"].href !== c.expectRelay + "/api-docs") throw new Error(`${c.host}: docs mismatch`);
    if (!els["lk-footer-source"].textContent.includes(c.host)) throw new Error(`${c.host}: footer missing host`);
    const expectedCurl = initialCurl.replaceAll("https://static.luchikey.com", c.origin);
    if (els["lk-mac-curl-code"].textContent !== expectedCurl) throw new Error(`${c.host}: curl code not rewritten`);
    if (els["lk-mac-curl-btn"].getAttribute("data-copy") !== expectedCurl) throw new Error(`${c.host}: curl data-copy not rewritten`);
  } else {
    if (!mirror.hidden) throw new Error(`${c.host}: unexpected mirror shown`);
  }
}
console.log("HOST_SWITCHER_OK");
"""
                env = dict(__import__("os").environ)
                env["LK_SCRIPT"] = script_body
                proc = subprocess.run([node_bin, "-e", harness], env=env, capture_output=True, text=True, check=True)
                self.assertIn("HOST_SWITCHER_OK", proc.stdout)

    def test_streaming_sha256_and_msi_rendering(self) -> None:
        import hashlib

        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            win_dir = root / "win"
            out_dir = root / "out"
            win_dir.mkdir()

            ver = "1.0.15"
            payload = b"A" * (1024 * 1024 + 137)
            expected_sha = hashlib.sha256(payload).hexdigest()

            exe = win_dir / f"LuchiKey-Switch_{ver}_x64-setup.exe"
            exe.write_bytes(payload)
            (win_dir / f"LuchiKey-Switch_{ver}_x64-setup.exe.sig").write_text(
                make_fake_sig(f"timestamp:1\tfile:{exe.name}\tversion:{ver}"),
                encoding="utf-8",
            )
            (win_dir / f"LuchiKey-Switch_{ver}_x64-portable.zip").write_bytes(b"portable-zip")

            msi = win_dir / f"LuchiKey-Switch_{ver}_x64_en-US.msi"
            msi.write_bytes(b"msi-payload")
            (win_dir / f"LuchiKey-Switch_{ver}_x64_en-US.msi.sig").write_text(
                make_fake_sig(f"timestamp:1\tfile:{msi.name}\tversion:{ver}"),
                encoding="utf-8",
            )

            manifest_mod.build_bundle(
                version=ver,
                win_dir=win_dir,
                mac_dir=None,
                out_root=out_dir,
            )

            ver_dir = out_dir / f"v{ver}"
            dl = json.loads((ver_dir / "downloads.json").read_text(encoding="utf-8"))
            by_id = {item["id"]: item for item in dl["artifacts"]}
            self.assertEqual(by_id["windows-x64-nsis"]["sha256"], expected_sha)
            self.assertIn("windows-x64-msi", by_id)

            html_out = out_dir / "index.html"
            rc = render_mod.main(
                [
                    "--manifest",
                    str(out_dir / "latest.json"),
                    "--version-dir",
                    str(ver_dir),
                    "--out",
                    str(html_out),
                ]
            )
            self.assertEqual(rc, 0)
            rendered = html_out.read_text(encoding="utf-8")
            self.assertIn(msi.name, rendered)
            self.assertIn(f"Get-FileHash .\\{msi.name} -Algorithm SHA256", rendered)


class PublishStaticReleaseScriptTests(unittest.TestCase):
    @staticmethod
    def _extract_here_string(ps1_text: str, var_name: str) -> str:
        import re

        pattern = rf"\${re.escape(var_name)}\s*=\s*@'\r?\n(.*?)\r?\n'@\s*-replace"
        match = re.search(pattern, ps1_text, flags=re.DOTALL)
        if not match:
            raise AssertionError(f"Could not extract PowerShell here-string ${var_name}")
        return match.group(1).replace("\r\n", "\n") + "\n"

    def _find_bash(self) -> str:
        import os
        import shutil
        import subprocess

        candidates: list[str] = []
        if os.name == "nt":
            git_bin = shutil.which("git")
            if git_bin:
                git_root = pathlib.Path(git_bin).resolve().parent.parent
                for rel in ("bin/bash.exe", "usr/bin/bash.exe"):
                    p = git_root / rel
                    if p.is_file():
                        candidates.append(str(p))
            for fallback in (
                r"C:\Program Files\Git\bin\bash.exe",
                r"C:\Program Files\Git\usr\bin\bash.exe",
            ):
                if pathlib.Path(fallback).is_file() and fallback not in candidates:
                    candidates.append(fallback)
        bash_on_path = shutil.which("bash")
        if bash_on_path and bash_on_path not in candidates:
            candidates.append(bash_on_path)
        for cand in candidates:
            probe = subprocess.run(
                [cand, "-c", "printf ok"],
                capture_output=True,
                text=True,
                check=False,
            )
            if probe.returncode == 0 and probe.stdout == "ok":
                return cand
        self.skipTest("No working POSIX/Git bash available")

    @staticmethod
    def _to_posix_path(bash_bin: str, path: pathlib.Path) -> str:
        import os
        import subprocess

        if os.name != "nt":
            return str(path)
        proc = subprocess.run(
            [bash_bin, "-c", 'cygpath -u "$1"', "_", str(path)],
            capture_output=True,
            text=True,
            check=True,
        )
        return proc.stdout.strip()

    def _prepare_bash_env(self, root: pathlib.Path, bash_bin: str) -> tuple[dict[str, str], str]:
        import os
        import stat
        import sys

        fake_bin = root / "fake-bin"
        fake_bin.mkdir(exist_ok=True)
        flock_shim = fake_bin / "flock"
        flock_shim.write_text("#!/usr/bin/env bash\nexit 0\n", encoding="utf-8", newline="\n")
        flock_shim.chmod(flock_shim.stat().st_mode | stat.S_IXUSR)

        env = dict(os.environ)
        fake_bin_posix = self._to_posix_path(bash_bin, fake_bin)
        if os.name == "nt":
            py_posix = self._to_posix_path(bash_bin, pathlib.Path(sys.executable))
            py3_shim = fake_bin / "python3"
            py3_shim.write_text(
                "\n".join(
                    [
                        "#!/usr/bin/env bash",
                        'if [ "$#" -ge 2 ] && [ "$1" = "-" ] && [ -e "$2" ]; then',
                        f'  exec "{py_posix}" "$1" "$(cygpath -w "$2")" "${{@:3}}"',
                        "fi",
                        f'exec "{py_posix}" "$@"',
                        "",
                    ]
                ),
                encoding="utf-8",
                newline="\n",
            )
            py3_shim.chmod(py3_shim.stat().st_mode | stat.S_IXUSR)
            env["MSYS"] = "winsymlinks:sys"
            env["MSYS2_ARG_CONV_EXCL"] = ""
            env["PATH"] = f"{fake_bin};{env.get('PATH', '')}"
        else:
            env["PATH"] = f"{fake_bin_posix}:{env.get('PATH', '')}"
        lock_posix = self._to_posix_path(bash_bin, root / "test.lock")
        return env, lock_posix

    @staticmethod
    def _make_release_tar(
        root: pathlib.Path,
        version: str,
        *,
        include_br_in_stage: bool = False,
        root_downloads_override: bytes | None = None,
        include_portable: bool = True,
    ) -> tuple[pathlib.Path, dict[str, bytes]]:
        import hashlib
        import tarfile

        stage = root / f"stage-{version}"
        vdir = stage / f"v{version}"
        vdir.mkdir(parents=True, exist_ok=True)

        files: dict[str, bytes] = {
            "logo.png": f"PNG-{version}".encode("utf-8"),
            "index.html": f"<html><body>v{version}</body></html>\n".encode("utf-8"),
            "latest.json": (
                json.dumps({"version": version, "platforms": {}}, ensure_ascii=False, indent=2) + "\n"
            ).encode("utf-8"),
            "downloads.json": (
                json.dumps(
                    {"version": version, "notes": f"notes {version}", "artifacts": []},
                    ensure_ascii=False,
                    indent=2,
                )
                + "\n"
            ).encode("utf-8"),
        }
        portable_name = f"LuchiKey-Switch_{version}_x64-portable.zip"
        if include_portable:
            files[portable_name] = f"PORTABLE-ZIP-{version}".encode("utf-8")

        sum_lines: list[str] = []
        for name, data in sorted(files.items()):
            (vdir / name).write_bytes(data)
            if name != "logo.png":
                sum_lines.append(f"{hashlib.sha256(data).hexdigest()}  {name}")
        (vdir / "SHA256SUMS.txt").write_bytes(("\n".join(sum_lines) + "\n").encode("utf-8"))
        files["SHA256SUMS.txt"] = (vdir / "SHA256SUMS.txt").read_bytes()

        for root_name in ("logo.png", "index.html", "latest.json", "downloads.json"):
            data = root_downloads_override if (root_name == "downloads.json" and root_downloads_override is not None) else files[root_name]
            (stage / root_name).write_bytes(data)

        if include_br_in_stage:
            for br_name in ("index.html.br", "latest.json.br", "downloads.json.br", "SHA256SUMS.txt.br"):
                (vdir / br_name).write_bytes(b"stale-br")

        tar_path = root / f"bundle-{version}.tgz"
        with tarfile.open(tar_path, "w:gz") as tf:
            for item in sorted(stage.rglob("*")):
                arcname = item.relative_to(stage).as_posix()
                tf.add(item, arcname=arcname, recursive=False)
        return tar_path, files

    def _run_bash_script(
        self,
        bash_bin: str,
        script_path: pathlib.Path,
        args: list[str],
        env: dict[str, str],
    ):
        import subprocess

        return subprocess.run(
            [bash_bin, self._to_posix_path(bash_bin, script_path), *args],
            env=env,
            capture_output=True,
            text=True,
            check=False,
        )

    def _readlink(self, bash_bin: str, target_root: pathlib.Path, name: str, env: dict[str, str]) -> str:
        import subprocess

        link_posix = self._to_posix_path(bash_bin, target_root / name)
        proc = subprocess.run(
            [bash_bin, "-c", 'test -L "$1" && readlink "$1"', "_", link_posix],
            env=env,
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(proc.returncode, 0, f"{name} is not a symlink: stdout={proc.stdout!r} stderr={proc.stderr!r}")
        return proc.stdout.strip()

    def _assert_gz_matches(self, path: pathlib.Path, expected: bytes) -> None:
        import gzip

        gz_path = path.with_name(path.name + ".gz")
        self.assertTrue(gz_path.is_file(), f"Missing gzip sidecar: {gz_path}")
        self.assertEqual(gzip.decompress(gz_path.read_bytes()), expected)

    def _assert_br_matches_if_present(self, path: pathlib.Path, expected: bytes) -> None:
        import shutil
        import subprocess

        br_path = path.with_name(path.name + ".br")
        if not br_path.exists():
            return
        node_bin = shutil.which("node")
        if node_bin:
            proc = subprocess.run(
                [
                    node_bin,
                    "-e",
                    "const fs=require('fs'),z=require('zlib');"
                    "process.stdout.write(z.brotliDecompressSync(fs.readFileSync(process.argv[1])));",
                    str(br_path),
                ],
                capture_output=True,
                check=True,
            )
            self.assertEqual(proc.stdout, expected, f"Brotli mismatch for {br_path}")
        else:
            self.assertGreater(br_path.stat().st_size, 0)

    def test_publish_script_contracts_for_downloads_gzip_br_and_portable_symlink(self) -> None:
        ps1 = (SCRIPTS_DIR / "publish-static-release.ps1").read_text(encoding="utf-8")
        # Staging copies versioned downloads.json to root after notes injection.
        self.assertIn(
            'Copy-Item -LiteralPath $stageDownloadsPath -Destination (Join-Path $stageDir "downloads.json") -Force',
            ps1,
        )
        # remote-deploy.sh checks, compresses 7 files (+ optional manifest.webmanifest), generates .br via emit_br (or removes stale .br if unavailable), and swaps symlink atomically.
        deploy_sh = self._extract_here_string(ps1, "remoteScript")
        self.assertIn('test -f "$STAGE/downloads.json"', deploy_sh)
        self.assertIn('cmp -s "$STAGE/downloads.json" "$STAGE/v${VERSION}/downloads.json"', deploy_sh)
        self.assertIn('gzip -k -9 -f "$gz_src"', deploy_sh)
        self.assertIn('emit_br "$gz_src"', deploy_sh)
        self.assertIn("brotli -q 11 -f -k -o", deploy_sh)
        for rel in (
            "$STAGE/index.html",
            "$STAGE/latest.json",
            "$STAGE/downloads.json",
            "$STAGE/v${VERSION}/index.html",
            "$STAGE/v${VERSION}/latest.json",
            "$STAGE/v${VERSION}/downloads.json",
            "$STAGE/v${VERSION}/SHA256SUMS.txt",
        ):
            self.assertIn(rel, deploy_sh)
        self.assertIn('mv -Tf "$TMP_PORTABLE_LINK" "$TARGET_ROOT/LuchiKey-Switch-portable.zip"', deploy_sh)

        # remote-rollback.sh restores downloads.json, rebuilds gzip + optional brotli sidecars atomically, swaps symlink.
        rollback_sh = self._extract_here_string(ps1, "rollbackScript")
        self.assertIn('gzip -k -9 -f "$TARGET_ROOT/${f}.next.$$"', rollback_sh)
        self.assertIn('emit_br "$TARGET_ROOT/${f}.next.$$"', rollback_sh)
        self.assertIn('mv -Tf "$TMP_PORTABLE_LINK" "$TARGET_ROOT/LuchiKey-Switch-portable.zip"', rollback_sh)
        self.assertIn("manifest.webmanifest", rollback_sh)
        self.assertIn("(no-cache|no-store)", ps1)

        # Public verification checks root downloads.json (identity + gzip), root portable ZIP, and CN mirror downloads.json.
        self.assertIn('$rootDlJsonUrl = "${baseTrimmed}/downloads.json"', ps1)
        self.assertIn('"Accept-Encoding: identity"', ps1)
        self.assertIn('"Accept-Encoding: gzip"', ps1)
        self.assertIn('gzip.decompress(', ps1)
        self.assertIn('$rootPortableUrl = "${baseTrimmed}/LuchiKey-Switch-portable.zip"', ps1)
        self.assertIn('$cnDlUrl = "${cnTrimmed}/downloads.json"', ps1)

    def test_remote_deploy_and_rollback_sandbox_end_to_end(self) -> None:
        bash_bin = self._find_bash()
        ps1 = (SCRIPTS_DIR / "publish-static-release.ps1").read_text(encoding="utf-8")
        deploy_tpl = self._extract_here_string(ps1, "remoteScript")
        rollback_tpl = self._extract_here_string(ps1, "rollbackScript")

        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            target_root = root / "webroot"
            target_root.mkdir()
            env, lock_posix = self._prepare_bash_env(root, bash_bin)
            target_posix = self._to_posix_path(bash_bin, target_root)

            deploy_sh = root / "remote-deploy.sh"
            deploy_sh.write_text(
                deploy_tpl.replace("/run/luchikey-frontend-acceleration.lock", lock_posix),
                encoding="utf-8",
                newline="\n",
            )
            rollback_sh = root / "remote-rollback.sh"
            rollback_sh.write_text(
                rollback_tpl.replace("/run/luchikey-frontend-acceleration.lock", lock_posix),
                encoding="utf-8",
                newline="\n",
            )

            # Seed stale root .br files before deploying v1.0.66.
            for br_name in ("index.html.br", "latest.json.br", "downloads.json.br"):
                (target_root / br_name).write_bytes(b"stale-root-br")

            tar_66, files_66 = self._make_release_tar(root, "1.0.66", include_br_in_stage=True)
            self_66 = root / "self-deploy-66.sh"
            self_66.write_text("# dummy\n", encoding="utf-8", newline="\n")
            res_66 = self._run_bash_script(
                bash_bin,
                deploy_sh,
                [
                    "1.0.66",
                    self._to_posix_path(bash_bin, tar_66),
                    target_posix,
                    "0",
                    self._to_posix_path(bash_bin, self_66),
                ],
                env,
            )
            self.assertEqual(res_66.returncode, 0, f"deploy 1.0.66 failed:\n{res_66.stdout}\n{res_66.stderr}")
            self.assertIn("PUBLISH_REMOTE_OK version=1.0.66", res_66.stdout)

            # Verify root files, 7 gzip sidecars, refreshed .br sidecars, and portable symlink.
            self.assertEqual((target_root / "downloads.json").read_bytes(), files_66["downloads.json"])
            self.assertEqual((target_root / "downloads.json").read_bytes(), (target_root / "v1.0.66" / "downloads.json").read_bytes())
            for name in ("index.html", "latest.json", "downloads.json"):
                self._assert_gz_matches(target_root / name, files_66[name])
                self._assert_br_matches_if_present(target_root / name, files_66[name])
            for name in ("index.html", "latest.json", "downloads.json", "SHA256SUMS.txt"):
                self._assert_gz_matches(target_root / "v1.0.66" / name, files_66[name])
                self._assert_br_matches_if_present(target_root / "v1.0.66" / name, files_66[name])
            self.assertEqual(
                self._readlink(bash_bin, target_root, "LuchiKey-Switch-portable.zip", env),
                "v1.0.66/LuchiKey-Switch_1.0.66_x64-portable.zip",
            )
            self.assertNotIn(".gz", (target_root / "v1.0.66" / "SHA256SUMS.txt").read_text(encoding="utf-8"))

            # Deploy v1.0.67 over v1.0.66 with stale .br files re-planted.
            for br_name in ("index.html.br", "latest.json.br", "downloads.json.br"):
                (target_root / br_name).write_bytes(b"stale-root-br-67")
            tar_67, files_67 = self._make_release_tar(root, "1.0.67", include_br_in_stage=True)
            self_67 = root / "self-deploy-67.sh"
            self_67.write_text("# dummy\n", encoding="utf-8", newline="\n")
            res_67 = self._run_bash_script(
                bash_bin,
                deploy_sh,
                [
                    "1.0.67",
                    self._to_posix_path(bash_bin, tar_67),
                    target_posix,
                    "0",
                    self._to_posix_path(bash_bin, self_67),
                ],
                env,
            )
            self.assertEqual(res_67.returncode, 0, f"deploy 1.0.67 failed:\n{res_67.stdout}\n{res_67.stderr}")
            self.assertIn("PUBLISH_REMOTE_OK version=1.0.67", res_67.stdout)
            self.assertEqual((target_root / "downloads.json").read_bytes(), files_67["downloads.json"])
            for name in ("index.html", "latest.json", "downloads.json"):
                self._assert_gz_matches(target_root / name, files_67[name])
                self._assert_br_matches_if_present(target_root / name, files_67[name])
            self.assertEqual(
                self._readlink(bash_bin, target_root, "LuchiKey-Switch-portable.zip", env),
                "v1.0.67/LuchiKey-Switch_1.0.67_x64-portable.zip",
            )

            # Corrupt/remove root gz and re-plant stale .br, then rollback to v1.0.66.
            (target_root / "downloads.json.gz").unlink()
            for br_name in ("index.html.br", "latest.json.br", "downloads.json.br"):
                (target_root / br_name).write_bytes(b"stale-br-before-rollback")
            self_rb = root / "self-rb.sh"
            self_rb.write_text("# dummy\n", encoding="utf-8", newline="\n")
            res_rb = self._run_bash_script(
                bash_bin,
                rollback_sh,
                ["1.0.66", target_posix, self._to_posix_path(bash_bin, self_rb)],
                env,
            )
            self.assertEqual(res_rb.returncode, 0, f"rollback 1.0.66 failed:\n{res_rb.stdout}\n{res_rb.stderr}")
            self.assertIn("PUBLISH_ROLLBACK_REMOTE_OK version=1.0.66", res_rb.stdout)
            for name in ("logo.png", "index.html", "latest.json", "downloads.json"):
                self.assertEqual((target_root / name).read_bytes(), files_66[name])
            for name in ("index.html", "latest.json", "downloads.json"):
                self._assert_gz_matches(target_root / name, files_66[name])
                self._assert_br_matches_if_present(target_root / name, files_66[name])
            self.assertEqual(
                self._readlink(bash_bin, target_root, "LuchiKey-Switch-portable.zip", env),
                "v1.0.66/LuchiKey-Switch_1.0.66_x64-portable.zip",
            )
            leftovers = [p.name for p in target_root.iterdir() if ".next." in p.name or ".backup-" in p.name or ".staging-" in p.name]
            self.assertEqual(leftovers, [])

    def test_remote_deploy_failure_after_swap_rolls_back_completely(self) -> None:
        bash_bin = self._find_bash()
        ps1 = (SCRIPTS_DIR / "publish-static-release.ps1").read_text(encoding="utf-8")
        deploy_tpl = self._extract_here_string(ps1, "remoteScript")

        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            target_root = root / "webroot"
            target_root.mkdir()
            env, lock_posix = self._prepare_bash_env(root, bash_bin)
            target_posix = self._to_posix_path(bash_bin, target_root)

            deploy_sh = root / "remote-deploy.sh"
            deploy_sh.write_text(
                deploy_tpl.replace("/run/luchikey-frontend-acceleration.lock", lock_posix),
                encoding="utf-8",
                newline="\n",
            )

            tar_66, files_66 = self._make_release_tar(root, "1.0.66")
            self_66 = root / "self-66.sh"
            self_66.write_text("# dummy\n", encoding="utf-8", newline="\n")
            res_66 = self._run_bash_script(
                bash_bin,
                deploy_sh,
                ["1.0.66", self._to_posix_path(bash_bin, tar_66), target_posix, "0", self._to_posix_path(bash_bin, self_66)],
                env,
            )
            self.assertEqual(res_66.returncode, 0, res_66.stderr)

            # Inject a post-swap failure right where final sha256sum verification runs.
            failing_script = deploy_tpl.replace("/run/luchikey-frontend-acceleration.lock", lock_posix).replace(
                '(cd "$TARGET_ROOT/v${VERSION}" && sha256sum -c SHA256SUMS.txt)',
                "false",
            )
            self.assertIn("\nfalse\n", failing_script)
            failing_sh = root / "remote-deploy-fail.sh"
            failing_sh.write_text(failing_script, encoding="utf-8", newline="\n")

            tar_67, _ = self._make_release_tar(root, "1.0.67")
            self_67 = root / "self-67.sh"
            self_67.write_text("# dummy\n", encoding="utf-8", newline="\n")
            res_67 = self._run_bash_script(
                bash_bin,
                failing_sh,
                ["1.0.67", self._to_posix_path(bash_bin, tar_67), target_posix, "0", self._to_posix_path(bash_bin, self_67)],
                env,
            )
            self.assertNotEqual(res_67.returncode, 0)
            self.assertIn("restoring previous state", res_67.stderr)

            for name in ("logo.png", "index.html", "latest.json", "downloads.json"):
                self.assertEqual((target_root / name).read_bytes(), files_66[name])
            for name in ("index.html", "latest.json", "downloads.json"):
                self._assert_gz_matches(target_root / name, files_66[name])
            self.assertEqual(
                self._readlink(bash_bin, target_root, "LuchiKey-Switch-portable.zip", env),
                "v1.0.66/LuchiKey-Switch_1.0.66_x64-portable.zip",
            )
            self.assertFalse((target_root / "v1.0.67").exists())
            leftovers = [p.name for p in target_root.iterdir() if ".next." in p.name or ".rollback." in p.name or ".backup-" in p.name or ".staging-" in p.name]
            self.assertEqual(leftovers, [])

    def test_remote_deploy_first_release_failure_cleans_up_new_files_and_symlink(self) -> None:
        bash_bin = self._find_bash()
        ps1 = (SCRIPTS_DIR / "publish-static-release.ps1").read_text(encoding="utf-8")
        deploy_tpl = self._extract_here_string(ps1, "remoteScript")

        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            target_root = root / "webroot"
            target_root.mkdir()
            env, lock_posix = self._prepare_bash_env(root, bash_bin)
            target_posix = self._to_posix_path(bash_bin, target_root)

            failing_sh = root / "remote-deploy-fail.sh"
            failing_sh.write_text(
                deploy_tpl.replace("/run/luchikey-frontend-acceleration.lock", lock_posix).replace(
                    '(cd "$TARGET_ROOT/v${VERSION}" && sha256sum -c SHA256SUMS.txt)',
                    "false",
                ),
                encoding="utf-8",
                newline="\n",
            )
            tar_66, _ = self._make_release_tar(root, "1.0.66")
            self_66 = root / "self-66.sh"
            self_66.write_text("# dummy\n", encoding="utf-8", newline="\n")
            res = self._run_bash_script(
                bash_bin,
                failing_sh,
                ["1.0.66", self._to_posix_path(bash_bin, tar_66), target_posix, "0", self._to_posix_path(bash_bin, self_66)],
                env,
            )
            self.assertNotEqual(res.returncode, 0)
            self.assertEqual(list(target_root.iterdir()), [])

    def test_remote_deploy_rejects_mismatched_root_downloads_json(self) -> None:
        bash_bin = self._find_bash()
        ps1 = (SCRIPTS_DIR / "publish-static-release.ps1").read_text(encoding="utf-8")
        deploy_tpl = self._extract_here_string(ps1, "remoteScript")

        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            target_root = root / "webroot"
            target_root.mkdir()
            env, lock_posix = self._prepare_bash_env(root, bash_bin)

            deploy_sh = root / "remote-deploy.sh"
            deploy_sh.write_text(
                deploy_tpl.replace("/run/luchikey-frontend-acceleration.lock", lock_posix),
                encoding="utf-8",
                newline="\n",
            )
            tar_68, _ = self._make_release_tar(
                root,
                "1.0.68",
                root_downloads_override=b'{"version":"1.0.68","notes":"drift"}\n',
            )
            self_68 = root / "self-68.sh"
            self_68.write_text("# dummy\n", encoding="utf-8", newline="\n")
            res = self._run_bash_script(
                bash_bin,
                deploy_sh,
                ["1.0.68", self._to_posix_path(bash_bin, tar_68), self._to_posix_path(bash_bin, target_root), "0", self._to_posix_path(bash_bin, self_68)],
                env,
            )
            self.assertEqual(res.returncode, 18, f"stderr={res.stderr}")
            self.assertIn("root downloads.json differs", res.stderr)
            self.assertEqual(list(target_root.iterdir()), [])

    def test_remote_rollback_without_archived_downloads_json_removes_stale_root_downloads(self) -> None:
        import hashlib

        bash_bin = self._find_bash()
        ps1 = (SCRIPTS_DIR / "publish-static-release.ps1").read_text(encoding="utf-8")
        deploy_tpl = self._extract_here_string(ps1, "remoteScript")
        rollback_tpl = self._extract_here_string(ps1, "rollbackScript")

        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            target_root = root / "webroot"
            target_root.mkdir()
            env, lock_posix = self._prepare_bash_env(root, bash_bin)
            target_posix = self._to_posix_path(bash_bin, target_root)

            deploy_sh = root / "remote-deploy.sh"
            deploy_sh.write_text(
                deploy_tpl.replace("/run/luchikey-frontend-acceleration.lock", lock_posix),
                encoding="utf-8",
                newline="\n",
            )
            rollback_sh = root / "remote-rollback.sh"
            rollback_sh.write_text(
                rollback_tpl.replace("/run/luchikey-frontend-acceleration.lock", lock_posix),
                encoding="utf-8",
                newline="\n",
            )

            tar_67, _ = self._make_release_tar(root, "1.0.67")
            self_67 = root / "self-67.sh"
            self_67.write_text("# dummy\n", encoding="utf-8", newline="\n")
            res_67 = self._run_bash_script(
                bash_bin,
                deploy_sh,
                ["1.0.67", self._to_posix_path(bash_bin, tar_67), target_posix, "0", self._to_posix_path(bash_bin, self_67)],
                env,
            )
            self.assertEqual(res_67.returncode, 0, res_67.stderr)
            self.assertTrue((target_root / "downloads.json").is_file())
            self.assertTrue((target_root / "downloads.json.gz").is_file())

            # Create an older v1.0.5 archive without downloads.json.
            v5_dir = target_root / "v1.0.5"
            v5_dir.mkdir()
            v5_files = {
                "logo.png": b"PNG-1.0.5",
                "index.html": b"<html>v1.0.5</html>\n",
                "latest.json": b'{"version": "1.0.5", "platforms": {}}\n',
            }
            sum_lines = []
            for name, data in sorted(v5_files.items()):
                (v5_dir / name).write_bytes(data)
                if name != "logo.png":
                    sum_lines.append(f"{hashlib.sha256(data).hexdigest()}  {name}")
            (v5_dir / "SHA256SUMS.txt").write_bytes(("\n".join(sum_lines) + "\n").encode("utf-8"))

            self_rb = root / "self-rb.sh"
            self_rb.write_text("# dummy\n", encoding="utf-8", newline="\n")
            res_rb = self._run_bash_script(
                bash_bin,
                rollback_sh,
                ["1.0.5", target_posix, self._to_posix_path(bash_bin, self_rb)],
                env,
            )
            self.assertEqual(res_rb.returncode, 0, f"{res_rb.stdout}\n{res_rb.stderr}")
            self.assertIn("PUBLISH_ROLLBACK_REMOTE_OK version=1.0.5", res_rb.stdout)
            for name in ("logo.png", "index.html", "latest.json"):
                self.assertEqual((target_root / name).read_bytes(), v5_files[name])
            for name in ("index.html", "latest.json"):
                self._assert_gz_matches(target_root / name, v5_files[name])
            self.assertFalse((target_root / "downloads.json").exists())
            self.assertFalse((target_root / "downloads.json.gz").exists())


class CspInlineScriptHashTests(unittest.TestCase):
    def test_html_inline_scripts_match_tauri_csp_sha256(self) -> None:
        import hashlib
        import re

        repo_root = SCRIPTS_DIR.parent.parent
        tauri_conf = json.loads((repo_root / "src-tauri" / "tauri.conf.json").read_text(encoding="utf-8"))
        csp = str(tauri_conf["app"]["security"]["csp"])
        csp_hashes = set(re.findall(r"'sha256-([A-Za-z0-9+/=]+)'", csp))
        self.assertTrue(csp_hashes, "Expected at least one sha256 hash in tauri.conf.json CSP")

        for rel_path in ("src/index.html", "src/tray-panel.html"):
            html_text = (repo_root / rel_path).read_text(encoding="utf-8").replace("\r\n", "\n")
            inline_scripts = re.findall(r"<script(?![^>]*\bsrc=)[^>]*>(.*?)</script>", html_text, flags=re.DOTALL)
            self.assertTrue(inline_scripts, f"Expected inline script in {rel_path}")
            for script_body in inline_scripts:
                digest_b64 = base64.b64encode(hashlib.sha256(script_body.encode("utf-8")).digest()).decode("ascii")
                self.assertIn(
                    digest_b64,
                    csp_hashes,
                    f"{rel_path} inline script LF SHA-256 ({digest_b64}) missing from tauri.conf.json CSP",
                )


if __name__ == "__main__":
    unittest.main()
