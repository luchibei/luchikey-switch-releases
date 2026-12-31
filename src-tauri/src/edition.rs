//! LuchiKey 版的品牌常量与默认值。
//!
//! 本应用基于开源项目 CC Switch（MIT License，Copyright (c) 2025 Jason Young）。相对上游的
//! 差异尽量集中在这里和前端的 `src/config/edition.ts`，合并上游新版本时主要核对用到这些
//! 常量的地方。文案里的应用名、数据目录名由 `luchikey/rebrand.mjs` 统一改写，不在这里。

/// 深链接协议名：`luchikey://v1/import?...`，参数格式和上游的 `ccswitch://` 完全相同，
/// 中转站控制台的「导入」按钮只需要换协议名。
pub const DEEPLINK_SCHEME: &str = "luchikey";

/// 能解析并在系统里注册的深链接协议名（与 `tauri.conf.json` 的 `plugins.deep-link.desktop.schemes`
/// 保持一致，[`DEEPLINK_SCHEME`] 排第一）。同时注册 `ccswitch://` 以便第三方中转站的
/// 「导入到 CC Switch」按钮直接唤起本应用；浏览器认证回调与 MCP OAuth 授权仍严格限定仅
/// 接受 [`DEEPLINK_SCHEME`]。
pub const ACCEPTED_DEEPLINK_SCHEMES: &[&str] = &[DEEPLINK_SCHEME, "ccswitch"];

/// 中转站主站官网（托盘菜单、关于页的入口）。
pub const HOME_URL: &str = "https://luchikeyai.com";
/// 独立备用官网（上海 / 全国直连备用）。
pub const HOME_CC_URL: &str = "https://sub2api.luchi.cc";
/// 中性前缀备用官网（上海 / 高敏地区免代理直连）。
pub const HOME_ORG_URL: &str = "https://app.luchikey.org";
/// 国内免代理直连备用官网。
pub const HOME_CN_URL: &str = "https://sub2api.luchikey.cn";
/// 海外/兜底备用官网。
pub const HOME_FALLBACK_URL: &str = "https://sub2api.luchikey.com";
/// 允许作为控制台/账号通信目标的所有官方域名（主域优先）。
pub const HOME_URLS: &[&str] = &[
    HOME_URL,
    HOME_CC_URL,
    HOME_ORG_URL,
    HOME_CN_URL,
    HOME_FALLBACK_URL,
];

/// 在线生图 / 对话工作室地址（一键带登录进入用，见 `relay_account::studio`）。
pub const IMAGE_STUDIO_URL: &str = "https://image.luchi.cc";
pub const CHAT_STUDIO_URL: &str = "https://chat.luchi.cc";

/// 新版本的获取入口（应用无法自更新或便携版手动升级时的静态下载页，与前端 `EDITION.downloadUrl` 一致）。
pub const DOWNLOAD_URL: &str = "https://static.luchikey.com/luchikey-switch/";

/// 应用内自动更新。已指向 LuchiKey 自建静态更新源 `https://static.luchikey.com/luchikey-switch/latest.json`（优先 `static.luchikey.com`，备用 `static.luchi.cc` 等）
/// 并配置专属 Ed25519 公钥，因此启用应用内检查与更新安装，不走上游发布通道。
pub const SELF_UPDATE_ENABLED: bool = true;

/// WebDAV / S3 同步默认的远端目录。上游用 `cc-switch-sync`：同一个网盘账号里两个应用用
/// 同一个目录的话，会互相覆盖对方的数据库快照。用户可以在设置里改。
pub const DEFAULT_SYNC_REMOTE_ROOT: &str = "luchikey-switch-sync";

/// 中转站控制台给过用户的 Codex provider id：一键配置脚本写 `OpenAI`（注意大小写，内置的
/// 官方 provider 是小写的 `openai`），旧版导入链接写 `sub2api`，教程里的并存方案写
/// `luchikey`。这些 id 下的历史会话要并入本应用统一使用的 `custom` 组，否则切换之后新版
/// Codex 会把它们当成另一家的会话锁成只读。
pub const RELAY_CODEX_HISTORY_PROVIDER_IDS: &[&str] = &["OpenAI", "sub2api", "luchikey"];

/// 链接是不是本应用能处理的深链接（只看协议名，大小写不敏感）。
pub fn is_deeplink_url(url: &str) -> bool {
    deeplink_scheme_of(url).is_some()
}

/// 链接的协议名，属于 [`ACCEPTED_DEEPLINK_SCHEMES`] 时返回规范写法。
pub fn deeplink_scheme_of(url: &str) -> Option<&'static str> {
    let (scheme, rest) = url.split_once(':')?;
    if !rest.starts_with("//") {
        return None;
    }
    ACCEPTED_DEEPLINK_SCHEMES
        .iter()
        .copied()
        .find(|accepted| accepted.eq_ignore_ascii_case(scheme))
}

/// 协议名是不是能接受的深链接协议（`url::Url::scheme()` 已经是小写）。
pub fn is_accepted_deeplink_scheme(scheme: &str) -> bool {
    ACCEPTED_DEEPLINK_SCHEMES
        .iter()
        .any(|accepted| accepted.eq_ignore_ascii_case(scheme))
}

const OFFICIAL_SITE_DOMAINS: &[&str] = &[
    "luchikeyai.com",
    "luchi.cc",
    "luchikey.org",
    "luchikey.cn",
    "luchikey.com",
];

pub(crate) fn resolve_luchikey_domain(relay_host_or_url: Option<&str>) -> Option<&'static str> {
    let raw = relay_host_or_url.map(str::trim).filter(|s| !s.is_empty())?;
    let host = if raw.contains("://") {
        match url::Url::parse(raw) {
            Ok(parsed) => match parsed.host_str() {
                Some(h) => h.to_ascii_lowercase(),
                None => return Some("luchikeyai.com"),
            },
            Err(_) => return Some("luchikeyai.com"),
        }
    } else {
        raw.split('/')
            .next()
            .unwrap_or("")
            .split(':')
            .next()
            .unwrap_or("")
            .to_ascii_lowercase()
    };
    let normalized = host.trim_end_matches('.');
    if normalized == "luchikeyai.com" || normalized.ends_with(".luchikeyai.com") {
        Some("luchikeyai.com")
    } else if normalized == "luchi.cc" || normalized.ends_with(".luchi.cc") {
        Some("luchi.cc")
    } else if normalized == "luchikey.org" || normalized.ends_with(".luchikey.org") {
        Some("luchikey.org")
    } else if normalized == "luchikey.cn" || normalized.ends_with(".luchikey.cn") {
        Some("luchikey.cn")
    } else if normalized == "luchikey.com" || normalized.ends_with(".luchikey.com") {
        Some("luchikey.com")
    } else {
        Some("luchikeyai.com")
    }
}

/// 根据当前网关主机名/URL 判定是否应映射到 `.cn` 镜像域。
pub fn is_cn_relay_host(relay_host_or_url: Option<&str>) -> bool {
    resolve_luchikey_domain(relay_host_or_url) == Some("luchikey.cn")
}

pub(crate) fn classify_luchikey_role(host: &str) -> Option<&'static str> {
    match host {
        "luchikeyai.com" | "www.luchikeyai.com" => return Some("sub2api"),
        "app.luchikey.org" => return Some("sub2api"),
        "home.luchikey.org" | "shop.luchikey.org" => return Some("shop"),
        "my.luchikey.org" | "luchikey.org" => return Some("apex"),
        "go.luchikey.org" | "pay.luchikey.org" => return Some("pay"),
        _ => {}
    }
    let source_domain = OFFICIAL_SITE_DOMAINS
        .iter()
        .copied()
        .find(|d| host == *d || host.ends_with(&format!(".{d}")))?;
    if host == source_domain || host == format!("www.{source_domain}") {
        return Some("apex");
    }
    match host.strip_suffix(&format!(".{source_domain}"))? {
        "sub2api" => Some("sub2api"),
        "shop" => Some("shop"),
        "static" => Some("static"),
        "pay" => Some("pay"),
        "image" => Some("image"),
        "chat" => Some("chat"),
        _ => None,
    }
}

fn host_for_role(role: &str, target_domain: &str, path: &str) -> String {
    if target_domain == "luchikeyai.com" {
        return match role {
            "sub2api" if path.starts_with("/luchikey-switch") => "static.luchikey.com".to_string(),
            "sub2api" => "luchikeyai.com".to_string(),
            "static" => "static.luchikey.com".to_string(),
            "shop" => "home.luchikey.org".to_string(),
            "pay" => "go.luchikey.org".to_string(),
            "image" => "image.luchi.cc".to_string(),
            "chat" => "chat.luchi.cc".to_string(),
            _ => "my.luchikey.org".to_string(),
        };
    }
    if target_domain == "luchikey.org" {
        return match role {
            "sub2api" => "app.luchikey.org".to_string(),
            "shop" => "home.luchikey.org".to_string(),
            "static" => "app.luchikey.org".to_string(),
            "pay" => "go.luchikey.org".to_string(),
            "image" => "image.luchi.cc".to_string(),
            "chat" => "chat.luchi.cc".to_string(),
            _ => "my.luchikey.org".to_string(),
        };
    }
    if role == "sub2api" && path.starts_with("/luchikey-switch") {
        return format!("static.{target_domain}");
    }
    if role == "apex" {
        return target_domain.to_string();
    }
    format!("{role}.{target_domain}")
}

/// 将官方站点 URL 按当前网关域名映射到同主域（`luchi.cc` / `luchikey.org` / `luchikey.cn` / `luchikey.com`；`None` 或空串原样返回）。
pub fn map_url_for_host(url: &str, relay_host_or_url: Option<&str>) -> String {
    let Some(target_domain) = resolve_luchikey_domain(relay_host_or_url) else {
        return url.to_string();
    };
    let Ok(mut parsed) = url::Url::parse(url) else {
        return url.to_string();
    };
    let Some(host) = parsed.host_str().map(str::to_ascii_lowercase) else {
        return url.to_string();
    };
    if let Some(role) = classify_luchikey_role(&host) {
        let target_host = host_for_role(role, target_domain, parsed.path());
        if target_host != host && parsed.set_host(Some(&target_host)).is_ok() {
            let mapped = parsed.to_string();
            if !url.ends_with('/') && mapped.ends_with('/') {
                return mapped.trim_end_matches('/').to_string();
            }
            return mapped;
        }
    }
    url.to_string()
}

/// 按当前网关主机名/URL 返回生图或对话工作室 URL（默认 `.com`）。
pub fn studio_url_for_host(is_image: bool, relay_host_or_url: Option<&str>) -> String {
    let base = if is_image {
        IMAGE_STUDIO_URL
    } else {
        CHAT_STUDIO_URL
    };
    map_url_for_host(base, relay_host_or_url)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn own_scheme_is_listed_first_and_accepted() {
        assert_eq!(ACCEPTED_DEEPLINK_SCHEMES[0], DEEPLINK_SCHEME);
        assert!(is_accepted_deeplink_scheme(DEEPLINK_SCHEME));
        assert!(is_deeplink_url("luchikey://v1/import?resource=provider"));
    }

    #[test]
    fn upstream_scheme_links_are_still_parsed() {
        assert!(is_deeplink_url("ccswitch://v1/import?resource=provider"));
        assert_eq!(deeplink_scheme_of("CCSWITCH://v1/import"), Some("ccswitch"));
    }

    #[test]
    fn other_schemes_are_rejected() {
        for url in [
            "https://sub2api.luchikey.com/keys",
            "luchikeyx://v1/import",
            "xluchikey://v1/import",
            "luchikey:v1/import",
            "luchikey",
            "",
        ] {
            assert!(!is_deeplink_url(url), "{url} must not count as a deep link");
        }
        assert!(!is_accepted_deeplink_scheme("https"));
    }

    /// 官方的内置 provider id 是小写的 `openai`：它绝不能出现在中转站迁移名单里，否则官方
    /// 会话会被当成中转站会话迁走（官方会话的合并由「统一会话历史」单独管，带备份可还原）。
    #[test]
    fn relay_history_ids_never_include_the_builtin_official_bucket() {
        assert!(!RELAY_CODEX_HISTORY_PROVIDER_IDS.contains(&"openai"));
        assert!(!RELAY_CODEX_HISTORY_PROVIDER_IDS.contains(&"custom"));
        assert!(RELAY_CODEX_HISTORY_PROVIDER_IDS.contains(&"OpenAI"));
    }

    /// 控制台的导入按钮只需要换协议名：同一条链接用两个协议名解析出来的内容一样。
    #[test]
    fn console_import_links_parse_the_same_under_both_schemes() {
        let query = "v1/import?resource=provider&app=codex&name=LuchiKey\
            &homepage=https%3A%2F%2Fsub2api.luchikey.com\
            &endpoint=https%3A%2F%2Fsub2api.luchikey.com%2Fv1\
            &apiKey=sk-test&model=gpt-6.1-sol";
        let own = crate::deeplink::parse_deeplink_url(&format!("luchikey://{query}"))
            .expect("link with this edition's scheme");
        let upstream = crate::deeplink::parse_deeplink_url(&format!("ccswitch://{query}"))
            .expect("link with the upstream scheme");

        assert_eq!(own.app.as_deref(), Some("codex"));
        assert_eq!(
            own.endpoint.as_deref(),
            Some("https://sub2api.luchikey.com/v1")
        );
        assert_eq!(own.api_key.as_deref(), Some("sk-test"));
        assert_eq!(own.model.as_deref(), Some("gpt-6.1-sol"));
        assert_eq!(
            serde_json::to_value(&own).expect("serialize own"),
            serde_json::to_value(&upstream).expect("serialize upstream")
        );
    }

    #[test]
    fn the_parser_refuses_links_with_other_schemes() {
        let error =
            crate::deeplink::parse_deeplink_url("evil://v1/import?resource=provider&app=codex")
                .expect_err("foreign scheme must be refused");
        assert!(error.to_string().contains("expected 'luchikey'"), "{error}");
    }

    #[test]
    fn tauri_conf_registers_all_accepted_deeplink_schemes_in_order() {
        let conf: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json"))
            .expect("valid tauri.conf.json");
        let schemes: Vec<&str> = conf
            .pointer("/plugins/deep-link/desktop/schemes")
            .and_then(serde_json::Value::as_array)
            .expect("deep-link desktop schemes array")
            .iter()
            .map(|v| v.as_str().expect("scheme string"))
            .collect();
        assert_eq!(schemes, vec!["luchikey", "ccswitch"]);
        assert_eq!(schemes.as_slice(), ACCEPTED_DEEPLINK_SCHEMES);
    }

    #[test]
    fn macos_info_plist_registers_same_deeplink_schemes_as_tauri_conf() {
        let conf: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json"))
            .expect("valid tauri.conf.json");
        let conf_schemes: Vec<&str> = conf
            .pointer("/plugins/deep-link/desktop/schemes")
            .and_then(serde_json::Value::as_array)
            .expect("deep-link desktop schemes array")
            .iter()
            .map(|v| v.as_str().expect("scheme string"))
            .collect();

        let plist = include_str!("../Info.plist");
        let url_types_idx = plist
            .find("<key>CFBundleURLTypes</key>")
            .expect("Info.plist must declare CFBundleURLTypes");
        let after_url_types = &plist[url_types_idx..];
        let schemes_key_idx = after_url_types
            .find("<key>CFBundleURLSchemes</key>")
            .expect("CFBundleURLTypes must declare CFBundleURLSchemes");
        let after_schemes_key = &after_url_types[schemes_key_idx..];
        let array_start = after_schemes_key
            .find("<array>")
            .expect("CFBundleURLSchemes must have an <array>")
            + "<array>".len();
        let array_end = after_schemes_key[array_start..]
            .find("</array>")
            .expect("CFBundleURLSchemes <array> must be closed");
        let array_body = &after_schemes_key[array_start..array_start + array_end];

        let mut plist_schemes = Vec::new();
        let mut rest = array_body;
        while let Some(open) = rest.find("<string>") {
            let content_start = open + "<string>".len();
            let close = rest[content_start..]
                .find("</string>")
                .expect("unclosed <string> in CFBundleURLSchemes");
            plist_schemes.push(rest[content_start..content_start + close].trim());
            rest = &rest[content_start + close + "</string>".len()..];
        }

        assert_eq!(plist_schemes, vec!["luchikey", "ccswitch"]);
        assert_eq!(plist_schemes, conf_schemes);
        assert_eq!(plist_schemes.as_slice(), ACCEPTED_DEEPLINK_SCHEMES);
    }

    #[test]
    fn ccswitch_scheme_cannot_trigger_luchikey_browser_auth_or_mcp_authorize() {
        assert!(!crate::relay_account::deliver_browser_auth_deeplink(
            "ccswitch://auth/callback?code=handoff_code_1234567890&state=test-state"
        ));
        assert!(!crate::relay_account::deliver_browser_auth_deeplink(
            "ccswitch://v1/auth/callback?code=handoff_code_1234567890&state=test-state"
        ));
        assert!(crate::relay_account::set_pending_mcp_authorize_link(
            "ccswitch://v1/mcp-authorize?session=abc"
        )
        .is_err());
    }

    #[test]
    fn self_update_points_to_luchikey_static_endpoint_with_configured_pubkey() {
        const { assert!(SELF_UPDATE_ENABLED) };
        assert_eq!(DOWNLOAD_URL, "https://static.luchikey.com/luchikey-switch/");
        let conf: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json"))
            .expect("valid tauri.conf.json");
        assert_eq!(
            conf.pointer("/bundle/createUpdaterArtifacts")
                .and_then(serde_json::Value::as_bool),
            Some(true)
        );
        let pubkey = conf
            .pointer("/plugins/updater/pubkey")
            .and_then(serde_json::Value::as_str)
            .expect("updater pubkey string");
        assert!(!pubkey.trim().is_empty());
        assert_ne!(pubkey, "LUCHIKEY_UPDATER_PUBKEY_NOT_CONFIGURED");
        let endpoints = conf
            .pointer("/plugins/updater/endpoints")
            .and_then(serde_json::Value::as_array)
            .expect("updater endpoints array");
        assert_eq!(
            endpoints.first().and_then(serde_json::Value::as_str),
            Some("https://static.luchikey.com/luchikey-switch/latest.json")
        );
        assert!(endpoints
            .iter()
            .any(|v| v.as_str() == Some("https://static.luchi.cc/luchikey-switch/latest.json")));
    }

    #[test]
    fn maps_edition_urls_bidirectionally_and_preserves_none_or_empty() {
        assert_eq!(map_url_for_host(HOME_URL, None), HOME_URL);
        assert_eq!(map_url_for_host(HOME_CN_URL, None), HOME_CN_URL);
        assert_eq!(map_url_for_host(HOME_CN_URL, Some("   ")), HOME_CN_URL);
        assert_eq!(
            map_url_for_host(HOME_URL, Some("sub2api.luchi.cc")),
            HOME_CC_URL
        );
        assert_eq!(
            map_url_for_host(HOME_CN_URL, Some("sub2api.luchi.cc")),
            HOME_CC_URL
        );
        assert_eq!(map_url_for_host(HOME_URL, Some("luchikeyai.com")), HOME_URL);
        assert_eq!(
            map_url_for_host(HOME_CN_URL, Some("luchikeyai.com")),
            HOME_URL
        );
        assert_eq!(
            map_url_for_host(HOME_URL, Some("sub2api.luchikey.com")),
            HOME_FALLBACK_URL
        );
        assert_eq!(
            map_url_for_host(HOME_CN_URL, Some("sub2api.luchikey.com")),
            HOME_FALLBACK_URL
        );
        assert_eq!(
            map_url_for_host(
                "https://sub2api.luchikey.cn/orders/1?tab=pay#top",
                Some("https://sub2api.luchi.cc")
            ),
            "https://sub2api.luchi.cc/orders/1?tab=pay#top"
        );
        assert_eq!(
            map_url_for_host(HOME_URL, Some("sub2api.luchikey.cn")),
            "https://sub2api.luchikey.cn"
        );
        assert_eq!(
            map_url_for_host(DOWNLOAD_URL, Some("https://sub2api.luchikey.cn/v1")),
            "https://static.luchikey.cn/luchikey-switch/"
        );
        assert_eq!(
            map_url_for_host(DOWNLOAD_URL, Some("https://sub2api.luchi.cc")),
            "https://static.luchi.cc/luchikey-switch/"
        );
        assert_eq!(
            map_url_for_host(
                "https://static.luchikey.cn/luchikey-switch/",
                Some("https://luchikeyai.com")
            ),
            DOWNLOAD_URL
        );
        assert_eq!(
            resolve_luchikey_domain(Some("https://sub2api.luchi.cc")),
            Some("luchi.cc")
        );
        assert_eq!(
            resolve_luchikey_domain(Some("https://unknown.example")),
            Some("luchikeyai.com")
        );
        assert_eq!(
            studio_url_for_host(true, Some("sub2api.luchikey.cn")),
            "https://image.luchikey.cn"
        );
        assert_eq!(
            studio_url_for_host(false, Some("sub2api.luchikey.cn")),
            "https://chat.luchikey.cn"
        );
        assert_eq!(
            studio_url_for_host(true, Some("luchikeyai.com")),
            "https://image.luchi.cc"
        );
        assert_eq!(
            studio_url_for_host(false, Some("luchikeyai.com")),
            "https://chat.luchi.cc"
        );
        assert_eq!(
            studio_url_for_host(true, Some("app.luchikey.org")),
            "https://image.luchi.cc"
        );
        assert_eq!(
            studio_url_for_host(false, Some("app.luchikey.org")),
            "https://chat.luchi.cc"
        );
    }

    mod defaults {
        use crate::settings::{AppSettings, VisibleApps};
        use crate::test_support::{EnvVars, TestHome};
        use crate::AppType;
        use serial_test::serial;

        fn defaults_applied(settings: &AppSettings) -> Option<bool> {
            settings
                .local_migrations
                .as_ref()
                .and_then(|migrations| migrations.luchikey_edition_defaults_v1)
        }

        #[test]
        fn turn_on_unified_codex_history_and_show_the_three_relay_tools() {
            let mut settings = AppSettings::default();
            assert!(
                !settings.unify_codex_session_history,
                "the type's own default stays as upstream has it"
            );

            settings.apply_edition_defaults();

            assert!(settings.unify_codex_session_history);
            assert_eq!(settings.unify_codex_migrate_existing, Some(true));
            let visible = settings.visible_apps.clone().expect("visible apps are set");
            for app in AppType::all() {
                let expected = matches!(
                    app,
                    AppType::Claude | AppType::ClaudeDesktop | AppType::Codex | AppType::Gemini
                );
                assert_eq!(visible.is_visible(&app), expected, "{}", app.as_str());
            }
            assert_eq!(defaults_applied(&settings), Some(true));
        }

        #[test]
        fn apply_once_and_then_leave_the_users_choices_alone() {
            let mut settings = AppSettings::default();
            settings.apply_edition_defaults();

            // 用户之后关掉了统一会话历史，又打开了 OpenCode
            settings.unify_codex_session_history = false;
            settings.unify_codex_migrate_existing = None;
            let mut visible = VisibleApps::edition_default();
            visible.opencode = true;
            settings.visible_apps = Some(visible);

            settings.apply_edition_defaults();

            assert!(!settings.unify_codex_session_history);
            assert_eq!(settings.unify_codex_migrate_existing, None);
            assert!(settings.visible_apps.expect("visible apps").opencode);
        }

        #[test]
        fn keep_an_app_selection_the_user_already_made() {
            let mut settings = AppSettings {
                visible_apps: Some(VisibleApps::default()),
                ..AppSettings::default()
            };

            settings.apply_edition_defaults();

            assert!(
                settings.visible_apps.expect("visible apps").opencode,
                "an existing selection is not replaced"
            );
            assert!(settings.unify_codex_session_history);
        }

        /// 上游的测试按上游默认值写：测试里读设置不自动套用本版本的默认值。
        #[test]
        #[serial]
        fn are_not_applied_when_tests_load_settings() {
            let _home = TestHome::new();

            let settings = crate::settings::get_settings();

            assert!(!settings.unify_codex_session_history);
            assert!(settings.visible_apps.is_none());
            assert_eq!(defaults_applied(&settings), None);
        }

        /// 设置文件没读完整（内容坏了、被别的程序占着）时看不到「已经套用过」的标记，不能再
        /// 套一次：那会把用户关掉的统一会话历史又打开。
        #[test]
        #[serial]
        fn are_not_reapplied_when_the_settings_file_is_damaged() {
            let _env = EnvVars::new().set("LUCHIKEY_EDITION_DEFAULTS", "1");
            let home = TestHome::new();
            let dir = home.path().join(".luchikey-switch");
            std::fs::create_dir_all(&dir).expect("create data dir");
            // localMigrations 写坏了：宽松解析会丢掉这一项，其余照常读
            std::fs::write(
                dir.join("settings.json"),
                r#"{"unifyCodexSessionHistory":false,"localMigrations":5}"#,
            )
            .expect("write damaged settings");
            crate::settings::reload_settings().expect("reload settings");

            let settings = crate::settings::get_settings();
            assert!(
                !settings.unify_codex_session_history,
                "the user's choice survives a damaged file"
            );
            assert!(
                !settings.auto_update_enabled,
                "lossy load must not force auto_update_enabled on"
            );
            assert_eq!(defaults_applied(&settings), None);
            assert_eq!(
                settings
                    .local_migrations
                    .as_ref()
                    .and_then(|m| m.luchikey_auto_update_default_on_v1),
                None
            );
        }

        /// 真实的首次启动（这里用环境变量打开）：读设置时套用，保存后落盘，之后用户的修改
        /// 不会在下次启动时被默认值盖回去。
        #[test]
        #[serial]
        fn are_applied_on_a_real_first_launch_and_survive_a_restart() {
            let _env = EnvVars::new().set("LUCHIKEY_EDITION_DEFAULTS", "1");
            let home = TestHome::new();

            let settings = crate::settings::get_settings();
            assert!(settings.unify_codex_session_history);
            assert_eq!(settings.unify_codex_migrate_existing, Some(true));
            assert_eq!(defaults_applied(&settings), Some(true));

            let mut changed = settings;
            changed.unify_codex_session_history = false;
            changed.unify_codex_migrate_existing = None;
            crate::settings::update_settings(changed).expect("save settings");
            assert!(
                home.path()
                    .join(".luchikey-switch")
                    .join("settings.json")
                    .is_file(),
                "settings are stored in this edition's own data directory"
            );

            crate::settings::reload_settings().expect("reload settings");
            let reloaded = crate::settings::get_settings();
            assert!(!reloaded.unify_codex_session_history);
            assert_eq!(reloaded.unify_codex_migrate_existing, None);
            assert_eq!(defaults_applied(&reloaded), Some(true));
        }

        #[test]
        #[serial]
        fn hides_v4047_apps_once_for_upgraded_luchikey_users() {
            let _env = EnvVars::new().set("LUCHIKEY_EDITION_DEFAULTS", "1");
            let home = TestHome::new();
            let dir = home.path().join(".luchikey-switch");
            std::fs::create_dir_all(&dir).expect("create data dir");
            // 模拟 v1.0.7 老用户设置：已有 luchikeyEditionDefaultsV1，visibleApps 不含 codebuddy/zcode
            std::fs::write(
                dir.join("settings.json"),
                r#"{
                    "visibleApps": { "claude": true, "codex": true, "gemini": true, "opencode": false },
                    "localMigrations": { "luchikeyEditionDefaultsV1": true }
                }"#,
            )
            .expect("write v1.0.7 settings");
            crate::settings::reload_settings().expect("reload v1.0.7 settings");

            let upgraded = crate::settings::get_settings();
            let visible = upgraded.visible_apps.clone().expect("visibleApps present");
            assert!(visible.claude && visible.codex && visible.gemini);
            assert!(!visible.codebuddy, "upgraded users keep codebuddy hidden");
            assert!(!visible.zcode, "upgraded users keep zcode hidden");
            assert!(!visible.qoder, "upgraded users keep qoder hidden");
            assert!(!visible.stepcode, "upgraded users keep stepcode hidden");
            assert_eq!(
                upgraded
                    .local_migrations
                    .as_ref()
                    .and_then(|m| m.luchikey_hide_v4047_apps_v1),
                Some(true)
            );
            assert_eq!(
                upgraded
                    .local_migrations
                    .as_ref()
                    .and_then(|m| m.luchikey_hide_qoder_v1),
                Some(true)
            );
            assert_eq!(
                upgraded
                    .local_migrations
                    .as_ref()
                    .and_then(|m| m.luchikey_hide_stepcode_v1),
                Some(true)
            );

            // 用户之后手动开启 CodeBuddy 或 ZCode，应保留其选择不再重置
            let mut customized = upgraded;
            let mut custom_visible = customized.visible_apps.clone().unwrap();
            custom_visible.codebuddy = true;
            customized.visible_apps = Some(custom_visible);
            crate::settings::update_settings(customized).expect("save customized settings");

            crate::settings::reload_settings().expect("reload customized settings");
            let after_user_edit = crate::settings::get_settings();
            let visible_after = after_user_edit.visible_apps.expect("visibleApps present");
            assert!(
                visible_after.codebuddy,
                "user opt-in to codebuddy must persist"
            );
            assert!(!visible_after.zcode);
        }

        #[test]
        #[serial]
        fn shows_claude_desktop_once_for_upgraded_luchikey_users() {
            let _env = EnvVars::new().set("LUCHIKEY_EDITION_DEFAULTS", "1");
            let home = TestHome::new();
            let dir = home.path().join(".luchikey-switch");
            std::fs::create_dir_all(&dir).expect("create data dir");
            std::fs::write(
                dir.join("settings.json"),
                r#"{
                    "visibleApps": { "claude": true, "claude-desktop": false, "codex": true, "gemini": true },
                    "localMigrations": { "luchikeyEditionDefaultsV1": true, "luchikeyHideV4047AppsV1": true }
                }"#,
            )
            .expect("write pre-upgrade settings");
            crate::settings::reload_settings().expect("reload pre-upgrade settings");

            let upgraded = crate::settings::get_settings();
            let visible = upgraded.visible_apps.clone().expect("visibleApps present");
            assert!(
                visible.claude_desktop,
                "upgraded users should see claude-desktop once by default"
            );
            assert_eq!(
                upgraded
                    .local_migrations
                    .as_ref()
                    .and_then(|m| m.luchikey_show_claude_desktop_v1),
                Some(true)
            );

            // 用户之后手动隐藏 Claude Desktop，应保留其选择不再重置
            let mut customized = upgraded;
            let mut custom_visible = customized.visible_apps.clone().unwrap();
            custom_visible.claude_desktop = false;
            customized.visible_apps = Some(custom_visible);
            crate::settings::update_settings(customized).expect("save customized settings");

            crate::settings::reload_settings().expect("reload customized settings");
            let after_user_edit = crate::settings::get_settings();
            assert!(
                !after_user_edit
                    .visible_apps
                    .expect("visibleApps present")
                    .claude_desktop,
                "user hiding claude-desktop must persist"
            );
        }

        #[test]
        #[serial]
        fn hides_qoder_once_for_upgraded_luchikey_users() {
            let _env = EnvVars::new().set("LUCHIKEY_EDITION_DEFAULTS", "1");
            let home = TestHome::new();
            let dir = home.path().join(".luchikey-switch");
            std::fs::create_dir_all(&dir).expect("create data dir");
            // 模拟已有 luchikeyEditionDefaultsV1 + luchikeyHideV4047AppsV1 的老用户设置，
            // visibleApps 中不含 qoder，反序列化默认落成 true，升级后应隐藏一次。
            std::fs::write(
                dir.join("settings.json"),
                r#"{
                    "visibleApps": { "claude": true, "claude-desktop": true, "codex": true, "gemini": true },
                    "localMigrations": {
                        "luchikeyEditionDefaultsV1": true,
                        "luchikeyHideV4047AppsV1": true,
                        "luchikeyShowClaudeDesktopV1": true
                    }
                }"#,
            )
            .expect("write pre-qoder settings");
            crate::settings::reload_settings().expect("reload pre-qoder settings");

            let upgraded = crate::settings::get_settings();
            let visible = upgraded.visible_apps.clone().expect("visibleApps present");
            assert!(!visible.qoder, "upgraded users keep qoder hidden once");
            assert!(
                !visible.stepcode,
                "upgraded users keep stepcode hidden once"
            );
            assert_eq!(
                upgraded
                    .local_migrations
                    .as_ref()
                    .and_then(|m| m.luchikey_hide_qoder_v1),
                Some(true)
            );
            assert_eq!(
                upgraded
                    .local_migrations
                    .as_ref()
                    .and_then(|m| m.luchikey_hide_stepcode_v1),
                Some(true)
            );

            // 用户之后手动开启 Qoder，应保留其选择不再重置
            let mut customized = upgraded;
            let mut custom_visible = customized.visible_apps.clone().unwrap();
            custom_visible.qoder = true;
            customized.visible_apps = Some(custom_visible);
            crate::settings::update_settings(customized).expect("save customized settings");

            crate::settings::reload_settings().expect("reload customized settings");
            assert!(
                crate::settings::get_settings()
                    .visible_apps
                    .expect("visibleApps present")
                    .qoder,
                "user opt-in to qoder must persist"
            );
        }

        #[test]
        #[serial]
        fn hides_stepcode_once_for_upgraded_luchikey_users() {
            let _env = EnvVars::new().set("LUCHIKEY_EDITION_DEFAULTS", "1");
            let home = TestHome::new();
            let dir = home.path().join(".luchikey-switch");
            std::fs::create_dir_all(&dir).expect("create data dir");
            // 模拟 v1.0.67 老用户设置：已有 luchikeyHideQoderV1，
            // visibleApps 中不含 stepcode，反序列化默认落成 true，升级后应隐藏一次。
            std::fs::write(
                dir.join("settings.json"),
                r#"{
                    "visibleApps": { "claude": true, "claude-desktop": true, "codex": true, "gemini": true },
                    "localMigrations": {
                        "luchikeyEditionDefaultsV1": true,
                        "luchikeyHideV4047AppsV1": true,
                        "luchikeyHideQoderV1": true,
                        "luchikeyShowClaudeDesktopV1": true
                    }
                }"#,
            )
            .expect("write v1.0.67 settings");
            crate::settings::reload_settings().expect("reload v1.0.67 settings");

            let upgraded = crate::settings::get_settings();
            let visible = upgraded.visible_apps.clone().expect("visibleApps present");
            assert!(
                !visible.stepcode,
                "upgraded users keep stepcode hidden once"
            );
            assert_eq!(
                upgraded
                    .local_migrations
                    .as_ref()
                    .and_then(|m| m.luchikey_hide_stepcode_v1),
                Some(true)
            );

            // 用户之后手动开启 StepCode，应保留其选择不再重置
            let mut customized = upgraded;
            let mut custom_visible = customized.visible_apps.clone().unwrap();
            custom_visible.stepcode = true;
            customized.visible_apps = Some(custom_visible);
            crate::settings::update_settings(customized).expect("save customized settings");

            crate::settings::reload_settings().expect("reload customized settings");
            assert!(
                crate::settings::get_settings()
                    .visible_apps
                    .expect("visibleApps present")
                    .stepcode,
                "user opt-in to stepcode must persist"
            );
        }

        #[test]
        fn enables_auto_update_on_fresh_luchikey_install() {
            let mut settings = AppSettings::default();
            assert!(
                !settings.auto_update_enabled,
                "AppSettings::default() stays false to match upstream tests"
            );

            settings.apply_edition_defaults();

            assert!(settings.auto_update_enabled);
            assert_eq!(
                settings
                    .local_migrations
                    .as_ref()
                    .and_then(|m| m.luchikey_auto_update_default_on_v1),
                Some(true)
            );
        }

        #[test]
        #[serial]
        fn enables_auto_update_once_for_upgraded_luchikey_users_and_persists_opt_out() {
            let _env = EnvVars::new().set("LUCHIKEY_EDITION_DEFAULTS", "1");
            let home = TestHome::new();
            let dir = home.path().join(".luchikey-switch");
            std::fs::create_dir_all(&dir).expect("create data dir");
            // 模拟 <= v1.0.69 老用户设置：已有 luchikeyEditionDefaultsV1，autoUpdateEnabled 为 false，
            // 且无 luchikeyAutoUpdateDefaultOnV1 标记。
            std::fs::write(
                dir.join("settings.json"),
                r#"{
                    "autoUpdateEnabled": false,
                    "localMigrations": {
                        "luchikeyEditionDefaultsV1": true,
                        "luchikeyHideV4047AppsV1": true,
                        "luchikeyHideQoderV1": true,
                        "luchikeyHideStepcodeV1": true,
                        "luchikeyShowClaudeDesktopV1": true
                    }
                }"#,
            )
            .expect("write v1.0.69 settings");
            crate::settings::reload_settings().expect("reload v1.0.69 settings");

            let upgraded = crate::settings::get_settings();
            assert!(
                upgraded.auto_update_enabled,
                "upgraded users get auto_update_enabled turned on once"
            );
            assert_eq!(
                upgraded
                    .local_migrations
                    .as_ref()
                    .and_then(|m| m.luchikey_auto_update_default_on_v1),
                Some(true)
            );

            // 用户手动关闭自动更新并保存重载后，必须永久保持关闭。
            let mut opted_out = upgraded;
            opted_out.auto_update_enabled = false;
            crate::settings::update_settings(opted_out).expect("save opted-out settings");

            crate::settings::reload_settings().expect("reload opted-out settings");
            let reloaded = crate::settings::get_settings();
            assert!(
                !reloaded.auto_update_enabled,
                "user opt-out from auto_update_enabled must persist"
            );
            assert_eq!(
                reloaded
                    .local_migrations
                    .as_ref()
                    .and_then(|m| m.luchikey_auto_update_default_on_v1),
                Some(true)
            );
        }
    }
}
