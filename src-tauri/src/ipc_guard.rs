//! LuchiKey 版：只让应用自己的页面调用应用命令。
//!
//! 上游没有给应用命令写 ACL 清单（`build.rs` 只调 `tauri_build::build()`）。这种情况下 Tauri
//! 只按 capability 检查插件命令，`generate_handler!` 里的几百个应用命令对任何拿得到 IPC 的
//! 页面都开放；而 Tauri 会把 IPC 脚本注入每个 webview 的每个页面，远程网页也不例外。所以一旦
//! 在应用里打开远程网页（内置的中转站控制台），那个页面上的脚本就能调用全部应用命令：读写
//! 供应商（含 API Key）、改各工具的配置文件、装技能……
//!
//! 这里在应用命令分发之前统一检查来源，只放行应用自己的页面：`tauri://localhost`、
//! `http(s)://tauri.localhost`（Windows），开发模式下还有 `devUrl`。
//!
//! 判断以 webview 当前加载的页面地址为准，页面改不了它。IPC 请求里的 `Origin` 头只能用来
//! 收紧、不能用来放行：走自定义协议时它由 WebView 设置，但走 postMessage 通道时请求头是页面
//! 自己写的（`invoke(cmd, args, { headers })`），远程页面可以填上应用的地址冒充。
//!
//! 插件命令不经过这里，仍由 Tauri 按 capability 检查（`capabilities/*.json` 只给 `main`、
//! `tray-panel` 两个窗口授权）。

use tauri::ipc::Invoke;
use tauri::{Manager, Runtime, Url};

/// 被拒绝时返回给调用方的错误信息。
pub const DENIED_MESSAGE: &str = "command not allowed from this page";

/// 无论来源如何都不许调用应用命令的 webview：专门用来显示远程网页的窗口。
pub const UNTRUSTED_WEBVIEW_LABELS: &[&str] = &[crate::relay_console::CONSOLE_LABEL];

/// `tray-panel`（独立快速切换与用量弹窗）只允许调用其实际使用的最小只读/面板命令集，
/// 防止该 webview 被误用触发高危配置、认证、外链或导出命令。
pub const TRAY_PANEL_ALLOWED_COMMANDS: &[&str] = &[
    "tray_panel_state",
    "tray_panel_placement",
    "tray_panel_layout",
    "tray_panel_hide",
    "tray_panel_action",
    "tray_panel_retry_quota",
    "get_usage_first_date",
    "get_usage_summary",
    "get_usage_trends",
    "get_settings",
    "relay_account_status",
    "relay_dashboard",
    "relay_tray_subscriptions_summary",
];

/// 地址是不是应用自己的页面。
///
/// - `tauri://localhost`：macOS、Linux（以及通用）上的应用页面；
/// - `http(s)://tauri.localhost`：仅 Windows 上的应用页面（不带端口）；
/// - `dev_url`：开发模式下前端开发服务器的地址（同源即可），只在开发模式下传入。
pub fn is_app_origin(url: &Url, dev_url: Option<&Url>) -> bool {
    let host = url.host_str();
    match url.scheme() {
        "tauri" => host == Some("localhost") && url.port().is_none(),
        "http" | "https" => {
            let is_windows_tauri_origin =
                cfg!(windows) && host == Some("tauri.localhost") && url.port().is_none();
            is_windows_tauri_origin || dev_url.is_some_and(|dev| is_same_web_origin(url, dev))
        }
        _ => false,
    }
}

/// 两个 http(s) 地址同源（协议、主机、端口都相同；端口按协议的默认值补齐）。
fn is_same_web_origin(a: &Url, b: &Url) -> bool {
    let a = a.origin();
    a.is_tuple() && a == b.origin()
}

/// 请求里的 `Origin` 头（没有或解析不了时分别是 `None` / `Some(None)`）。只用来收紧判断。
fn origin_header<R: Runtime>(invoke: &Invoke<R>) -> Option<Option<Url>> {
    invoke.message.headers().get("Origin").map(|origin| {
        origin
            .to_str()
            .ok()
            .and_then(|value| Url::parse(value).ok())
    })
}

/// 这次调用来自应用自己的页面：webview 当前的页面是应用的；带了 `Origin` 头的话，它也必须是
/// 应用的（自定义协议通道上这个头反映发起调用的框架）。
pub fn is_trusted_invoke<R: Runtime>(invoke: &Invoke<R>) -> bool {
    let webview = invoke.message.webview_ref();
    if UNTRUSTED_WEBVIEW_LABELS.contains(&webview.label()) {
        return false;
    }
    if webview.label() == crate::tray_panel::PANEL_LABEL
        && !TRAY_PANEL_ALLOWED_COMMANDS.contains(&invoke.message.command())
    {
        return false;
    }
    let dev_url = if tauri::is_dev() {
        webview.config().build.dev_url.clone()
    } else {
        None
    };
    let page_is_app = webview
        .url()
        .is_ok_and(|page| is_app_origin(&page, dev_url.as_ref()));
    if !page_is_app {
        return false;
    }
    match origin_header(invoke) {
        None => true,
        Some(origin) => origin.is_some_and(|origin| is_app_origin(&origin, dev_url.as_ref())),
    }
}

/// 包一层 `generate_handler!` 生成的分发函数：不可信的调用直接拒绝（返回 `true` 表示已处理，
/// 不让 Tauri 再报「命令不存在」），其余照常分发。
pub fn guard<R, F>(handler: F) -> impl Fn(Invoke<R>) -> bool + Send + Sync + 'static
where
    R: Runtime,
    F: Fn(Invoke<R>) -> bool + Send + Sync + 'static,
{
    move |invoke: Invoke<R>| {
        if is_trusted_invoke(&invoke) {
            return handler(invoke);
        }
        let origin = invoke
            .message
            .webview_ref()
            .url()
            .map(|url| url.origin().ascii_serialization())
            .unwrap_or_else(|_| "<unknown>".to_string());
        log::warn!(
            "[ipc_guard] rejected command `{}` from webview `{}` (page {origin})",
            invoke.message.command(),
            invoke.message.webview_ref().label(),
        );
        invoke.resolver.reject(DENIED_MESSAGE);
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tauri::ipc::{CallbackFn, InvokeBody};
    use tauri::test::{get_ipc_response, mock_builder, mock_context, noop_assets, INVOKE_KEY};
    use tauri::webview::InvokeRequest;
    use tauri::{WebviewUrl, WebviewWindowBuilder};

    fn url(value: &str) -> Url {
        Url::parse(value).unwrap()
    }

    #[test]
    fn app_pages_are_trusted() {
        assert!(is_app_origin(&url("tauri://localhost"), None));
        assert!(is_app_origin(&url("tauri://localhost/index.html"), None));
        assert_eq!(
            is_app_origin(&url("http://tauri.localhost"), None),
            cfg!(windows)
        );
        assert_eq!(
            is_app_origin(&url("https://tauri.localhost/tray-panel.html"), None),
            cfg!(windows)
        );
    }

    #[test]
    fn remote_and_lookalike_pages_are_not_trusted() {
        for value in [
            "https://sub2api.luchikey.com",
            "https://sub2api.luchikey.com/keys",
            "http://tauri.localhost.evil.example",
            "http://evil.tauri.localhost",
            "http://tauri.localhost:8080",
            "tauri://evil",
            "http://localhost:3000",
            "file:///C:/Users/me/page.html",
            "data:text/html,hello",
            "about:blank",
            "ipc://localhost",
        ] {
            assert!(
                !is_app_origin(&url(value), None),
                "{value} must not be trusted"
            );
        }
    }

    #[test]
    fn dev_server_is_trusted_only_when_given_and_same_origin() {
        let dev = url("http://localhost:3000/");
        assert!(is_app_origin(&url("http://localhost:3000"), Some(&dev)));
        assert!(is_app_origin(
            &url("http://localhost:3000/settings"),
            Some(&dev)
        ));
        assert!(!is_app_origin(&url("http://localhost:3001"), Some(&dev)));
        assert!(!is_app_origin(&url("https://localhost:3000"), Some(&dev)));
        assert!(!is_app_origin(&url("http://127.0.0.1:3000"), Some(&dev)));
        assert!(!is_app_origin(
            &url("https://sub2api.luchikey.com"),
            Some(&dev)
        ));
    }

    /// 合并上游时最容易丢的是 `lib.rs` 里包在外面的这一层，丢了其余测试照样通过，所以直接查源码。
    #[test]
    fn lib_rs_keeps_the_guard_around_the_generated_handler() {
        let lib_rs = include_str!("lib.rs");
        assert!(
            lib_rs.contains(".invoke_handler(ipc_guard::guard(tauri::generate_handler!["),
            "lib.rs must register commands as \
             `.invoke_handler(ipc_guard::guard(tauri::generate_handler![...]))`",
        );
        assert_eq!(
            lib_rs.matches(".invoke_handler(").count(),
            1,
            "lib.rs must register its commands through exactly one guarded invoke_handler",
        );
    }

    #[tauri::command]
    fn ping() -> &'static str {
        "pong"
    }

    #[tauri::command]
    fn tray_panel_state() -> &'static str {
        "ok"
    }

    #[tauri::command]
    fn tray_panel_retry_quota() -> &'static str {
        "retry-ok"
    }

    #[tauri::command]
    fn relay_account_status() -> &'static str {
        "status-ok"
    }

    #[tauri::command]
    fn relay_dashboard() -> &'static str {
        "dashboard-ok"
    }

    #[tauri::command]
    fn relay_tray_subscriptions_summary() -> &'static str {
        "subs-ok"
    }

    #[tauri::command]
    fn relay_call() -> &'static str {
        "must-not-run"
    }

    fn request(cmd: &str, origin: Option<&str>, page_url: &str) -> InvokeRequest {
        let mut headers = tauri::http::HeaderMap::new();
        if let Some(origin) = origin {
            headers.insert("Origin", origin.parse().unwrap());
        }
        InvokeRequest {
            cmd: cmd.into(),
            callback: CallbackFn(0),
            error: CallbackFn(1),
            url: url(page_url),
            body: InvokeBody::Json(serde_json::json!({})),
            headers,
            invoke_key: INVOKE_KEY.to_string(),
        }
    }

    fn mock_app() -> tauri::App<tauri::test::MockRuntime> {
        mock_builder()
            .invoke_handler(guard(tauri::generate_handler![
                ping,
                tray_panel_state,
                tray_panel_retry_quota,
                relay_account_status,
                relay_dashboard,
                relay_tray_subscriptions_summary,
                relay_call,
            ]))
            .build(mock_context(noop_assets()))
            .unwrap()
    }

    fn call(
        webview: &tauri::WebviewWindow<tauri::test::MockRuntime>,
        origin: Option<&str>,
        page_url: &str,
    ) -> Result<String, String> {
        call_cmd(webview, "ping", origin, page_url)
    }

    fn call_cmd(
        webview: &tauri::WebviewWindow<tauri::test::MockRuntime>,
        cmd: &str,
        origin: Option<&str>,
        page_url: &str,
    ) -> Result<String, String> {
        get_ipc_response(webview, request(cmd, origin, page_url))
            .map(|body| body.deserialize::<String>().unwrap())
            .map_err(|error| error.as_str().unwrap_or_default().to_string())
    }

    const LOCAL_APP_URL: &str = if cfg!(windows) {
        "http://tauri.localhost"
    } else {
        "tauri://localhost"
    };

    #[test]
    fn app_page_can_call_commands() {
        let app = mock_app();
        let main = WebviewWindowBuilder::new(&app, "main", WebviewUrl::App("index.html".into()))
            .build()
            .unwrap();
        assert_eq!(
            call(&main, Some(LOCAL_APP_URL), LOCAL_APP_URL),
            Ok("pong".to_string())
        );
        // postMessage 通道没有 Origin 头：看 webview 当前的地址
        assert_eq!(call(&main, None, LOCAL_APP_URL), Ok("pong".to_string()));
        #[cfg(windows)]
        {
            assert_eq!(
                call(
                    &main,
                    Some("https://tauri.localhost"),
                    "https://tauri.localhost"
                ),
                Ok("pong".to_string())
            );
            // Tauri 2.11+（CVE-2026-42184 修复）在 Windows 下仅视 http(s)://tauri.localhost 为本地源
            assert!(call(&main, Some("tauri://localhost"), "tauri://localhost").is_err());
        }
        #[cfg(not(windows))]
        {
            assert!(call(
                &main,
                Some("http://tauri.localhost"),
                "http://tauri.localhost"
            )
            .is_err());
            assert!(call(
                &main,
                Some("https://tauri.localhost"),
                "https://tauri.localhost"
            )
            .is_err());
        }
    }

    #[test]
    fn remote_origin_is_rejected_even_in_the_main_window() {
        let app = mock_app();
        let main = WebviewWindowBuilder::new(&app, "main", WebviewUrl::App("index.html".into()))
            .build()
            .unwrap();
        // Tauri 2.11+ 框架层 ACL 会先拦截非本地 request.url
        assert!(call(
            &main,
            Some("https://sub2api.luchikey.com"),
            "https://sub2api.luchikey.com"
        )
        .is_err());
        assert_eq!(
            call(&main, Some("not a url"), LOCAL_APP_URL),
            Err(DENIED_MESSAGE.to_string())
        );
    }

    /// postMessage 通道上的请求头是页面自己写的（`invoke(cmd, args, { headers })`）：远程页面
    /// 冒充应用的 `Origin` 也不能放行。
    #[test]
    fn remote_page_cannot_borrow_the_app_origin() {
        let app = mock_app();
        let remote = WebviewWindowBuilder::new(
            &app,
            "some-remote-window",
            WebviewUrl::External(url("https://sub2api.luchikey.com/keys")),
        )
        .build()
        .unwrap();
        for forged in ["tauri://localhost", "http://tauri.localhost"] {
            assert!(
                call(&remote, Some(forged), "https://sub2api.luchikey.com/keys").is_err(),
                "forged Origin {forged} must not be trusted"
            );
        }
        // 纵深防御：即使 request.url 与 Origin 均伪造为 LOCAL_APP_URL，ipc_guard 仍按 webview 实际地址拒绝
        assert_eq!(
            call(&remote, Some(LOCAL_APP_URL), LOCAL_APP_URL),
            Err(DENIED_MESSAGE.to_string())
        );
    }

    #[test]
    fn remote_page_without_origin_header_is_rejected() {
        let app = mock_app();
        let remote = WebviewWindowBuilder::new(
            &app,
            "some-remote-window",
            WebviewUrl::External(url("https://sub2api.luchikey.com/keys")),
        )
        .build()
        .unwrap();
        assert!(call(&remote, None, "https://sub2api.luchikey.com/keys").is_err());
        assert_eq!(
            call(&remote, None, LOCAL_APP_URL),
            Err(DENIED_MESSAGE.to_string())
        );
    }

    #[test]
    fn console_window_is_rejected_even_with_an_app_origin() {
        let app = mock_app();
        let console = WebviewWindowBuilder::new(
            &app,
            crate::relay_console::CONSOLE_LABEL,
            WebviewUrl::App("index.html".into()),
        )
        .build()
        .unwrap();
        assert_eq!(
            call(&console, Some(LOCAL_APP_URL), LOCAL_APP_URL),
            Err(DENIED_MESSAGE.to_string())
        );
    }

    #[test]
    fn tray_panel_can_only_call_allowlisted_commands() {
        let app = mock_app();
        let tray_panel = WebviewWindowBuilder::new(
            &app,
            crate::tray_panel::PANEL_LABEL,
            WebviewUrl::App("tray-panel.html".into()),
        )
        .build()
        .unwrap();
        let tray_page = format!("{LOCAL_APP_URL}/tray-panel.html");
        for (cmd, expected) in [
            ("tray_panel_state", "ok"),
            ("tray_panel_retry_quota", "retry-ok"),
            ("relay_account_status", "status-ok"),
            ("relay_dashboard", "dashboard-ok"),
            ("relay_tray_subscriptions_summary", "subs-ok"),
        ] {
            assert_eq!(
                call_cmd(&tray_panel, cmd, Some(LOCAL_APP_URL), &tray_page),
                Ok(expected.to_string()),
                "allowlisted read-only command `{cmd}` must succeed from tray-panel"
            );
        }
        for rejected in ["ping", "relay_call"] {
            assert_eq!(
                call_cmd(&tray_panel, rejected, Some(LOCAL_APP_URL), &tray_page),
                Err(DENIED_MESSAGE.to_string()),
                "`{rejected}` must be rejected from tray-panel"
            );
        }
        for blocked in [
            "relay_call",
            "relay_open_console_external",
            "relay_open_shop_sso",
            "relay_open_studio",
            "relay_browser_auth_start",
            "relay_browser_auth_cancel",
            "export_config_to_file",
            "export_diagnostic_bundle",
            "copy_secret_to_clipboard",
            "open_cherry_studio_import",
            "cancel_active_tool_lifecycle",
        ] {
            assert!(
                !TRAY_PANEL_ALLOWED_COMMANDS.contains(&blocked),
                "{blocked} must not be allowed from tray-panel"
            );
        }
    }
}
