//! 控制台窗口的导航规则（纯函数，便于测试）。
//!
//! 控制台窗口没有地址栏，用户看不出自己在哪个网站上，所以窗口里只留中转站自己的页面和
//! 登录要经过的第三方登录页；别的网页交给系统浏览器打开。`luchikey://`、`ccswitch://`
//! 链接（控制台「导入」按钮生成的）不让 WebView 去找系统里注册的程序，直接交给本应用的
//! 导入流程。这里只决定去向，不是安全边界：控制台窗口里的页面本来就调不了应用命令（见
//! `ipc_guard`）。

use tauri::Url;

use crate::edition;

/// 中转站控制台的地址（和前端 `EDITION.consoleUrl` 一致）。
pub const CONSOLE_ORIGIN: &str = edition::HOME_URL;

/// 控制台里一个页面路径最长多少（防止把整段奇怪的内容当路径塞进来）。
const MAX_PATH_LEN: usize = 512;

/// 一次导航（或新窗口请求）该怎么处理。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NavigationAction {
    /// 留在控制台窗口里
    Stay,
    /// 本应用的深链接：交给导入流程
    Import,
    /// 用系统浏览器打开
    External,
    /// 不打开
    Block,
}

/// 窗口里留得住的网站：中转站自己的（含子域名），以及 GitHub、Google 的登录页。
fn is_console_host(host: &str) -> bool {
    let host = host.to_ascii_lowercase();
    let within = |domain: &str| host == domain || host.ends_with(&format!(".{domain}"));
    within("luchikey.com")
        || within("github.com")
        || within("google.com")
        || host == "accounts.youtube.com"
}

/// 这个地址在控制台窗口里该怎么处理。
pub fn classify(url: &Url) -> NavigationAction {
    let scheme = url.scheme();
    if edition::is_accepted_deeplink_scheme(scheme) {
        return NavigationAction::Import;
    }
    match scheme {
        "https" => match url.host_str() {
            Some(host) if url.port().is_none() && is_console_host(host) => NavigationAction::Stay,
            Some(_) => NavigationAction::External,
            None => NavigationAction::Block,
        },
        "http" if url.host_str().is_some() => NavigationAction::External,
        "mailto" => NavigationAction::External,
        "about" if url.as_str() == "about:blank" => NavigationAction::Stay,
        // 中转站页面自己生成的 blob（导出文件之类）
        "blob" => match url.origin() {
            url::Origin::Tuple(origin_scheme, host, port)
                if origin_scheme == "https"
                    && port == 443
                    && is_console_host(&host.to_string()) =>
            {
                NavigationAction::Stay
            }
            _ => NavigationAction::Block,
        },
        _ => NavigationAction::Block,
    }
}

/// 控制台里某个页面的完整地址。`path` 是站内路径（如 `/keys`，可带查询参数），不给或为空时
/// 打开首页。拒绝任何能把地址带出中转站的写法。
pub fn console_url(path: Option<&str>) -> Result<Url, String> {
    let base = Url::parse(CONSOLE_ORIGIN).map_err(|e| format!("invalid console origin: {e}"))?;
    let path = path.unwrap_or_default();
    if path.trim().is_empty() {
        return Ok(base);
    }
    let invalid = || format!("invalid console path: {path}");
    if path.len() > MAX_PATH_LEN
        || !path.starts_with('/')
        || path.starts_with("//")
        || path.contains('\\')
        || path.chars().any(char::is_control)
    {
        return Err(invalid());
    }
    let url = base.join(path).map_err(|_| invalid())?;
    if url.origin() != base.origin() {
        return Err(invalid());
    }
    Ok(url)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn classify_str(value: &str) -> NavigationAction {
        classify(&Url::parse(value).unwrap())
    }

    #[test]
    fn relay_pages_stay_in_the_window() {
        for value in [
            "https://sub2api.luchikey.com",
            "https://sub2api.luchikey.com/keys?page=2",
            "https://SUB2API.LUCHIKEY.COM/dashboard",
            "https://luchikey.com/recharge",
            "https://image.luchikey.com/",
        ] {
            assert_eq!(classify_str(value), NavigationAction::Stay, "{value}");
        }
    }

    #[test]
    fn sign_in_pages_stay_in_the_window() {
        for value in [
            "https://github.com/login/oauth/authorize?client_id=x",
            "https://github.com/sessions/two-factor",
            "https://accounts.google.com/o/oauth2/v2/auth?client_id=x",
            "https://www.google.com/accounts/SetSID",
            "https://accounts.youtube.com/accounts/SetSID",
        ] {
            assert_eq!(classify_str(value), NavigationAction::Stay, "{value}");
        }
    }

    #[test]
    fn deeplinks_go_to_the_import_flow() {
        for value in [
            "luchikey://v1/import?resource=provider&app=claude",
            "ccswitch://v1/import?resource=provider&app=codex",
            "CCSWITCH://v1/import?resource=provider&app=gemini",
        ] {
            assert_eq!(classify_str(value), NavigationAction::Import, "{value}");
        }
    }

    #[test]
    fn other_websites_open_in_the_browser() {
        for value in [
            "https://example.com/pay",
            "https://luchikey.com.evil.example/",
            "https://evilluchikey.com/",
            "https://notgithub.com/login",
            "http://sub2api.luchikey.com/keys",
            "mailto:support@example.com",
        ] {
            assert_eq!(classify_str(value), NavigationAction::External, "{value}");
        }
    }

    #[test]
    fn non_default_ports_leave_the_window() {
        assert_eq!(
            classify_str("https://sub2api.luchikey.com:8443/"),
            NavigationAction::External
        );
    }

    #[test]
    fn local_and_script_urls_are_blocked() {
        for value in [
            "javascript:alert(1)",
            "data:text/html,hi",
            "file:///C:/Windows/win.ini",
            "tauri://localhost/index.html",
            "asset://localhost/x",
            "ms-settings:privacy",
            "about:srcdoc",
            "blob:https://example.com/0f1e",
        ] {
            assert_eq!(classify_str(value), NavigationAction::Block, "{value}");
        }
    }

    #[test]
    fn relay_blobs_stay() {
        assert_eq!(
            classify_str("blob:https://sub2api.luchikey.com/1b2c3d"),
            NavigationAction::Stay
        );
    }

    #[test]
    fn console_url_defaults_to_the_home_page() {
        assert_eq!(console_url(None).unwrap().as_str(), "https://sub2api.luchikey.com/");
        assert_eq!(
            console_url(Some("  ")).unwrap().as_str(),
            "https://sub2api.luchikey.com/"
        );
    }

    #[test]
    fn console_url_accepts_site_paths() {
        assert_eq!(
            console_url(Some("/keys")).unwrap().as_str(),
            "https://sub2api.luchikey.com/keys"
        );
        assert_eq!(
            console_url(Some("/usage?range=7d")).unwrap().as_str(),
            "https://sub2api.luchikey.com/usage?range=7d"
        );
    }

    #[test]
    fn console_url_rejects_paths_that_leave_the_site() {
        for value in [
            "keys",
            "//evil.example/keys",
            "/\\evil.example",
            "https://evil.example/",
            "/keys\n",
            "javascript:alert(1)",
        ] {
            assert!(console_url(Some(value)).is_err(), "{value:?} must be rejected");
        }
        let long = format!("/{}", "a".repeat(MAX_PATH_LEN));
        assert!(console_url(Some(&long)).is_err());
    }
}
