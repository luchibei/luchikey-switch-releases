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

use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use tokio::sync::{watch, Mutex, OnceCell};

pub use auth::{LoginInput, LoginOutcome, LoginWithCodeInput, LoginWithCodeOutcome, LogoutOutcome};
pub(crate) use browser_auth::deliver_browser_auth_deeplink;
pub use browser_auth::{cancel_browser_auth, BrowserAuthMode};
pub(crate) use client::{begin_http_client_startup_init, wait_http_client_startup_ready};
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
    refresh_abort_tx: watch::Sender<u64>,
    logout_in_progress: AtomicUsize,
    store_gate: Mutex<()>,
    checkin_device_id: OnceCell<String>,
    console_clear_requested: AtomicU64,
    console_clear_completed: AtomicU64,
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
        let mut client = GatewayClient::new(&origin)?;
        client.attach_global_domain_health();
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
            let _ = client.set_preferred_origin(Some(saved));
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
        let (refresh_abort_tx, _rx) = watch::channel(0u64);
        Self {
            client,
            store,
            state: Mutex::new(SessionState::default()),
            refresh_gate: Mutex::new(()),
            refresh_abort_tx,
            logout_in_progress: AtomicUsize::new(0),
            store_gate: Mutex::new(()),
            checkin_device_id: OnceCell::new(),
            console_clear_requested: AtomicU64::new(0),
            console_clear_completed: AtomicU64::new(0),
        }
    }

    /// 标记需要在下次/当前账号切换或退出时清理内置控制台窗口数据。
    pub(crate) fn mark_console_clear_needed(&self) {
        self.console_clear_requested.fetch_add(1, Ordering::AcqRel);
    }

    /// 查看是否仍有尚未成功清理的控制台数据代数；不提前消费标记。
    pub(crate) fn pending_console_clear_target(&self) -> Option<u64> {
        let target = self.console_clear_requested.load(Ordering::Acquire);
        let completed = self.console_clear_completed.load(Ordering::Acquire);
        (completed < target).then_some(target)
    }

    /// 读取当前控制台清理请求代数，供显式清理成功后推进已完成水位。
    pub(crate) fn current_console_clear_target(&self) -> u64 {
        self.console_clear_requested.load(Ordering::Acquire)
    }

    /// 仅在控制台清理实际成功后推进已完成代数，保留清理期间新到来的切号请求。
    pub(crate) fn complete_console_clear(&self, target: u64) {
        self.console_clear_completed
            .fetch_max(target, Ordering::AcqRel);
    }

    /// 若存在待清理代数，先执行 `clear_fn`，仅在返回 `Ok(())` 后标记该代数已完成；
    /// 失败或任务中止时保留待清理状态，确保下次切号/打开控制台时自动重试。
    pub(crate) async fn run_pending_console_clear<F, Fut>(
        &self,
        clear_fn: F,
    ) -> Result<bool, String>
    where
        F: FnOnce() -> Fut,
        Fut: std::future::Future<Output = Result<(), String>>,
    {
        let Some(target) = self.pending_console_clear_target() else {
            return Ok(false);
        };
        clear_fn().await?;
        self.complete_console_clear(target);
        Ok(true)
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
            crate::edition::HOME_CC_URL
        );
        assert_eq!(
            gateway_origin(false, Some("https://luchikeyai.com/")),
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

    #[tokio::test]
    async fn console_clear_pending_survives_transient_failure_and_concurrent_switch() {
        let dir = tempfile::tempdir().unwrap();
        let client = super::GatewayClient::new("http://127.0.0.1:18080").unwrap();
        let store = super::SessionStore::new(
            Some(dir.path().join("relay-account.json")),
            Some(Box::new(super::secrets::memory::MemoryStore::default())),
            client.host().to_string(),
        );
        let account = super::RelayAccount::new(client, store);

        assert_eq!(account.pending_console_clear_target(), None);

        // 1. 标记待清理后若清理失败，必须保留待清理状态以便下次重试
        account.mark_console_clear_needed();
        assert_eq!(account.pending_console_clear_target(), Some(1));
        let err = account
            .run_pending_console_clear(|| async { Err("profile dir locked".to_string()) })
            .await
            .expect_err("transient clear failure must propagate");
        assert!(err.contains("profile dir locked"));
        assert_eq!(
            account.pending_console_clear_target(),
            Some(1),
            "pending clear must remain armed after transient failure"
        );

        // 2. 重试期间若发生并发切号，前一次清理成功不得吞掉新切号请求
        let ran = account
            .run_pending_console_clear(|| async {
                account.mark_console_clear_needed();
                Ok(())
            })
            .await
            .expect("retry succeeds");
        assert!(ran);
        assert_eq!(
            account.pending_console_clear_target(),
            Some(2),
            "concurrent account switch during clear must stay pending"
        );

        // 3. 再次清理成功后清空待清理状态，随后变为无操作
        assert!(account
            .run_pending_console_clear(|| async { Ok(()) })
            .await
            .unwrap());
        assert_eq!(account.pending_console_clear_target(), None);
        assert!(!account
            .run_pending_console_clear(|| async { Ok(()) })
            .await
            .unwrap());

        // 4. 显式清理仅在成功后推进水位，失败不消费待清理标记
        account.mark_console_clear_needed();
        let target = account.current_console_clear_target();
        assert_eq!(target, 3);
        // 模拟显式清理失败：不调用 complete_console_clear
        assert_eq!(account.pending_console_clear_target(), Some(3));
        // 模拟显式清理成功前发生并发切号：水位只推进到 target=3，代数 4 仍待清理
        account.mark_console_clear_needed();
        account.complete_console_clear(target);
        assert_eq!(account.pending_console_clear_target(), Some(4));
    }

    #[test]
    fn relay_account_shares_mirror_state_with_proxy_domain_health() {
        let dir = tempfile::tempdir().unwrap();
        let health = std::sync::Arc::new(crate::proxy::forwarder::LuchiKeyDomainHealth::new());
        let mut client = super::GatewayClient::new(HOME_URL).unwrap();
        client.attach_domain_health_for_test(std::sync::Arc::clone(&health));
        let store = super::SessionStore::new(
            Some(dir.path().join("relay-account.json")),
            Some(Box::new(super::secrets::memory::MemoryStore::default())),
            client.host().to_string(),
        );
        let account = super::RelayAccount::new(client, store);

        // Proxy failover updates RelayAccount::effective_origin() immediately.
        let now = std::time::Instant::now();
        let plan = health.plan_order_at("sub2api", 0, now);
        health.commit_healthy_at("sub2api", 0, plan.start_epoch, 3, now);
        drop(plan);
        assert_eq!(account.effective_origin(), crate::edition::HOME_CN_URL);
        assert_eq!(account.preferred_origin(), None);

        // Manual pin via RelayAccount::set_preferred_origin() pins proxy health too.
        let applied = account
            .set_preferred_origin(Some(crate::edition::HOME_ORG_URL))
            .unwrap();
        assert_eq!(applied, crate::edition::HOME_ORG_URL);
        assert_eq!(
            account.preferred_origin().as_deref(),
            Some(crate::edition::HOME_ORG_URL)
        );
        assert_eq!(
            health.active_origin_for_sub2api().as_deref(),
            Some(crate::edition::HOME_ORG_URL)
        );
        assert!(health.is_pinned_for_family("sub2api"));

        // Switching back to Auto clears pin on both RelayAccount and proxy health.
        let auto_origin = account.set_preferred_origin(None).unwrap();
        assert_eq!(auto_origin, HOME_URL);
        assert_eq!(account.preferred_origin(), None);
        assert!(!health.is_pinned_for_family("sub2api"));
        assert_eq!(health.active_origin_for_sub2api(), None);
    }
}
