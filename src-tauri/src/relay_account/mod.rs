//! LuchiKey 账号：在应用里登录中转站，看余额、管 Key、兑换。
//!
//! 会话是应用自己的，和控制台窗口里网页的会话互不相干：访问令牌只在内存，刷新令牌存系统
//! 凭据库（Windows 凭据管理器 / macOS 钥匙串），`relay-account.json` 只记登录的是哪个账号，
//! 不含令牌。详见 `luchikey/REDESIGN.md` 第六节。

mod api;
mod auth;
mod browser_auth;
mod client;
mod endpoints;
mod error;
mod key_rules;
mod key_test;
mod mcp;
pub mod qr;
mod secrets;
mod security;
mod session;
mod studio;
pub mod types;

#[cfg(test)]
mod tests;
#[cfg(test)]
mod tests_parity;

use std::sync::atomic::{AtomicBool, Ordering};
use tokio::sync::{Mutex, OnceCell};

pub use auth::{
    LoginInput, LoginOutcome, LoginWithCodeInput, LoginWithCodeOutcome, LogoutOutcome,
};
pub(crate) use browser_auth::deliver_browser_auth_deeplink;
pub use browser_auth::{cancel_browser_auth, BrowserAuthMode};
pub(crate) use endpoints::validate_usage_export_query;
pub use endpoints::CallArgs;
pub use error::{RelayError, RelayErrorKind};
pub(crate) use mcp::{
    has_pending_mcp_authorize_link, set_pending_mcp_authorize_link, take_pending_mcp_authorize_link,
};
pub use mcp::{McpConsentDecideInput, McpConsentOutcome, McpConsentPreview};
pub use security::{
    BindEmailInput, ChangePasswordInput, RegisterInput, ResetPasswordInput, SignedOutOutcome,
};
pub use session::AccountStatus;
pub(crate) use studio::redact_open_error_for_log;
pub use studio::{StudioOpenOutcome, StudioTarget};

use client::GatewayClient;
use session::{SessionState, SessionStore};

/// 冒烟测试用：把账号请求指到本机的模拟网关（见 [`gateway_origin`]）。
const TEST_ORIGIN_ENV: &str = "LUCHIKEY_RELAY_ORIGIN";

pub struct RelayAccount {
    client: GatewayClient,
    store: SessionStore,
    state: Mutex<SessionState>,
    refresh_gate: Mutex<()>,
    store_gate: Mutex<()>,
    checkin_device_id: OnceCell<String>,
    console_clear_pending: AtomicBool,
}

/// 生产模式安全放行的官方多域网关白名单（主域 `.cc` + 备用 `.cn` / `.com`）。
const OFFICIAL_GATEWAY_ORIGINS: &[&str] = crate::edition::HOME_URLS;

fn normalize_official_gateway_origin(raw: &str) -> Option<&'static str> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let parsed = url::Url::parse(trimmed).ok()?;
    if parsed.scheme() != "https"
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.port().is_some()
        || parsed.query().is_some()
        || parsed.fragment().is_some()
        || !matches!(parsed.path(), "" | "/")
    {
        return None;
    }
    let host = parsed
        .host_str()?
        .trim_end_matches('.')
        .to_ascii_lowercase();
    OFFICIAL_GATEWAY_ORIGINS.iter().copied().find(|official| {
        url::Url::parse(official)
            .ok()
            .and_then(|u| u.host_str().map(str::to_ascii_lowercase))
            .as_deref()
            == Some(host.as_str())
    })
}

/// 用哪个网关。生产模式仅安全放行官方双域白名单（`https://sub2api.luchikey.com` 与
/// `https://sub2api.luchikey.cn`），默认回退 [`crate::edition::HOME_URL`]。只有在隔离的测试
/// 主目录里运行（设了 `CC_SWITCH_TEST_HOME`）、并且 `LUCHIKEY_RELAY_ORIGIN` 是本机回环地址时
/// 才额外放行本机模拟网关；其余任意第三方域名或非回环 `http://` 一律拒绝。
fn gateway_origin(sandboxed: bool, requested: Option<&str>) -> String {
    if let Some(origin) = requested.map(str::trim).filter(|s| !s.is_empty()) {
        if let Some(official) = normalize_official_gateway_origin(origin) {
            return official.to_string();
        }
        if sandboxed && crate::proxy::http_client::is_loopback_url(origin) {
            return origin.to_string();
        }
    }
    crate::edition::HOME_URL.to_string()
}

impl RelayAccount {
    /// 正式网关（[`crate::edition::HOME_URL`]）、应用数据目录、系统凭据库。
    pub fn for_app() -> Result<Self, RelayError> {
        let requested = std::env::var(TEST_ORIGIN_ENV).ok();
        let origin = gateway_origin(
            crate::config::has_test_home_override(),
            requested.as_deref(),
        );
        if !crate::edition::HOME_URLS.contains(&origin.as_str()) {
            log::warn!("relay account: using the test gateway at {origin}");
        }
        let client = GatewayClient::new(&origin)?;
        let saved_preferred = if requested
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .is_none()
        {
            crate::settings::get_settings().relay_preferred_origin
        } else {
            None
        };
        if let Some(saved) = saved_preferred.as_deref() {
            if let Ok(applied) = client.set_preferred_origin(Some(saved)) {
                crate::proxy::forwarder::global_luchikey_domain_health()
                    .apply_preferred_origin(Some(&applied));
            }
        }
        let host = client.host().to_string();
        let store = SessionStore::new(None, secrets::system_store(&host), host);
        Ok(Self::new(client, store))
    }

    /// 当前实际通信使用的网关 origin（主域 `.com` 或已自动回退的 `.cn`）。
    pub fn effective_origin(&self) -> &str {
        self.client.effective_origin()
    }

    /// 用户手动固定的网关站点 origin；`None` 表示自动选优。
    pub fn preferred_origin(&self) -> Option<String> {
        self.client.preferred_origin().map(str::to_string)
    }

    /// 所有可用的候选网关站点 origin 列表。
    pub fn available_origins(&self) -> Vec<String> {
        self.client.available_origins().to_vec()
    }

    /// 手动切换或重置固定网关站点 origin。
    pub fn set_preferred_origin(&self, origin: Option<&str>) -> Result<String, RelayError> {
        self.client.set_preferred_origin(origin)
    }

    /// 冷启动或无缓存通信前预探最优镜像域。
    pub async fn ensure_preferred_origin(&self) {
        self.client.ensure_preferred_origin().await;
    }

    /// 系统唤醒或网络变化等场景重置粘性回退路由，使下次请求重新探测主域。
    #[allow(dead_code)]
    pub fn reset_fallback(&self) {
        self.client.reset_fallback();
    }

    fn new(client: GatewayClient, store: SessionStore) -> Self {
        Self {
            client,
            store,
            state: Mutex::new(SessionState::default()),
            refresh_gate: Mutex::new(()),
            store_gate: Mutex::new(()),
            checkin_device_id: OnceCell::new(),
            console_clear_pending: AtomicBool::new(false),
        }
    }

    /// 标记需要在下次/当前账号切换或退出时清理内置控制台窗口数据。
    pub(crate) fn mark_console_clear_needed(&self) {
        self.console_clear_pending.store(true, Ordering::Release);
    }

    /// 取出并重置控制台清理标记。
    pub(crate) fn take_console_clear_needed(&self) -> bool {
        self.console_clear_pending.swap(false, Ordering::AcqRel)
    }

    /// 返回按安装实例持久化、与账号无关的签到设备标识（`X-Checkin-Device-ID`）。
    pub(crate) async fn checkin_device_id(&self) -> String {
        self.checkin_device_id
            .get_or_init(|| async {
                let store = self.store.clone();
                tokio::task::spawn_blocking(move || store.load_or_create_device_id())
                    .await
                    .unwrap_or_else(|_| uuid::Uuid::new_v4().to_string())
            })
            .await
            .clone()
    }
}

#[cfg(test)]
mod origin_tests {
    use super::gateway_origin;
    use crate::edition::HOME_URL;

    #[test]
    fn only_a_sandboxed_run_may_point_at_a_loopback_gateway() {
        let mock = "http://127.0.0.1:18080";
        assert_eq!(gateway_origin(true, Some(mock)), mock);
        assert_eq!(
            gateway_origin(true, Some(" http://localhost:9000 ")),
            "http://localhost:9000"
        );
        // 没在隔离的主目录里：环境变量不起作用
        assert_eq!(gateway_origin(false, Some(mock)), HOME_URL);
        // 不是本机地址：不认
        for remote in [
            "https://evil.example",
            "http://192.168.1.10:8080",
            "https://sub2api.luchikey.com.evil.example",
            "",
        ] {
            assert_eq!(gateway_origin(true, Some(remote)), HOME_URL, "{remote}");
        }
        assert_eq!(gateway_origin(true, None), HOME_URL);
    }

    #[test]
    fn production_allows_official_com_and_cn_gateway_origins_only() {
        assert_eq!(
            gateway_origin(false, Some("https://sub2api.luchikey.cn")),
            "https://sub2api.luchikey.cn"
        );
        assert_eq!(
            gateway_origin(false, Some("  HTTPS://SUB2API.LUCHIKEY.CN/  ")),
            "https://sub2api.luchikey.cn"
        );
        assert_eq!(
            gateway_origin(false, Some("https://sub2api.luchi.cc/")),
            HOME_URL
        );
        assert_eq!(
            gateway_origin(false, Some("https://sub2api.luchikey.com/")),
            "https://sub2api.luchikey.com"
        );
        for rejected in [
            "http://sub2api.luchikey.cn",
            "https://sub2api.luchikey.cn:8443",
            "https://sub2api.luchikey.cn/api",
            "https://sub2api.luchikey.cn/?x=1",
            "https://user@sub2api.luchikey.cn",
            "https://sub2api.luchikey.cn.evil.example",
            "https://evil.example",
        ] {
            assert_eq!(
                gateway_origin(false, Some(rejected)),
                HOME_URL,
                "{rejected}"
            );
        }
    }
}
