//! 控制台窗口的导航规则（纯函数，便于测试）。
//!
//! 控制台窗口没有地址栏和返回按钮，用户看不出自己在哪个网站上，所以窗口里只放控制台本身
//! （`sub2api.luchikey.com`）和 GitHub、Google 登录要经过的页面；商店、图片站等其他网站交给
//! 系统浏览器打开。`luchikey://`、`ccswitch://` 链接（控制台「导入」按钮生成的）不让 WebView
//! 去找系统里注册的程序，直接交给本应用的导入流程。这里只决定去向，不是安全边界：控制台
//! 窗口里的页面本来就调不了应用命令（见 `ipc_guard`）。

use tauri::Url;

use crate::edition;

/// 中转站控制台的默认地址（和前端 `EDITION.consoleUrl` 一致）。
pub const CONSOLE_ORIGIN: &str = edition::HOME_URL;

/// 是否是受信任的中转站控制台 origin（主域 `.com` 或国内直连备用 `.cn`）。
fn is_allowed_console_origin(origin: &url::Origin) -> bool {
    edition::HOME_URLS
        .iter()
        .any(|candidate| Url::parse(candidate).is_ok_and(|console| *origin == console.origin()))
}

/// 控制台里一个页面路径最长多少（防止把整段奇怪的内容当路径塞进来）。
const MAX_PATH_LEN: usize = 512;

/// 控制台「使用密钥」里别的客户端的导入链接：交给系统，由装了的客户端接收。
const CLIENT_SCHEMES: &[&str] = &["cherrystudio"];

/// 是否是允许由控制台页面触发的外部客户端协议（调用侧仍须校验当前页位于控制台源站）。
pub(crate) fn is_client_scheme(url: &Url) -> bool {
    CLIENT_SCHEMES.contains(&url.scheme())
}

/// 一次导航（或新窗口请求）该怎么处理。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NavigationAction {
    /// 留在控制台窗口里
    Stay,
    /// 本应用的深链接：交给导入流程
    Import,
    /// 交给系统打开（网页用默认浏览器，客户端链接用对应的程序）
    External,
    /// 不打开
    Block,
}

/// 是不是控制台本身（同源：https、默认端口、主域或 `.cn` 备用主机名）。
fn is_console_page(url: &Url) -> bool {
    is_allowed_console_origin(&url.origin())
}

/// 控制台当前顶层页面是否仍位于本控制台站点源站。
pub(crate) fn is_console_origin(url: &Url) -> bool {
    url.scheme() == "https" && is_console_page(url)
}

fn path_matches_prefix(path: &str, prefix: &str) -> bool {
    path == prefix
        || path
            .strip_prefix(prefix)
            .is_some_and(|rest| rest.starts_with('/'))
}

/// GitHub、Google 登录（整页跳转）要经过的精确主机名 + OAuth/登录路径前缀
/// （避免把 `github.com/<user>/<repo>`、`www.google.com/search` 等任意页面留在无地址栏控制台窗口内）。
fn is_sign_in_page(url: &Url) -> bool {
    let Some(host) = url.host_str() else {
        return false;
    };
    let path = url.path();
    match host.to_ascii_lowercase().as_str() {
        "github.com" => [
            "/login",
            "/session",
            "/sessions",
            "/u2f",
            "/password_reset",
        ]
        .iter()
        .any(|prefix| path_matches_prefix(path, prefix)),
        "accounts.google.com" => [
            "/o/oauth2",
            "/signin",
            "/v3/signin",
            "/ServiceLogin",
            "/AccountChooser",
            "/CheckCookie",
            "/SignOutOptions",
            "/Logout",
            "/accounts",
            "/InteractiveLogin",
            "/gsi",
        ]
        .iter()
        .any(|prefix| path_matches_prefix(path, prefix)),
        "www.google.com" | "accounts.youtube.com" => path_matches_prefix(path, "/accounts"),
        _ => false,
    }
}

/// 页面在控制台窗口里要跳转到这个地址时怎么处理。
pub fn classify(url: &Url) -> NavigationAction {
    let scheme = url.scheme();
    if edition::is_accepted_deeplink_scheme(scheme) {
        return NavigationAction::Import;
    }
    if is_client_scheme(url) {
        return NavigationAction::External;
    }
    match scheme {
        "https" | "http" if !url.username().is_empty() || url.password().is_some() => {
            NavigationAction::Block
        }
        "https" if is_console_page(url) => NavigationAction::Stay,
        "https" => match url.host_str() {
            Some(_) if url.port().is_none() && is_sign_in_page(url) => NavigationAction::Stay,
            Some(_) => NavigationAction::External,
            None => NavigationAction::Block,
        },
        "http" if url.host_str().is_some() => NavigationAction::External,
        "mailto" => NavigationAction::External,
        "about" if url.as_str() == "about:blank" => NavigationAction::Stay,
        // 控制台页面自己生成的 blob（导出文件之类）：blob 地址的来源就是生成它的页面
        "blob" => match url.origin() {
            origin @ url::Origin::Tuple(..) if is_allowed_console_origin(&origin) => {
                NavigationAction::Stay
            }
            _ => NavigationAction::Block,
        },
        _ => NavigationAction::Block,
    }
}

/// 控制台里只读、和登录无关、本来就是「另开一页对照着看」的页面：API 文档、服务条款和隐私
/// 政策。教程、模型广场虽然不登录也能看，但它们同时是登录后的站内页面（登录后带分组价格、
/// 自己的 Key），所以不算：交给没登录的浏览器看到的是匿名版，站点要求登录时是登录页。
const READING_PAGES: &[&str] = &["/api-docs", "/legal"];

/// 是不是上面那些页面（它本身或它下面的路径）。
fn is_reading_page(url: &Url) -> bool {
    let path = url.path();
    READING_PAGES.iter().any(|page| {
        path.strip_prefix(*page)
            .is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
    })
}

/// 页面要开新窗口（`target="_blank"`、`window.open`、Ctrl / Shift / 中键点链接）时怎么处理。
/// 这个窗口从不开第二个 WebView，所以只有两个去处：
///
/// - 别的网站，以及控制台里的文档类页面（[`READING_PAGES`]）：交给系统浏览器。窗口没有返回
///   键，在本窗口里打开的话用户就回不到刚才那一页了（登录页上点开服务条款，登录表单就没
///   了）；这些页面不用登录，放到浏览器里看正合适。
/// - 控制台其余的页面（付款流程用 `window.open` 开的那一步、要登录才能看的页面）：在本窗口
///   里打开。用户是在这个窗口里登录的，系统浏览器里没有这份登录，交过去只会看到登录页。
///
/// GitHub、Google 的登录是整页跳转，不会走新窗口；新窗口里的这两个网站只是普通链接，也交给
/// 系统浏览器。
pub fn classify_new_window(url: &Url) -> NavigationAction {
    match classify(url) {
        NavigationAction::Stay if url.scheme() == "https" && is_console_page(url) => {
            if is_reading_page(url) {
                NavigationAction::External
            } else {
                NavigationAction::Stay
            }
        }
        NavigationAction::Stay if url.scheme() == "https" => NavigationAction::External,
        NavigationAction::Stay => NavigationAction::Block,
        other => other,
    }
}

/// 控制台里某个页面的完整地址。`path` 是站内路径（如 `/keys`），可指定 `.com` 或 `.cn` origin。
pub fn console_url_for_origin(origin: &str, path: Option<&str>) -> Result<Url, String> {
    let base = Url::parse(origin).map_err(|e| format!("invalid console origin: {e}"))?;
    if !is_allowed_console_origin(&base.origin()) || base.scheme() != "https" {
        return Err(format!("untrusted console origin: {origin}"));
    }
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

/// 控制台里某个页面的完整地址。`path` 是站内路径（如 `/keys`，可带查询参数），不给或为空时
/// 打开首页。拒绝任何能把地址带出中转站的写法。
#[allow(dead_code)]
pub fn console_url(path: Option<&str>) -> Result<Url, String> {
    console_url_for_origin(CONSOLE_ORIGIN, path)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn classify_str(value: &str) -> NavigationAction {
        classify(&Url::parse(value).unwrap())
    }

    #[test]
    fn console_pages_stay_in_the_window() {
        for value in [
            "https://sub2api.luchi.cc",
            "https://sub2api.luchi.cc/keys?page=2",
            "https://sub2api.luchikey.com",
            "https://sub2api.luchikey.com/keys?page=2",
            "https://SUB2API.LUCHIKEY.COM/dashboard",
            "https://sub2api.luchikey.com/auth/oauth/callback#access_token=x",
        ] {
            assert_eq!(classify_str(value), NavigationAction::Stay, "{value}");
        }
    }

    #[test]
    fn other_luchikey_sites_open_in_the_browser() {
        // 控制台窗口没有地址栏和返回按钮：商店、图片站、充值站在浏览器里开，窗口只放控制台
        for value in [
            "https://luchi.cc/recharge",
            "https://image.luchi.cc/?handoff=abc",
            "https://shop.luchi.cc/",
            "https://static.luchi.cc/releases/x/app.js",
            "https://luchikey.com/recharge",
            "https://image.luchikey.com/?handoff=abc",
            "https://shop.luchikey.com/",
            "https://static.luchikey.com/releases/x/app.js",
        ] {
            assert_eq!(classify_str(value), NavigationAction::External, "{value}");
        }
    }

    #[test]
    fn known_client_links_go_to_the_system() {
        // 控制台「使用密钥」里的「导入到 Cherry Studio」
        assert_eq!(
            classify_str("cherrystudio://providers/api-keys?v=1&data=abc"),
            NavigationAction::External
        );
    }

    #[test]
    fn new_windows_send_documents_to_the_browser_and_keep_the_rest() {
        let decide = |value: &str| classify_new_window(&Url::parse(value).unwrap());
        // 文档、服务条款这些「另开一页看」的公开页面去浏览器：窗口没有返回键，原地打开就回不来了
        for value in [
            "https://sub2api.luchikey.com/api-docs",
            "https://sub2api.luchikey.com/api-docs/",
            "https://sub2api.luchikey.com/api-docs/chat?lang=zh#top",
            "https://sub2api.luchikey.com/legal/terms",
            "https://sub2api.luchikey.com/legal/privacy",
        ] {
            assert_eq!(decide(value), NavigationAction::External, "{value}");
        }
        // 其余的留在窗口里：付款流程开的那一步、要登录才能看的页面（浏览器里没有这份登录）
        for value in [
            "https://sub2api.luchikey.com/payment/stripe?order_id=7&resume_token=x",
            "https://sub2api.luchikey.com/payment/result?out_trade_no=1",
            "https://sub2api.luchikey.com/keys",
            // 不登录也能看、但登录后内容不一样的页面：留在登录着的这个窗口里
            "https://sub2api.luchikey.com/model-plaza?embedded=1",
            "https://sub2api.luchikey.com/tutorial/claude-code",
            "https://sub2api.luchikey.com/key-usage",
            "https://sub2api.luchikey.com/monitor",
            "https://sub2api.luchikey.com/admin/upstream-channels",
            "https://sub2api.luchikey.com/",
            // 只是名字像文档页
            "https://sub2api.luchikey.com/api-docs-internal",
            "https://sub2api.luchikey.com/legalese",
            "https://sub2api.luchikey.com/keys/legal/terms",
        ] {
            assert_eq!(decide(value), NavigationAction::Stay, "{value}");
        }
        // 新窗口里打开的 GitHub、Google 页面不是登录流程（登录是整页跳转），交给浏览器
        assert_eq!(
            decide("https://github.com/luchikey"),
            NavigationAction::External
        );
        assert_eq!(
            decide("https://accounts.google.com/"),
            NavigationAction::External
        );
        assert_eq!(
            decide("https://pay.example.com/order/1"),
            NavigationAction::External
        );
        assert_eq!(
            decide("https://image.luchikey.com/?handoff=abc"),
            NavigationAction::External
        );
        assert_eq!(
            decide("luchikey://v1/import?resource=provider"),
            NavigationAction::Import
        );
        assert_eq!(decide("javascript:alert(1)"), NavigationAction::Block);
        assert_eq!(decide("about:blank"), NavigationAction::Block);
    }

    #[test]
    fn sign_in_pages_stay_in_the_window() {
        for value in [
            "https://github.com/login",
            "https://github.com/login/oauth/authorize?client_id=x",
            "https://github.com/session",
            "https://github.com/sessions/two-factor",
            "https://accounts.google.com/o/oauth2/v2/auth?client_id=x",
            "https://accounts.google.com/v3/signin/identifier",
            "https://www.google.com/accounts/SetSID",
            "https://accounts.youtube.com/accounts/SetSID",
        ] {
            assert_eq!(classify_str(value), NavigationAction::Stay, "{value}");
        }
        // 非 OAuth 路径（如仓库主页、搜索页、根路径）一律交给外部浏览器，不留在无地址栏控制台窗口
        for external in [
            "https://github.com/luchikey/luchikey-switch",
            "https://github.com/login-evil",
            "https://github.com/settings/tokens",
            "https://www.google.com/search?q=luchikey",
            "https://www.google.com/",
            "https://accounts.youtube.com/",
            "https://accounts.google.com/evil",
        ] {
            assert_eq!(
                classify_str(external),
                NavigationAction::External,
                "{external}"
            );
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
        assert_eq!(
            classify_str("https://github.com:8443/login"),
            NavigationAction::External
        );
    }

    #[test]
    fn embedded_credentials_are_blocked() {
        for value in [
            "https://user:pass@sub2api.luchikey.com/",
            "https://evil@github.com/login",
            "http://user:pass@example.com/",
        ] {
            assert_eq!(classify_str(value), NavigationAction::Block, "{value}");
            assert_eq!(
                classify_new_window(&Url::parse(value).unwrap()),
                NavigationAction::Block,
                "{value}"
            );
        }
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
    fn console_blobs_stay() {
        assert_eq!(
            classify_str("blob:https://sub2api.luchikey.com/1b2c3d"),
            NavigationAction::Stay
        );
        assert_eq!(
            classify_str("blob:https://image.luchikey.com/1b2c3d"),
            NavigationAction::Block
        );
    }

    #[test]
    fn console_url_defaults_to_the_home_page() {
        assert_eq!(
            console_url(None).unwrap().as_str(),
            "https://sub2api.luchi.cc/"
        );
        assert_eq!(
            console_url(Some("  ")).unwrap().as_str(),
            "https://sub2api.luchi.cc/"
        );
    }

    #[test]
    fn console_url_accepts_site_paths() {
        assert_eq!(
            console_url(Some("/keys")).unwrap().as_str(),
            "https://sub2api.luchi.cc/keys"
        );
        assert_eq!(
            console_url(Some("/usage?range=7d")).unwrap().as_str(),
            "https://sub2api.luchi.cc/usage?range=7d"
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
            assert!(
                console_url(Some(value)).is_err(),
                "{value:?} must be rejected"
            );
        }
        let long = format!("/{}", "a".repeat(MAX_PATH_LEN));
        assert!(console_url(Some(&long)).is_err());
    }

    #[test]
    fn allows_cn_mirror_console_origin_and_blobs() {
        assert_eq!(
            classify(&Url::parse("https://sub2api.luchikey.cn/keys").unwrap()),
            NavigationAction::Stay
        );
        assert_eq!(
            classify(&Url::parse("blob:https://sub2api.luchikey.cn/abc-123").unwrap()),
            NavigationAction::Stay
        );
        assert_eq!(
            classify_new_window(&Url::parse("https://sub2api.luchikey.cn/api-docs").unwrap()),
            NavigationAction::External
        );
        assert_eq!(
            classify(&Url::parse("https://sub2api.luchikey.cn.evil.example/").unwrap()),
            NavigationAction::External
        );
        assert_eq!(
            classify(&Url::parse("http://sub2api.luchikey.cn/keys").unwrap()),
            NavigationAction::External
        );
        assert_eq!(
            console_url_for_origin("https://sub2api.luchikey.cn", Some("/keys"))
                .unwrap()
                .as_str(),
            "https://sub2api.luchikey.cn/keys"
        );
        assert!(console_url_for_origin("https://evil.example", Some("/keys")).is_err());
    }
}
