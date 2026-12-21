fn main() {
    tauri_build::build();

    // Windows: Embed Common Controls v6 manifest for test binaries
    //
    // When running `cargo test`, the generated test executables don't include
    // the standard Tauri application manifest. Without Common Controls v6,
    // `tauri::test` calls fail with STATUS_ENTRYPOINT_NOT_FOUND.
    //
    // This workaround:
    // 1. Declares the Common Controls v6 dependency via /MANIFESTDEPENDENCY and
    //    embeds it into test binaries via /MANIFEST:EMBED.
    // 2. Uses /MANIFEST:NO for the main binary to avoid duplicate resources
    //    (Tauri already embeds the app manifest via tauri-winres).
    //    Unlike /MANIFESTINPUT, /MANIFESTDEPENDENCY + /MANIFEST:NO is accepted by
    //    both MSVC link.exe and LLVM rust-lld.exe.
    #[cfg(target_os = "windows")]
    {
        if std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc") {
            println!(
                "cargo:rustc-link-arg=/MANIFESTDEPENDENCY:type='win32' name='Microsoft.Windows.Common-Controls' version='6.0.0.0' processorArchitecture='*' publicKeyToken='6595b64144ccf1df' language='*'"
            );
            println!("cargo:rustc-link-arg=/MANIFEST:EMBED");
            // Avoid duplicate manifest resources in binary builds.
            println!("cargo:rustc-link-arg-bins=/MANIFEST:NO");
        }
    }
}
