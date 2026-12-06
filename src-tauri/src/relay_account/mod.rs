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

use tokio::sync::Mutex;

pub use auth::{LoginInput, LoginOutcome, LogoutOutcome};
pub(crate) use browser_auth::deliver_browser_auth_deeplink;
#[allow(unused_imports)]
pub use browser_auth::{cancel_browser_auth, BrowserAuthMode};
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
}

/// 用哪个网关。正式使用永远是 [`crate::edition::HOME_URL`]。只有在隔离的测试主目录里运行
/// （设了 `CC_SWITCH_TEST_HOME`）、并且 `LUCHIKEY_RELAY_ORIGIN` 是本机回环地址时才换成它：
/// 这样可以在真实的安装包上对着模拟网关验证登录、凭据库、重启恢复，不碰线上账号；别的地址
/// 一律不认，免得被环境变量骗去把密码发给别人。
fn gateway_origin(sandboxed: bool, requested: Option<&str>) -> String {
    match requested.map(str::trim) {
        Some(origin)
            if sandboxed
                && !origin.is_empty()
                && crate::proxy::http_client::is_loopback_url(origin) =>
        {
            origin.to_string()
        }
        _ => crate::edition::HOME_URL.to_string(),
    }
}

impl RelayAccount {
    /// 正式网关（[`crate::edition::HOME_URL`]）、应用数据目录、系统凭据库。
    pub fn for_app() -> Result<Self, RelayError> {
        let requested = std::env::var(TEST_ORIGIN_ENV).ok();
        let origin = gateway_origin(
            crate::config::has_test_home_override(),
            requested.as_deref(),
        );
        if origin != crate::edition::HOME_URL {
            log::warn!("relay account: using the test gateway at {origin}");
        }
        let client = GatewayClient::new(&origin)?;
        let host = client.host().to_string();
        let store = SessionStore::new(None, secrets::system_store(&host), host);
        Ok(Self::new(client, store))
    }

    fn new(client: GatewayClient, store: SessionStore) -> Self {
        Self {
            client,
            store,
            state: Mutex::new(SessionState::default()),
            refresh_gate: Mutex::new(()),
            store_gate: Mutex::new(()),
        }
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
}
