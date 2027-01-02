//! 会话：访问令牌只在内存；刷新令牌存系统凭据库；索引文件只记登录的是哪个账号。
//!
//! 网关的刷新令牌是一次性的（每次刷新换一把新的，旧的再用会被当成重放），所以：刷新时一直
//! 持有状态锁（同一时刻只有一次刷新），新令牌存好后才放锁；新令牌存不进凭据库时把记住的登录
//! 整个删掉，免得下次启动拿已失效的旧令牌去刷新。

use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::json;

use super::client::{ApiRequest, BinaryResponse};
use super::error::{RelayError, RelayErrorKind};
use super::secrets::{self, SecretStore};
use super::types::{AccountUser, AuthTokens};
use super::RelayAccount;

/// 访问令牌到期前这么久就先刷新
const REFRESH_MARGIN: Duration = Duration::from_secs(120);
/// `expires_in` 上限（1 年），避免网关返回极端数值时 `Instant + Duration` 在 Windows 下溢出 panic
const MAX_TOKEN_TTL_SECS: u64 = 365 * 24 * 60 * 60;
/// 刷新刚因为断网、超时之类失败时，排在后面等锁的请求在这段时间内直接拿同一个结果，不再
/// 各自等一次 15 秒的超时（否则首页几个并发请求要排队等上一分钟，状态和退出也被堵在后面）。
/// 比前端重试的间隔（约 1 秒）短，不影响重试。
const REFRESH_FAILURE_REUSE: Duration = Duration::from_millis(500);
/// 凭据库暂时无法读取（如钥匙串未解锁、系统凭据服务繁忙）时的短退避重试间隔
const LOAD_FAILURE_RETRY: Duration = Duration::from_secs(5);
/// `/auth/refresh` 刷新请求的较短超时，避免弱网/黑洞镜像长时间阻塞前台或登出流程
const REFRESH_REQUEST_TIMEOUT: Duration = Duration::from_secs(7);
const INDEX_FILE: &str = "relay-account.json";
const INDEX_VERSION: u32 = 1;
/// 按安装实例持久化的签到设备标识文件（与账号无关，登出或切号不删除）
const DEVICE_ID_FILE: &str = "relay-device-id";
/// 访问令牌是 JWT，几百字节；放进请求头前检查一下
const MAX_ACCESS_TOKEN_LEN: usize = 8 * 1024;

/// 校验签到设备标识是否符合线上合约 `^[A-Za-z0-9._:-]{16,128}$`。
pub(crate) fn is_valid_checkin_device_id(value: &str) -> bool {
    (16..=128).contains(&value.len())
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b':' | b'-'))
}

/// 前端看到的账号状态
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AccountStatus {
    pub signed_in: bool,
    pub user: Option<AccountUser>,
    /// 登录记在系统凭据库里，重启应用后仍是登录状态；false 表示只在内存里
    pub remembered: bool,
    /// 密码已通过，正等两步验证码
    pub two_factor_pending: bool,
    /// 网关主机名
    pub host: String,
    /// 当前激活的网关站点 origin（可能已回退到 `.cn` 备用域）
    pub effective_origin: String,
    /// 用户手动固定的网关站点 origin；`None` 表示自动选优
    pub preferred_origin: Option<String>,
    /// 所有可用的候选网关站点 origin 列表
    pub available_origins: Vec<String>,
    /// 凭据库瞬时不可用时由镜像切线回退生成的快照；前端收到 `true` 时不应覆盖既有 `signedIn` 缓存
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub transient_snapshot: bool,
}

/// 每次登录（或从凭据库恢复）一个新编号，刷新时不变：用来认出「还是不是同一次登录」，
/// 免得退出又换了账号之后，旧请求被 401 重试时用新账号的令牌重发。
fn next_session_id() -> u64 {
    static NEXT: AtomicU64 = AtomicU64::new(1);
    NEXT.fetch_add(1, Ordering::Relaxed)
}

#[derive(Clone)]
pub(crate) struct Session {
    id: u64,
    access_token: Option<String>,
    access_expires_at: Option<Instant>,
    refresh_token: Option<String>,
    pub(crate) user: Option<AccountUser>,
    remembered: bool,
}

/// 不打印令牌
impl std::fmt::Debug for Session {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Session")
            .field("id", &self.id)
            .field("has_access_token", &self.access_token.is_some())
            .field("has_refresh_token", &self.refresh_token.is_some())
            .field("user", &self.user)
            .field("remembered", &self.remembered)
            .finish()
    }
}

impl Session {
    fn from_tokens(
        id: u64,
        tokens: AuthTokens,
        user: Option<AccountUser>,
        remembered: bool,
        now: Instant,
    ) -> Self {
        Self {
            id,
            access_expires_at: tokens.expires_in.filter(|secs| *secs > 0).and_then(|secs| {
                now.checked_add(Duration::from_secs(secs.min(MAX_TOKEN_TTL_SECS)))
            }),
            access_token: Some(tokens.access_token),
            refresh_token: tokens.refresh_token.filter(|t| !t.is_empty()),
            user,
            remembered,
        }
    }

    /// 还能直接用的访问令牌：能续期的会话在到期前 [`REFRESH_MARGIN`] 就先刷新；
    /// 不能续期的（网关没给刷新令牌）用到真正过期为止。到期时间未知的一直用，直到网关回 401。
    fn usable_access_token(&self, now: Instant) -> Option<&str> {
        let token = self.access_token.as_deref()?;
        let margin = if self.refresh_token.is_some() {
            REFRESH_MARGIN
        } else {
            Duration::ZERO
        };
        match self.access_expires_at {
            Some(expires_at) if now.checked_add(margin).is_none_or(|t| t >= expires_at) => None,
            _ => Some(token),
        }
    }

    #[cfg(test)]
    fn without_access_token(self) -> Self {
        Self {
            access_token: None,
            access_expires_at: None,
            ..self
        }
    }

    pub(crate) fn id(&self) -> u64 {
        self.id
    }

    pub(crate) fn refresh_token(&self) -> Option<&str> {
        self.refresh_token.as_deref()
    }
}

#[derive(Default)]
pub(crate) struct SessionState {
    /// 已经试过从索引和凭据库恢复上次的登录
    pub(crate) loaded: bool,
    pub(crate) session: Option<Session>,
    /// 等两步验证码的临时令牌（只在后端，不给前端）
    pub(crate) pending_two_factor: Option<String>,
    /// 应用内 MCP 授权确认中冻存的 authorize 请求（按随机 handle 索引，退出或切号时清空）
    pub(crate) pending_mcp_consents:
        std::collections::HashMap<String, super::mcp::FrozenMcpAuthorize>,
    /// 最近一次失败了、但没让会话失效的刷新（断网、超时、限流、5xx）
    last_refresh_failure: Option<(Instant, RelayError)>,
    /// 最近一次凭据库临时读取失败的时间（不永久锁死 `loaded`，允许短退避后重试恢复）
    last_load_failure: Option<Instant>,
}

impl SessionState {
    pub(crate) fn has_transient_load_failure(&self) -> bool {
        !self.loaded && self.last_load_failure.is_some()
    }
}

/// 不打印令牌
impl std::fmt::Debug for SessionState {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SessionState")
            .field("loaded", &self.loaded)
            .field("session", &self.session)
            .field("two_factor_pending", &self.pending_two_factor.is_some())
            .field("pending_mcp_consents", &self.pending_mcp_consents.len())
            .finish()
    }
}

enum LoadOutcome {
    Loaded(Session),
    Empty,
    TransientError,
}

enum ReadIndexError {
    Io(std::io::Error),
    Corrupt(serde_json::Error),
}

/// 索引文件：只记登录的是哪个账号，不含任何令牌
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SessionIndex {
    version: u32,
    host: String,
    user: AccountUser,
    signed_in_at: String,
}

/// 记住的登录放在哪：索引文件 + 系统凭据库里的刷新令牌。
#[derive(Clone)]
pub(crate) struct SessionStore {
    /// `None` = 应用数据目录下的 [`INDEX_FILE`]（每次现取，跟随数据目录设置）
    index_path: Option<PathBuf>,
    secrets: Option<Arc<dyn SecretStore>>,
    host: String,
}

impl SessionStore {
    pub(crate) fn new(
        index_path: Option<PathBuf>,
        secrets: Option<Box<dyn SecretStore>>,
        host: String,
    ) -> Self {
        Self {
            index_path,
            secrets: secrets.map(Arc::from),
            host,
        }
    }

    pub(crate) fn host(&self) -> &str {
        &self.host
    }

    fn index_path(&self) -> PathBuf {
        self.index_path
            .clone()
            .unwrap_or_else(|| crate::config::get_app_config_dir().join(INDEX_FILE))
    }

    fn device_id_path(&self) -> PathBuf {
        match &self.index_path {
            Some(path) => path
                .parent()
                .map(|dir| dir.join(DEVICE_ID_FILE))
                .unwrap_or_else(|| PathBuf::from(DEVICE_ID_FILE)),
            None => crate::config::get_app_config_dir().join(DEVICE_ID_FILE),
        }
    }

    /// 读取或首次原子生成稳定的安装级签到设备 UUID（与账号无关，`forget()` 不会删除）。
    pub(crate) fn load_or_create_device_id(&self) -> String {
        let path = self.device_id_path();
        if let Ok(raw) = std::fs::read_to_string(&path) {
            let trimmed = raw.trim();
            if is_valid_checkin_device_id(trimmed) {
                return trimmed.to_string();
            }
        }
        let generated = uuid::Uuid::new_v4().to_string();
        if let Some(parent) = path.parent() {
            if let Err(e) = std::fs::create_dir_all(parent) {
                log::warn!("relay account: cannot create dir for checkin device id: {e}");
                return generated;
            }
        }
        if let Err(e) = crate::config::atomic_write_private(&path, generated.as_bytes()) {
            log::warn!("relay account: cannot persist checkin device id: {e}");
        }
        generated
    }

    /// 上次记住的登录：索引和凭据都在才算，访问令牌要现刷。
    fn load(&self) -> LoadOutcome {
        let index = match self.read_index() {
            Ok(Some(index)) => index,
            Ok(None) => return LoadOutcome::Empty,
            // 索引文件遭遇瞬时 I/O 错误（如暂时不可读、文件被占用等）：保留系统凭据库里的凭据与索引，
            // 返回 TransientError 以便短退避后重试恢复，绝不误清空已保存的登录。
            Err(ReadIndexError::Io(e)) => {
                log::warn!("relay account: transient I/O error reading sign-in index, keeping saved credentials: {e}");
                return LoadOutcome::TransientError;
            }
            Err(ReadIndexError::Corrupt(e)) => {
                log::warn!("relay account: corrupt sign-in index, forgetting it: {e}");
                self.forget();
                return LoadOutcome::Empty;
            }
        };
        if index.version != INDEX_VERSION || index.host != self.host {
            self.forget();
            return LoadOutcome::Empty;
        }
        let Some(secrets) = &self.secrets else {
            self.forget();
            return LoadOutcome::Empty;
        };
        match secrets.read() {
            Ok(Some(token)) if secrets::is_storable(&token) => LoadOutcome::Loaded(Session {
                id: next_session_id(),
                access_token: None,
                access_expires_at: None,
                refresh_token: Some(token),
                user: Some(index.user),
                remembered: true,
            }),
            Ok(_) => {
                self.forget();
                LoadOutcome::Empty
            }
            // 凭据库暂时读不了：不删索引、也不把状态锁死为 loaded=true，短退避后再试
            Err(e) => {
                log::warn!("relay account: cannot read the saved sign-in: {e}");
                LoadOutcome::TransientError
            }
        }
    }

    /// 登录后记住；返回是否记住了（存进了系统凭据库）。
    fn remember(&self, user: Option<&AccountUser>, refresh_token: Option<&str>) -> bool {
        let (Some(user), Some(token), Some(secrets)) = (user, refresh_token, &self.secrets) else {
            self.forget();
            return false;
        };
        if !secrets::is_storable(token) {
            log::warn!("relay account: refresh token has unexpected characters, not saving it");
            self.forget();
            return false;
        }
        // 先确保配置目录已存在，避免 Windows/macOS 首次写凭据时 `canonicalize` 失败导致作用域哈希漂移。
        if let Some(parent) = self.index_path().parent() {
            if let Err(e) = std::fs::create_dir_all(parent) {
                log::warn!(
                    "relay account: cannot create config dir before saving credentials: {e}"
                );
                self.forget();
                return false;
            }
        }
        if let Err(e) = secrets.write(token) {
            log::warn!("relay account: cannot save the sign-in to the credential store: {e}");
            self.forget();
            return false;
        }
        let index = SessionIndex {
            version: INDEX_VERSION,
            host: self.host.clone(),
            user: user.clone(),
            signed_in_at: chrono::Utc::now().to_rfc3339(),
        };
        if let Err(e) = self.write_index(&index) {
            log::warn!("relay account: cannot write the sign-in index: {e}");
            self.forget();
            return false;
        }
        true
    }

    /// 刷新后换上新的刷新令牌；`forget_on_error` 为 `true`（常规路径）时存不进去就把记住的登录
    /// 整个删掉，免得下次启动拿已失效旧令牌重放；为 `false`（托盘只读软鉴权）时遇瞬时凭据库写入失败
    /// 不删除已存会话，由调用方在内存中保留新令牌并记录告警。
    fn replace_refresh_token_with_policy(
        &self,
        refresh_token: &str,
        forget_on_error: bool,
    ) -> bool {
        if let Some(secrets) = &self.secrets {
            if secrets::is_storable(refresh_token) {
                match secrets.write(refresh_token) {
                    Ok(()) => return true,
                    Err(e) => log::warn!("relay account: cannot save the rotated sign-in: {e}"),
                }
            }
        }
        if forget_on_error {
            self.forget();
        } else {
            log::warn!(
                "relay account: soft-auth failed to persist rotated refresh token; preserving stored session and keeping rotated token in memory"
            );
        }
        false
    }

    /// 删掉记住的登录（凭据和索引），尽力而为。
    pub(crate) fn forget(&self) {
        if let Some(secrets) = &self.secrets {
            if let Err(e) = secrets.delete() {
                log::warn!("relay account: cannot delete the saved sign-in: {e}");
            }
        }
        match std::fs::remove_file(self.index_path()) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => log::warn!("relay account: cannot delete the sign-in index: {e}"),
        }
    }

    fn read_index(&self) -> Result<Option<SessionIndex>, ReadIndexError> {
        match std::fs::read(self.index_path()) {
            Ok(bytes) => serde_json::from_slice(&bytes)
                .map(Some)
                .map_err(ReadIndexError::Corrupt),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(ReadIndexError::Io(e)),
        }
    }

    fn write_index(&self, index: &SessionIndex) -> anyhow::Result<()> {
        let path = self.index_path();
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let bytes = serde_json::to_vec_pretty(index)?;
        crate::config::atomic_write_private(&path, &bytes)?;
        Ok(())
    }
}

/// 网关回的令牌能不能用：访问令牌要放进请求头。
pub(crate) fn check_tokens(tokens: &AuthTokens) -> Result<(), RelayError> {
    let access = tokens.access_token.as_str();
    let header_safe = access.bytes().all(|b| b.is_ascii_graphic());
    if access.is_empty() || access.len() > MAX_ACCESS_TOKEN_LEN || !header_safe {
        return Err(RelayError::new(
            RelayErrorKind::UnexpectedResponse,
            "gateway returned an unusable access token",
        ));
    }
    Ok(())
}

/// 刷新被拒的这些情况会话已经没救了（令牌失效、被吊销、账号停用……），要重新登录；
/// 断网、限流、5xx 保留会话，下次再试。400、403 只在带网关原因码时才算：没有原因码的
/// 可能是边缘限流或防火墙的页面，不能因此把记住的登录删掉。
fn ends_session(error: &RelayError) -> bool {
    match error.status {
        Some(401) => true,
        Some(400 | 403) => error.reason.is_some(),
        _ => false,
    }
}

impl RelayAccount {
    /// 将系统凭据库/索引文件读取移到阻塞线程池，仅在加载完成写入内存状态时短时持 `state` 锁。
    /// 锁顺序严格遵循 `refresh_gate -> store_gate -> state`，杜绝阻塞 I/O 与跨 `.await` 持锁。
    pub(crate) async fn ensure_loaded_async(&self) {
        {
            let state = self.state.lock().await;
            if state.loaded
                || state
                    .last_load_failure
                    .is_some_and(|at| at.elapsed() < LOAD_FAILURE_RETRY)
            {
                return;
            }
        }
        let _store_guard = self.store_gate.lock().await;
        {
            let state = self.state.lock().await;
            if state.loaded
                || state
                    .last_load_failure
                    .is_some_and(|at| at.elapsed() < LOAD_FAILURE_RETRY)
            {
                return;
            }
        }
        let store = self.store.clone();
        let outcome = tokio::task::spawn_blocking(move || store.load())
            .await
            .unwrap_or_else(|e| {
                log::warn!("relay account: failed to restore saved session: {e}");
                LoadOutcome::TransientError
            });
        let mut state = self.state.lock().await;
        if !state.loaded {
            match outcome {
                LoadOutcome::Loaded(session) => {
                    state.loaded = true;
                    state.last_load_failure = None;
                    if state.session.is_none() {
                        state.session = Some(session);
                    }
                }
                LoadOutcome::Empty => {
                    state.loaded = true;
                    state.last_load_failure = None;
                }
                LoadOutcome::TransientError => {
                    state.last_load_failure = Some(Instant::now());
                }
            }
        }
    }

    pub(crate) fn status_of(&self, state: &SessionState) -> AccountStatus {
        let signed_in = state.session.is_some();
        let user = state.session.as_ref().and_then(|s| s.user.clone());
        let label = user.as_ref().map(|u| {
            if !u.email.trim().is_empty() {
                u.email.clone()
            } else {
                u.username.clone()
            }
        });
        crate::tray::update_luchikey_summary(signed_in, label, None);
        AccountStatus {
            signed_in,
            user,
            remembered: state.session.as_ref().is_some_and(|s| s.remembered),
            two_factor_pending: state.pending_two_factor.is_some(),
            host: self.store.host().to_string(),
            effective_origin: self.client.effective_origin().to_string(),
            preferred_origin: self.client.preferred_origin().map(str::to_string),
            available_origins: self.client.available_origins().to_vec(),
            transient_snapshot: false,
        }
    }

    /// 当前账号状态（第一次调用时恢复上次记住的登录，不发网络请求）。
    #[cfg_attr(not(test), allow(dead_code))]
    pub async fn status(&self) -> AccountStatus {
        self.ensure_loaded_async().await;
        let state = self.state.lock().await;
        self.status_of(&state)
    }

    /// 供前端状态查询使用：凭据库或索引文件发生瞬时锁定/IO 忙时返回结构化错误
    /// `credential_store_transient`，而不是静默返回 `signedIn: false` 误踢回登录页。
    pub async fn status_result(&self) -> Result<AccountStatus, RelayError> {
        self.ensure_loaded_async().await;
        let state = self.state.lock().await;
        if !state.loaded && state.last_load_failure.is_some() {
            return Err(RelayError::credential_store_transient());
        }
        Ok(self.status_of(&state))
    }

    /// 供已成功的镜像切线在遇瞬时凭据库锁定时回退返回当前镜像状态快照（不覆盖托盘登录摘要）。
    pub(crate) async fn status_result_or_origin_snapshot(&self) -> AccountStatus {
        match self.status_result().await {
            Ok(status) => status,
            Err(err) => {
                log::warn!(
                    "relay account: status_result unavailable after origin switch ({err}); returning current mirror state snapshot"
                );
                let state = self.state.lock().await;
                AccountStatus {
                    signed_in: state.session.is_some(),
                    user: state.session.as_ref().and_then(|s| s.user.clone()),
                    remembered: state.session.as_ref().is_some_and(|s| s.remembered),
                    two_factor_pending: state.pending_two_factor.is_some(),
                    host: self.store.host().to_string(),
                    effective_origin: self.client.effective_origin().to_string(),
                    preferred_origin: self.client.preferred_origin().map(str::to_string),
                    available_origins: self.client.available_origins().to_vec(),
                    transient_snapshot: true,
                }
            }
        }
    }

    /// 用登录、两步验证或注册拿到的令牌建立会话，取代原来的（凭据存储落阻塞线程池）。
    pub(crate) async fn establish_async(
        &self,
        tokens: AuthTokens,
        expected_pending_2fa: Option<&str>,
    ) -> Result<AccountStatus, RelayError> {
        self.ensure_loaded_async().await;
        let _store_guard = self.store_gate.lock().await;
        if let Some(expected) = expected_pending_2fa {
            let mut state = self.state.lock().await;
            if state.pending_two_factor.as_deref() != Some(expected) {
                return Err(RelayError::new(
                    RelayErrorKind::TwoFactorExpired,
                    "the sign-in was restarted",
                ));
            }
            // 在写凭据库之前原子消费 pending_two_factor，避免过期 2FA 覆盖并误删已有账号凭据。
            state.pending_two_factor = None;
        }
        let user = tokens.user.clone();
        let next_user_id = user.as_ref().map(|u| u.id);
        let refresh = tokens.refresh_token.clone();
        let store = self.store.clone();
        let user_for_store = user.clone();
        let remembered = tokio::task::spawn_blocking(move || {
            store.remember(user_for_store.as_ref(), refresh.as_deref())
        })
        .await
        .unwrap_or(false);

        let mut state = self.state.lock().await;
        let prev_user_id = state
            .session
            .as_ref()
            .and_then(|s| s.user.as_ref())
            .map(|u| u.id);
        let switched_account = prev_user_id.is_some_and(|pid| Some(pid) != next_user_id);
        if switched_account {
            super::mcp::clear_pending_mcp_authorize_link();
            crate::commands::clear_saved_invoice_paths();
            self.mark_console_clear_needed();
        }
        state.loaded = true;
        state.last_load_failure = None;
        state.pending_two_factor = None;
        state.pending_mcp_consents.clear();
        state.last_refresh_failure = None;
        state.session = Some(Session::from_tokens(
            next_session_id(),
            tokens,
            user,
            remembered,
            Instant::now(),
        ));
        let status = self.status_of(&state);
        drop(state);
        if switched_account {
            #[cfg(not(test))]
            let _ = tokio::task::spawn_blocking(crate::commands::clear_pending_secret).await;
        }
        Ok(status)
    }

    fn clear_session_fields(state: &mut SessionState) {
        state.session = None;
        state.pending_two_factor = None;
        state.pending_mcp_consents.clear();
        state.last_refresh_failure = None;
        super::mcp::clear_pending_mcp_authorize_link();
        crate::commands::clear_saved_invoice_paths();
        crate::tray::update_luchikey_summary(false, None, None);
    }

    /// 返回当前已登录会话 ID；凭据库临时读取失败时返回 `credential_store_transient`。
    pub(crate) async fn current_session_id(&self) -> Result<u64, RelayError> {
        self.ensure_loaded_async().await;
        let state = self.state.lock().await;
        if state.has_transient_load_failure() {
            return Err(RelayError::credential_store_transient());
        }
        state
            .session
            .as_ref()
            .map(|s| s.id)
            .ok_or_else(RelayError::not_signed_in)
    }

    async fn forget_store_blocking(&self) {
        let store = self.store.clone();
        let _ = tokio::task::spawn_blocking(move || {
            store.forget();
            #[cfg(not(test))]
            crate::commands::clear_pending_secret();
        })
        .await;
    }

    /// 退出登录用：先发出刷新中止信号打断在途 `/auth/refresh` 避免弱网阻塞 15s+，
    /// 再按 `refresh_gate -> store_gate -> state` 持锁取出最新刷新令牌并清除本机内存与凭据库，
    /// 避免并发刷新已换出新 refresh_token 却被登出漏掉注销。
    pub(crate) async fn take_refresh_token_and_forget_async(&self) -> Option<String> {
        self.ensure_loaded_async().await;
        struct LogoutProgressGuard<'a>(&'a std::sync::atomic::AtomicUsize);
        impl Drop for LogoutProgressGuard<'_> {
            fn drop(&mut self) {
                self.0.fetch_sub(1, Ordering::AcqRel);
            }
        }
        self.logout_in_progress.fetch_add(1, Ordering::AcqRel);
        let _logout_guard = LogoutProgressGuard(&self.logout_in_progress);
        self.refresh_abort_tx
            .send_modify(|epoch| *epoch = epoch.wrapping_add(1));

        let _refresh_guard = self.refresh_gate.lock().await;
        let _store_guard = self.store_gate.lock().await;
        let (refresh_token, had_session) = {
            let mut state = self.state.lock().await;
            let had_session = state.session.is_some();
            let token = state
                .session
                .as_ref()
                .and_then(|s| s.refresh_token().map(str::to_string));
            Self::clear_session_fields(&mut state);
            (token, had_session)
        };
        if had_session {
            self.mark_console_clear_needed();
        }
        self.forget_store_blocking().await;
        refresh_token
    }

    /// 仅当当前会话 id 仍等于 `expected_id` 时忘掉本机登录。
    pub(crate) async fn forget_session_if_id(&self, expected_id: u64) -> bool {
        let _store_guard = self.store_gate.lock().await;
        let matched = {
            let mut state = self.state.lock().await;
            let same = state
                .session
                .as_ref()
                .is_some_and(|session| session.id() == expected_id);
            if same {
                Self::clear_session_fields(&mut state);
            }
            same
        };
        if matched {
            self.mark_console_clear_needed();
            self.forget_store_blocking().await;
        }
        matched
    }

    /// 仅当当前访问令牌仍为 `rejected` 时忘掉本机登录。
    async fn forget_if_access_token_matches(&self, rejected: &str) {
        let _store_guard = self.store_gate.lock().await;
        let matched = {
            let mut state = self.state.lock().await;
            let still_current = state
                .session
                .as_ref()
                .and_then(|s| s.access_token.as_deref())
                == Some(rejected);
            if still_current {
                Self::clear_session_fields(&mut state);
            }
            still_current
        };
        if matched {
            self.mark_console_clear_needed();
            self.forget_store_blocking().await;
        }
    }

    /// 重设密码后：仅当当前登录邮箱一致时清除本机会话。
    pub(crate) async fn forget_if_email_matches(&self, email: &str) -> bool {
        self.ensure_loaded_async().await;
        let _store_guard = self.store_gate.lock().await;
        let matched = {
            let mut state = self.state.lock().await;
            let same_account = state
                .session
                .as_ref()
                .and_then(|session| session.user.as_ref())
                .is_some_and(|user| user.email.eq_ignore_ascii_case(email));
            if same_account {
                Self::clear_session_fields(&mut state);
            }
            same_account
        };
        if matched {
            self.mark_console_clear_needed();
            self.forget_store_blocking().await;
        }
        matched
    }

    /// 带访问令牌的请求。网关回 401 时刷新一次再试一次；还是 401 就当登录已失效。
    /// 401 是在认证这一步被拒、请求没被处理，所以重试新建 Key 这类请求也不会重复。
    pub(crate) async fn authed<T: DeserializeOwned>(
        &self,
        request: ApiRequest,
    ) -> Result<T, RelayError> {
        let (value, _) = self.authed_with_session(request).await?;
        Ok(value)
    }

    /// 绑定指定 `expected_session_id` 的认证请求：发请求前与 401 重试前若发生切号或登出，立即拒绝。
    pub(crate) async fn authed_for_session<T: DeserializeOwned>(
        &self,
        expected_session_id: u64,
        request: ApiRequest,
    ) -> Result<T, RelayError> {
        let token = self
            .access_token_for_session(Some(expected_session_id))
            .await?
            .0;
        match self.client.send(&request, Some(&token)).await {
            Err(error) if error.is_unauthorized() => {}
            other => return other,
        }
        let token = self
            .refresh_after_unauthorized(&token, expected_session_id)
            .await?;
        match self.client.send(&request, Some(&token)).await {
            Err(error) if error.is_unauthorized() => {
                log::info!("relay account: gateway keeps rejecting the session ({error})");
                self.forget_if_access_token_matches(&token).await;
                Err(RelayError {
                    kind: RelayErrorKind::SessionExpired,
                    ..error
                })
            }
            other => other,
        }
    }

    /// 同 [`Self::authed`]，同时返回实际承载该请求的 `session_id`，供事后按会话精确登出。
    pub(crate) async fn authed_with_session<T: DeserializeOwned>(
        &self,
        request: ApiRequest,
    ) -> Result<(T, u64), RelayError> {
        let (token, session_id) = self.access_token_for_session(None).await?;
        match self.client.send(&request, Some(&token)).await {
            Err(error) if error.is_unauthorized() => {}
            other => return other.map(|value| (value, session_id)),
        }
        let token = self.refresh_after_unauthorized(&token, session_id).await?;
        match self.client.send(&request, Some(&token)).await {
            Err(error) if error.is_unauthorized() => {
                log::info!("relay account: gateway keeps rejecting the session ({error})");
                self.forget_if_access_token_matches(&token).await;
                Err(RelayError {
                    kind: RelayErrorKind::SessionExpired,
                    ..error
                })
            }
            other => other.map(|value| (value, session_id)),
        }
    }

    /// 可选鉴权请求（如 `/model-plaza`、`/model-plaza/performance`）：已登录时走正常鉴权路径，
    /// 未登录时匿名直发请求。
    pub(crate) async fn optional_authed<T: DeserializeOwned>(
        &self,
        request: ApiRequest,
    ) -> Result<T, RelayError> {
        self.ensure_loaded_async().await;
        let has_session = {
            let state = self.state.lock().await;
            state.session.is_some()
        };
        if has_session {
            self.authed(request).await
        } else {
            self.client.send(&request, None).await
        }
    }

    /// 供托盘只读后台轮询使用的软鉴权路径（不触发登出）：
    /// - 若有可用访问令牌则直接请求；若无则尝试单飞刷新；
    /// - 遇到 401 或刷新被拒时 **绝不** 清除内存会话或删除系统凭据库中的已保存会话，
    ///   仅返回带 `status: Some(401)` 的结构化 `SessionExpired` 错误，供托盘展示重登/重试提示。
    pub(crate) async fn authed_read_only_no_logout<T: DeserializeOwned>(
        &self,
        request: ApiRequest,
    ) -> Result<T, RelayError> {
        let (value, _) = self
            .authed_read_only_no_logout_with_session(request)
            .await?;
        Ok(value)
    }

    pub(crate) async fn optional_authed_read_only_no_logout<T: DeserializeOwned>(
        &self,
        request: ApiRequest,
    ) -> Result<T, RelayError> {
        self.ensure_loaded_async().await;
        let has_session = {
            let state = self.state.lock().await;
            state.session.is_some()
        };
        if has_session {
            self.authed_read_only_no_logout(request).await
        } else {
            self.client.send(&request, None).await
        }
    }

    pub(crate) async fn authed_read_only_no_logout_with_session<T: DeserializeOwned>(
        &self,
        request: ApiRequest,
    ) -> Result<(T, u64), RelayError> {
        let (token, session_id) = self.access_token_for_session_soft(None).await?;
        match self.client.send(&request, Some(&token)).await {
            Err(error) if error.is_unauthorized() => {}
            other => return other.map(|value| (value, session_id)),
        }
        let token = self
            .refresh_singleflight_with_policy(Some(session_id), Some(&token), false)
            .await?
            .0;
        match self.client.send(&request, Some(&token)).await {
            Err(error) if error.is_unauthorized() => {
                log::info!(
                    "relay account: read-only soft-auth received 401; preserving stored session ({error})"
                );
                Err(soft_unauthorized_error(error))
            }
            other => other.map(|value| (value, session_id)),
        }
    }

    /// 带访问令牌的二进制下载请求（发票 PDF/原件、用量 CSV 导出）：401 时刷新一次再试一次，
    /// 访问令牌绝不暴露给前端；同时返回实际承载该请求的 `session_id` 供本地路径白名单隔离。
    pub(crate) async fn authed_binary(
        &self,
        method: reqwest::Method,
        path: &str,
        query: &[(String, String)],
        max_bytes: usize,
        timeout: Duration,
    ) -> Result<(BinaryResponse, u64), RelayError> {
        let (token, session_id) = self.access_token_for_session(None).await?;
        match self
            .client
            .send_binary_with_query(
                method.clone(),
                path,
                query,
                Some(&token),
                max_bytes,
                timeout,
            )
            .await
        {
            Err(error) if error.is_unauthorized() => {}
            other => return other.map(|resp| (resp, session_id)),
        }
        let token = self.refresh_after_unauthorized(&token, session_id).await?;
        match self
            .client
            .send_binary_with_query(method, path, query, Some(&token), max_bytes, timeout)
            .await
        {
            Err(error) if error.is_unauthorized() => {
                log::info!("relay account: gateway keeps rejecting the session ({error})");
                self.forget_if_access_token_matches(&token).await;
                Err(RelayError {
                    kind: RelayErrorKind::SessionExpired,
                    ..error
                })
            }
            other => other.map(|resp| (resp, session_id)),
        }
    }

    /// 能用的访问令牌和这次登录的编号（到期了先走单飞刷新，不持 `state` 锁等网络与磁盘）。
    async fn access_token_for_session(
        &self,
        expected_session_id: Option<u64>,
    ) -> Result<(String, u64), RelayError> {
        self.access_token_for_session_with_policy(expected_session_id, true)
            .await
    }

    async fn access_token_for_session_soft(
        &self,
        expected_session_id: Option<u64>,
    ) -> Result<(String, u64), RelayError> {
        self.access_token_for_session_with_policy(expected_session_id, false)
            .await
    }

    async fn access_token_for_session_with_policy(
        &self,
        expected_session_id: Option<u64>,
        clear_on_auth_failure: bool,
    ) -> Result<(String, u64), RelayError> {
        self.ensure_loaded_async().await;
        {
            let state = self.state.lock().await;
            if !state.loaded && state.last_load_failure.is_some() {
                return Err(RelayError::credential_store_transient());
            }
            let session = state
                .session
                .as_ref()
                .ok_or_else(RelayError::not_signed_in)?;
            if expected_session_id.is_some_and(|eid| eid != session.id) {
                return Err(RelayError::new(
                    RelayErrorKind::SessionExpired,
                    "signed in to another account meanwhile",
                ));
            }
            if let Some(token) = session.usable_access_token(Instant::now()) {
                return Ok((token.to_string(), session.id));
            }
        }
        self.refresh_singleflight_with_policy(expected_session_id, None, clear_on_auth_failure)
            .await
    }

    /// 网关拒了 `rejected` 这个访问令牌：别的请求已经刷新过就用新的，否则单飞刷新。
    /// 期间退出又登录了（不是 `session_id` 这次登录了）就不重试：请求是替上一个账号发的。
    pub(super) async fn refresh_after_unauthorized(
        &self,
        rejected: &str,
        session_id: u64,
    ) -> Result<String, RelayError> {
        let (token, _) = self
            .refresh_singleflight_with_policy(Some(session_id), Some(rejected), true)
            .await?;
        Ok(token)
    }

    /// 冷启动后台预热（在全局 HTTP 客户端就绪后调用）：
    /// 若本机已记住登录且尚未拥有有效访问令牌，先复用健康表或并发竞速探测可达镜像域（2.5s），
    /// 再以软鉴权策略触发一次非阻塞预刷新（不因瞬时错误误登出），消除首屏查询撞上黑洞主域的风险。
    pub(crate) async fn warm_cold_start_session(&self) {
        self.ensure_loaded_async().await;
        let should_warm = {
            let state = self.state.lock().await;
            state.session.as_ref().is_some_and(|session| {
                session.refresh_token().is_some()
                    && session.usable_access_token(Instant::now()).is_none()
            })
        };
        if !should_warm {
            return;
        }
        self.client.ensure_origin_ready_for_cold_refresh().await;
        if let Err(err) = self
            .refresh_singleflight_with_policy(None, None, false)
            .await
        {
            log::debug!("relay account: background cold-start pre-refresh skipped/failed: {err}");
        }
    }

    /// 通过独立 `refresh_gate` 保证单飞刷新，仅在读出上下文或回写结果时短时持 `state` 锁。
    /// 当 `clear_on_auth_failure == false`（托盘只读软鉴权）时，任何 401/刷新被拒都不会清除内存会话或凭据库。
    async fn refresh_singleflight_with_policy(
        &self,
        expected_session_id: Option<u64>,
        rejected: Option<&str>,
        clear_on_auth_failure: bool,
    ) -> Result<(String, u64), RelayError> {
        let _refresh_guard = self.refresh_gate.lock().await;
        let mut abort_rx = self.refresh_abort_tx.subscribe();
        if self.logout_in_progress.load(Ordering::Acquire) > 0 {
            return Err(RelayError::session_expired());
        }
        let (session_id, refresh_token, user, remembered) = {
            let mut state = self.state.lock().await;
            if !state.loaded && state.last_load_failure.is_some() {
                return Err(RelayError::credential_store_transient());
            }
            let Some(session) = state.session.as_mut() else {
                return Err(RelayError::not_signed_in());
            };
            if expected_session_id.is_some_and(|eid| eid != session.id) {
                return Err(RelayError::new(
                    RelayErrorKind::SessionExpired,
                    "signed in to another account meanwhile",
                ));
            }
            let session_id = session.id;
            if let Some(rejected_tok) = rejected {
                if session.access_token.as_deref() != Some(rejected_tok) {
                    if let Some(fresh) = session.usable_access_token(Instant::now()) {
                        return Ok((fresh.to_string(), session_id));
                    }
                } else if clear_on_auth_failure {
                    session.access_token = None;
                    session.access_expires_at = None;
                }
            } else if let Some(fresh) = session.usable_access_token(Instant::now()) {
                return Ok((fresh.to_string(), session_id));
            }

            let Some(refresh_token) = session.refresh_token.clone() else {
                drop(state);
                if clear_on_auth_failure {
                    self.forget_session_if_id(session_id).await;
                    return Err(RelayError::session_expired());
                }
                return Err(soft_unauthorized_error(RelayError::session_expired()));
            };
            let user = session.user.clone();
            let remembered = session.remembered;
            if let Some((failed_at, error)) = &state.last_refresh_failure {
                if failed_at.elapsed() < REFRESH_FAILURE_REUSE {
                    return Err(error.clone());
                }
            }
            (session_id, refresh_token, user, remembered)
        };

        // 冷刷新且仍停在未固定/未验活的主域时，先复用代理健康表或跑 2.5s 并发选优，
        // 避免非幂等 POST /auth/refresh 直接撞上黑洞主域干等 7s 超时。
        if self.client.needs_cold_refresh_origin_probe() {
            tokio::select! {
                biased;
                _ = abort_rx.changed() => {
                    log::info!("relay account: in-flight refresh origin probe cancelled by sign-out");
                    return Err(RelayError::session_expired());
                }
                () = self.client.ensure_origin_ready_for_cold_refresh() => {}
            }
        }

        let request = ApiRequest::post("/auth/refresh", json!({ "refresh_token": refresh_token }))
            .with_timeout(REFRESH_REQUEST_TIMEOUT);
        let send_outcome = tokio::select! {
            biased;
            _ = abort_rx.changed() => {
                log::info!("relay account: in-flight refresh cancelled by sign-out");
                return Err(RelayError::session_expired());
            }
            res = self.client.send::<AuthTokens>(&request, None) => res,
        };
        let tokens = match send_outcome {
            Ok(tokens) => tokens,
            Err(error) if ends_session(&error) => {
                if clear_on_auth_failure {
                    log::info!("relay account: refresh rejected ({error}); signing out");
                    self.forget_session_if_id(session_id).await;
                    return Err(RelayError {
                        kind: RelayErrorKind::SessionExpired,
                        ..error
                    });
                }
                log::info!(
                    "relay account: soft-auth refresh rejected ({error}); preserving stored session"
                );
                return Err(soft_unauthorized_error(error));
            }
            Err(error) => {
                let mut state = self.state.lock().await;
                if state.session.as_ref().is_some_and(|s| s.id == session_id) {
                    state.last_refresh_failure = Some((Instant::now(), error.clone()));
                }
                return Err(error);
            }
        };

        if self.logout_in_progress.load(Ordering::Acquire) > 0 {
            // 刷新恰好在登出请求到达瞬间完成：若服务端已轮换新 refresh_token，仅暂存内存供
            // `take_refresh_token_and_forget_async` 注销最新令牌，随后丢弃本次刷新结果且不落盘。
            if let Some(rotated_rt) = tokens
                .refresh_token
                .as_deref()
                .filter(|t| !t.is_empty())
                .map(str::to_string)
            {
                let mut state = self.state.lock().await;
                if let Some(session) = state.session.as_mut().filter(|s| s.id == session_id) {
                    session.refresh_token = Some(rotated_rt);
                }
            }
            return Err(RelayError::session_expired());
        }

        if let Err(error) = check_tokens(&tokens) {
            if clear_on_auth_failure {
                self.forget_session_if_id(session_id).await;
            }
            return Err(error);
        }

        let _store_guard = self.store_gate.lock().await;
        {
            let state = self.state.lock().await;
            if state.session.as_ref().is_none_or(|s| s.id != session_id) {
                return Err(RelayError::new(
                    RelayErrorKind::SessionExpired,
                    "signed in to another account meanwhile",
                ));
            }
        }

        let rotated = tokens
            .refresh_token
            .as_deref()
            .filter(|t| !t.is_empty())
            .map(str::to_string);
        let store = self.store.clone();
        let preserve_store_on_failure = !clear_on_auth_failure;
        let next_remembered = tokio::task::spawn_blocking(move || match rotated {
            Some(ref r) if remembered => {
                let saved = store.replace_refresh_token_with_policy(r, !preserve_store_on_failure);
                if saved {
                    true
                } else {
                    // 软鉴权遇瞬时凭据库写入失败未删除已存会话，保留 remembered=true 以便后续刷新继续尝试写回。
                    preserve_store_on_failure
                }
            }
            Some(_) => false,
            None => {
                if remembered && !preserve_store_on_failure {
                    store.forget();
                    false
                } else {
                    remembered
                }
            }
        })
        .await
        .unwrap_or(preserve_store_on_failure && remembered);

        let mut state = self.state.lock().await;
        if state.session.as_ref().is_none_or(|s| s.id != session_id) {
            return Err(RelayError::new(
                RelayErrorKind::SessionExpired,
                "signed in to another account meanwhile",
            ));
        }
        state.last_refresh_failure = None;
        let access_token = tokens.access_token.clone();
        let latest_user = tokens
            .user
            .clone()
            .or_else(|| state.session.as_ref().and_then(|s| s.user.clone()))
            .or(user);
        let mut updated_session = Session::from_tokens(
            session_id,
            tokens,
            latest_user,
            next_remembered,
            Instant::now(),
        );
        if updated_session.refresh_token.is_none() && preserve_store_on_failure {
            updated_session.refresh_token = Some(refresh_token);
        }
        state.session = Some(updated_session);
        Ok((access_token, session_id))
    }
}

fn soft_unauthorized_error(error: RelayError) -> RelayError {
    RelayError {
        kind: RelayErrorKind::SessionExpired,
        status: error.status.or(Some(401)),
        reason: error.reason.or_else(|| Some("UNAUTHORIZED".to_string())),
        ..error
    }
}

#[cfg(test)]
impl RelayAccount {
    /// 测试用：当前这次登录的编号
    pub(crate) async fn session_id_for_test(&self) -> Option<u64> {
        self.state.lock().await.session.as_ref().map(|s| s.id)
    }

    /// 测试用：忘掉刚才失败的刷新（不等 [`REFRESH_FAILURE_REUSE`] 过去）
    pub(crate) async fn forget_refresh_failure_for_test(&self) {
        self.state.lock().await.last_refresh_failure = None;
    }

    /// 测试用：让访问令牌立刻到期（下一个请求会先刷新）
    pub(crate) async fn expire_access_token_for_test(&self) {
        let mut state = self.state.lock().await;
        state.session = state.session.take().map(|session| Session {
            access_expires_at: Some(Instant::now()),
            ..session
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tokens(refresh: Option<&str>, expires_in: Option<u64>) -> AuthTokens {
        AuthTokens {
            access_token: "at".into(),
            refresh_token: refresh.map(str::to_string),
            expires_in,
            user: None,
        }
    }

    #[test]
    fn renewable_sessions_refresh_before_expiry() {
        let now = Instant::now();
        let session = Session::from_tokens(1, tokens(Some("rt_1"), Some(3600)), None, false, now);
        assert_eq!(session.usable_access_token(now), Some("at"));
        let near_expiry = now + Duration::from_secs(3600) - REFRESH_MARGIN;
        assert_eq!(session.usable_access_token(near_expiry), None);
    }

    #[test]
    fn sessions_without_refresh_token_last_until_expiry() {
        let now = Instant::now();
        let session = Session::from_tokens(1, tokens(None, Some(3600)), None, false, now);
        let near_expiry = now + Duration::from_secs(3600) - REFRESH_MARGIN;
        assert_eq!(session.usable_access_token(near_expiry), Some("at"));
        assert_eq!(
            session.usable_access_token(now + Duration::from_secs(3600)),
            None
        );
    }

    #[test]
    fn unknown_expiry_is_used_until_rejected() {
        let now = Instant::now();
        let session = Session::from_tokens(1, tokens(Some(""), None), None, false, now);
        assert_eq!(session.refresh_token(), None, "empty refresh token is none");
        assert_eq!(
            session.usable_access_token(now + Duration::from_secs(86_400 * 30)),
            Some("at")
        );
        assert_eq!(
            session.without_access_token().usable_access_token(now),
            None
        );
    }

    #[test]
    fn only_gateway_rejections_end_the_session() {
        let rejected = |status: u16, reason: Option<&str>| {
            RelayError::from_gateway(status, reason.map(str::to_string), "x".into(), None)
        };
        assert!(ends_session(&rejected(401, Some("REFRESH_TOKEN_REUSED"))));
        assert!(ends_session(&rejected(401, None)));
        assert!(ends_session(&rejected(403, Some("USER_NOT_ACTIVE"))));
        assert!(!ends_session(&rejected(403, None)), "edge or firewall page");
        assert!(!ends_session(&rejected(400, None)));
        assert!(!ends_session(&rejected(503, None)));
        assert!(!ends_session(&RelayError::new(
            RelayErrorKind::Network,
            "offline"
        )));
    }

    #[test]
    fn debug_output_never_contains_tokens() {
        let session = Session::from_tokens(
            7,
            AuthTokens {
                access_token: "at-secret".into(),
                refresh_token: Some("rt_secret".into()),
                expires_in: Some(60),
                user: None,
            },
            None,
            true,
            Instant::now(),
        );
        let state = SessionState {
            loaded: true,
            session: Some(session),
            pending_two_factor: Some("tmp-secret".into()),
            pending_mcp_consents: std::collections::HashMap::new(),
            last_refresh_failure: None,
            last_load_failure: None,
        };
        let printed = format!("{state:?}");
        assert!(!printed.contains("secret"), "{printed}");
    }

    #[test]
    fn expires_in_is_capped_and_never_panics_on_huge_values() {
        let now = Instant::now();
        let session =
            Session::from_tokens(1, tokens(Some("rt_1"), Some(u64::MAX)), None, false, now);
        assert_eq!(session.usable_access_token(now), Some("at"));
        assert_eq!(
            session.usable_access_token(now + Duration::from_secs(MAX_TOKEN_TTL_SECS)),
            None
        );
    }

    #[test]
    fn unusable_access_tokens_are_refused() {
        let ok = tokens(None, None);
        assert!(check_tokens(&ok).is_ok());
        for bad in ["", "has space", "line\nbreak"] {
            let bad = AuthTokens {
                access_token: bad.into(),
                ..tokens(None, None)
            };
            assert!(check_tokens(&bad).is_err());
        }
    }

    struct TrackingSecretStore {
        token: Arc<std::sync::Mutex<Option<String>>>,
        delete_calls: Arc<std::sync::atomic::AtomicUsize>,
    }

    impl SecretStore for TrackingSecretStore {
        fn read(&self) -> anyhow::Result<Option<String>> {
            Ok(self.token.lock().unwrap().clone())
        }

        fn write(&self, secret: &str) -> anyhow::Result<()> {
            *self.token.lock().unwrap() = Some(secret.to_string());
            Ok(())
        }

        fn delete(&self) -> anyhow::Result<()> {
            self.delete_calls
                .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            *self.token.lock().unwrap() = None;
            Ok(())
        }
    }

    #[test]
    fn transient_index_io_error_preserves_saved_credentials_and_recovers() {
        let dir = tempfile::tempdir().unwrap();
        let index_path = dir.path().join("relay-account.json");
        // 将 index_path 建为目录，跨平台稳定触发 std::fs::read 的瞬时 I/O 错误
        std::fs::create_dir(&index_path).unwrap();

        let token = Arc::new(std::sync::Mutex::new(Some("rt_saved_token".to_string())));
        let delete_calls = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let store = SessionStore::new(
            Some(index_path.clone()),
            Some(Box::new(TrackingSecretStore {
                token: Arc::clone(&token),
                delete_calls: Arc::clone(&delete_calls),
            })),
            "sub2api.luchikey.com".to_string(),
        );

        assert!(
            matches!(store.load(), LoadOutcome::TransientError),
            "transient index I/O error must return TransientError"
        );
        assert_eq!(
            delete_calls.load(std::sync::atomic::Ordering::SeqCst),
            0,
            "transient index I/O error must not delete saved credentials"
        );
        assert_eq!(
            token.lock().unwrap().as_deref(),
            Some("rt_saved_token"),
            "saved refresh token must stay intact"
        );

        // 瞬时错误恢复后，替换为有效索引文件，能够正常恢复登录
        std::fs::remove_dir(&index_path).unwrap();
        let user: AccountUser = serde_json::from_value(serde_json::json!({
            "id": 42,
            "email": "user@example.com",
            "username": "alice",
            "balance": 10.0,
            "status": "active"
        }))
        .unwrap();
        store
            .write_index(&SessionIndex {
                version: INDEX_VERSION,
                host: "sub2api.luchikey.com".to_string(),
                user,
                signed_in_at: chrono::Utc::now().to_rfc3339(),
            })
            .unwrap();

        match store.load() {
            LoadOutcome::Loaded(session) => {
                assert_eq!(session.refresh_token(), Some("rt_saved_token"));
                assert!(session.remembered);
            }
            _ => panic!("expected session to recover once index becomes readable"),
        }
    }

    #[test]
    fn corrupt_index_json_forgets_saved_credentials() {
        let dir = tempfile::tempdir().unwrap();
        let index_path = dir.path().join("relay-account.json");
        std::fs::write(&index_path, b"{corrupt json").unwrap();

        let token = Arc::new(std::sync::Mutex::new(Some("rt_saved_token".to_string())));
        let delete_calls = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let store = SessionStore::new(
            Some(index_path.clone()),
            Some(Box::new(TrackingSecretStore {
                token: Arc::clone(&token),
                delete_calls: Arc::clone(&delete_calls),
            })),
            "sub2api.luchikey.com".to_string(),
        );

        assert!(matches!(store.load(), LoadOutcome::Empty));
        assert_eq!(delete_calls.load(std::sync::atomic::Ordering::SeqCst), 1);
        assert!(token.lock().unwrap().is_none());
        assert!(!index_path.exists());
    }

    struct FailingSecretStore;

    impl SecretStore for FailingSecretStore {
        fn read(&self) -> anyhow::Result<Option<String>> {
            Err(anyhow::anyhow!("keychain temporarily locked"))
        }

        fn write(&self, _secret: &str) -> anyhow::Result<()> {
            Err(anyhow::anyhow!("keychain temporarily locked"))
        }

        fn delete(&self) -> anyhow::Result<()> {
            Ok(())
        }
    }

    #[tokio::test]
    async fn transient_credential_store_error_returns_structured_error_code() {
        let dir = tempfile::tempdir().unwrap();
        let index_path = dir.path().join("relay-account.json");
        let user: AccountUser = serde_json::from_value(serde_json::json!({
            "id": 7,
            "email": "locked@example.com",
            "username": "locked"
        }))
        .unwrap();
        let store = SessionStore::new(
            Some(index_path.clone()),
            Some(Box::new(FailingSecretStore)),
            "127.0.0.1".to_string(),
        );
        store
            .write_index(&SessionIndex {
                version: INDEX_VERSION,
                host: "127.0.0.1".to_string(),
                user,
                signed_in_at: chrono::Utc::now().to_rfc3339(),
            })
            .unwrap();

        let client = crate::relay_account::GatewayClient::new("http://127.0.0.1:18080").unwrap();
        let account = RelayAccount::new(client, store);

        let err = account.status_result().await.unwrap_err();
        assert_eq!(err.kind, RelayErrorKind::Local);
        assert_eq!(err.reason.as_deref(), Some("credential_store_transient"));
        let serialized = serde_json::to_value(&err).unwrap();
        assert_eq!(serialized["kind"], "local");
        assert_eq!(serialized["reason"], "credential_store_transient");

        // Authed calls also surface credential_store_transient instead of NotSignedIn
        let authed_err = account
            .authed::<serde_json::Value>(ApiRequest::get("/user/dashboard"))
            .await
            .unwrap_err();
        assert_eq!(authed_err.kind, RelayErrorKind::Local);
        assert_eq!(
            authed_err.reason.as_deref(),
            Some("credential_store_transient")
        );
    }

    #[tokio::test]
    async fn authed_binary_refreshes_once_on_401_and_retries() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let srv = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = srv.local_addr().unwrap().port();
        let refresh_hits = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let refresh_hits_c = Arc::clone(&refresh_hits);

        let task = tokio::spawn(async move {
            while let Ok((mut stream, _)) = srv.accept().await {
                let rh = Arc::clone(&refresh_hits_c);
                tokio::spawn(async move {
                    let mut buf = [0u8; 4096];
                    let n = stream.read(&mut buf).await.unwrap_or(0);
                    let req = String::from_utf8_lossy(&buf[..n]);
                    if req.starts_with("POST /api/v1/auth/refresh ") {
                        rh.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                        let body = r#"{"code":0,"message":"ok","data":{"access_token":"at-fresh","refresh_token":"rt_fresh","expires_in":3600,"user":{"id":42,"email":"u@example.com","username":"u"}}}"#;
                        let resp = format!(
                            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                            body.len(),
                            body
                        );
                        let _ = stream.write_all(resp.as_bytes()).await;
                    } else if req.starts_with("GET /api/v1/invoices/7/files/pdf ") {
                        if req.contains("Bearer at-fresh") || req.contains("bearer at-fresh") {
                            let pdf = b"%PDF-1.7\nok";
                            let hdr = format!(
                                "HTTP/1.1 200 OK\r\nContent-Type: application/pdf\r\nContent-Disposition: attachment; filename=\"inv-7.pdf\"\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                                pdf.len()
                            );
                            let _ = stream.write_all(hdr.as_bytes()).await;
                            let _ = stream.write_all(pdf).await;
                        } else {
                            let body = r#"{"code":"TOKEN_EXPIRED","message":"Token has expired"}"#;
                            let resp = format!(
                                "HTTP/1.1 401 Unauthorized\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                                body.len(),
                                body
                            );
                            let _ = stream.write_all(resp.as_bytes()).await;
                        }
                    }
                });
            }
        });

        let dir = tempfile::tempdir().unwrap();
        let store = SessionStore::new(
            Some(dir.path().join("relay-account.json")),
            Some(Box::new(
                super::super::secrets::memory::MemoryStore::default(),
            )),
            "127.0.0.1".to_string(),
        );
        let client =
            crate::relay_account::GatewayClient::new(&format!("http://127.0.0.1:{port}")).unwrap();
        let account = RelayAccount::new(client, store);
        account
            .establish_async(
                AuthTokens {
                    access_token: "at-stale".into(),
                    refresh_token: Some("rt_old".into()),
                    expires_in: Some(3600),
                    user: Some(AccountUser {
                        id: 42,
                        email: "u@example.com".into(),
                        username: "u".into(),
                    }),
                },
                None,
            )
            .await
            .unwrap();

        let (res, sid) = account
            .authed_binary(
                reqwest::Method::GET,
                "/invoices/7/files/pdf",
                &[],
                1024,
                Duration::from_secs(5),
            )
            .await
            .unwrap();
        assert_eq!(sid, account.session_id_for_test().await.unwrap());
        assert_eq!(res.bytes, b"%PDF-1.7\nok");
        assert_eq!(res.filename.as_deref(), Some("inv-7.pdf"));
        assert_eq!(refresh_hits.load(std::sync::atomic::Ordering::SeqCst), 1);

        task.abort();
    }

    #[test]
    fn checkin_device_id_is_stable_across_restarts_and_forgets() {
        let dir = tempfile::tempdir().unwrap();
        let index_path = dir.path().join("relay-account.json");
        let store1 = SessionStore::new(
            Some(index_path.clone()),
            Some(Box::new(
                super::super::secrets::memory::MemoryStore::default(),
            )),
            "sub2api.luchikey.com".to_string(),
        );
        let id1 = store1.load_or_create_device_id();
        assert!(is_valid_checkin_device_id(&id1), "invalid id: {id1}");
        // 登出清理会话不能抹掉安装级设备标识
        store1.forget();
        let store2 = SessionStore::new(
            Some(index_path.clone()),
            Some(Box::new(
                super::super::secrets::memory::MemoryStore::default(),
            )),
            "sub2api.luchikey.com".to_string(),
        );
        assert_eq!(store2.load_or_create_device_id(), id1);
        // 文件被破坏成非法短串时自动重建合规标识
        std::fs::write(dir.path().join(DEVICE_ID_FILE), "bad").unwrap();
        let regenerated = store2.load_or_create_device_id();
        assert!(is_valid_checkin_device_id(&regenerated));
        assert_ne!(regenerated, "bad");
        assert_eq!(store2.load_or_create_device_id(), regenerated);
    }

    #[test]
    fn remember_creates_config_dir_before_writing_secret() {
        use std::sync::atomic::{AtomicBool, Ordering as AtomicOrdering};

        struct CheckDirExistsStore {
            expected_dir: PathBuf,
            dir_existed_on_write: Arc<AtomicBool>,
        }
        impl SecretStore for CheckDirExistsStore {
            fn read(&self) -> anyhow::Result<Option<String>> {
                Ok(None)
            }
            fn write(&self, _value: &str) -> anyhow::Result<()> {
                self.dir_existed_on_write
                    .store(self.expected_dir.is_dir(), AtomicOrdering::SeqCst);
                Ok(())
            }
            fn delete(&self) -> anyhow::Result<()> {
                Ok(())
            }
        }

        let dir = tempfile::tempdir().unwrap();
        let nested = dir.path().join("uncreated-custom-config");
        assert!(!nested.exists());
        let flag = Arc::new(AtomicBool::new(false));
        let store = SessionStore::new(
            Some(nested.join("relay-account.json")),
            Some(Box::new(CheckDirExistsStore {
                expected_dir: nested.clone(),
                dir_existed_on_write: Arc::clone(&flag),
            })),
            "sub2api.luchikey.com".to_string(),
        );
        let user = AccountUser {
            id: 7,
            email: "u@example.com".into(),
            username: "u".into(),
        };
        assert!(store.remember(Some(&user), Some("rt_valid_token_123456")));
        assert!(
            flag.load(AtomicOrdering::SeqCst),
            "config dir must exist before secrets.write runs"
        );
    }

    #[tokio::test]
    async fn stale_or_concurrent_2fa_establish_never_wipes_existing_credentials() {
        use std::sync::Mutex as StdMutex;

        #[derive(Clone, Default)]
        struct SharedMemStore {
            inner: Arc<StdMutex<Option<String>>>,
            write_delay: Option<Duration>,
        }
        impl SecretStore for SharedMemStore {
            fn read(&self) -> anyhow::Result<Option<String>> {
                Ok(self.inner.lock().unwrap().clone())
            }
            fn write(&self, value: &str) -> anyhow::Result<()> {
                if let Some(delay) = self.write_delay {
                    std::thread::sleep(delay);
                }
                *self.inner.lock().unwrap() = Some(value.to_string());
                Ok(())
            }
            fn delete(&self) -> anyhow::Result<()> {
                *self.inner.lock().unwrap() = None;
                Ok(())
            }
        }

        let dir = tempfile::tempdir().unwrap();
        let index_path = dir.path().join("relay-account.json");
        let shared = SharedMemStore {
            inner: Arc::new(StdMutex::new(None)),
            write_delay: Some(Duration::from_millis(40)),
        };
        let store = SessionStore::new(
            Some(index_path.clone()),
            Some(Box::new(shared.clone())),
            "127.0.0.1".to_string(),
        );
        let client = crate::relay_account::GatewayClient::new("http://127.0.0.1:9").unwrap();
        let account = Arc::new(RelayAccount::new(client, store));

        // 账号 A 已登录并落盘
        account
            .establish_async(
                AuthTokens {
                    access_token: "at-account-a".into(),
                    refresh_token: Some("rt_account_a_secret".into()),
                    expires_in: Some(3600),
                    user: Some(AccountUser {
                        id: 101,
                        email: "a@example.com".into(),
                        username: "a".into(),
                    }),
                },
                None,
            )
            .await
            .unwrap();
        assert_eq!(
            shared.inner.lock().unwrap().as_deref(),
            Some("rt_account_a_secret")
        );
        assert!(index_path.exists());

        // 模拟 2FA 已被新登录覆盖成 temp-2，旧 temp-1 的 establish_async 尝试提交
        account.state.lock().await.pending_two_factor = Some("temp-2".to_string());
        let stale_err = account
            .establish_async(
                AuthTokens {
                    access_token: "at-stale-b".into(),
                    refresh_token: Some("rt_stale_b".into()),
                    expires_in: Some(3600),
                    user: Some(AccountUser {
                        id: 202,
                        email: "b@example.com".into(),
                        username: "b".into(),
                    }),
                },
                Some("temp-1"),
            )
            .await
            .unwrap_err();
        assert_eq!(stale_err.kind, RelayErrorKind::TwoFactorExpired);
        // 账号 A 的凭据与索引必须完整无损
        assert_eq!(
            shared.inner.lock().unwrap().as_deref(),
            Some("rt_account_a_secret")
        );
        assert!(index_path.exists());
        assert_eq!(
            account
                .state
                .lock()
                .await
                .session
                .as_ref()
                .and_then(|s| s.user.as_ref())
                .map(|u| u.id),
            Some(101)
        );

        // 两个并发的 establish_async 竞争同一个 pending_two_factor="temp-2"：只能成功一个，且凭据不被清空
        let a1 = Arc::clone(&account);
        let a2 = Arc::clone(&account);
        let tok_c = || AuthTokens {
            access_token: "at-account-c".into(),
            refresh_token: Some("rt_account_c_secret".into()),
            expires_in: Some(3600),
            user: Some(AccountUser {
                id: 303,
                email: "c@example.com".into(),
                username: "c".into(),
            }),
        };
        let (r1, r2) = tokio::join!(
            a1.establish_async(tok_c(), Some("temp-2")),
            a2.establish_async(tok_c(), Some("temp-2")),
        );
        assert_eq!(usize::from(r1.is_ok()) + usize::from(r2.is_ok()), 1);
        let loser = if let Err(err) = r1 {
            err
        } else {
            r2.unwrap_err()
        };
        assert_eq!(loser.kind, RelayErrorKind::TwoFactorExpired);
        assert_eq!(
            shared.inner.lock().unwrap().as_deref(),
            Some("rt_account_c_secret")
        );
        assert!(index_path.exists());
    }

    #[tokio::test]
    async fn soft_auth_refresh_preserves_stored_session_when_secret_write_fails() {
        use std::sync::atomic::{AtomicBool, Ordering as AtomicOrdering};
        use std::sync::Mutex as StdMutex;
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        #[derive(Clone)]
        struct FlakyWriteStore {
            secret: Arc<StdMutex<Option<String>>>,
            fail_writes: Arc<AtomicBool>,
        }
        impl SecretStore for FlakyWriteStore {
            fn read(&self) -> anyhow::Result<Option<String>> {
                Ok(self.secret.lock().unwrap().clone())
            }
            fn write(&self, value: &str) -> anyhow::Result<()> {
                if self.fail_writes.load(AtomicOrdering::SeqCst) {
                    return Err(anyhow::anyhow!("keychain temporarily locked"));
                }
                *self.secret.lock().unwrap() = Some(value.to_string());
                Ok(())
            }
            fn delete(&self) -> anyhow::Result<()> {
                *self.secret.lock().unwrap() = None;
                Ok(())
            }
        }

        let srv = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = srv.local_addr().unwrap().port();
        let server_task = tokio::spawn(async move {
            while let Ok((mut stream, _)) = srv.accept().await {
                tokio::spawn(async move {
                    let mut buf = [0u8; 4096];
                    let n = stream.read(&mut buf).await.unwrap_or(0);
                    let req = String::from_utf8_lossy(&buf[..n]);
                    if req.starts_with("POST /api/v1/auth/refresh ") {
                        let body = r#"{"code":0,"message":"ok","data":{"access_token":"at_rotated","refresh_token":"rt_rotated_123456","expires_in":3600,"user":{"id":7,"email":"u@example.com","username":"u"}}}"#;
                        let resp = format!(
                            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                            body.len(),
                            body
                        );
                        let _ = stream.write_all(resp.as_bytes()).await;
                    } else if req.starts_with("GET /api/v1/user/dashboard ") {
                        let body = r#"{"code":0,"message":"ok","data":{"ok":true}}"#;
                        let resp = format!(
                            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                            body.len(),
                            body
                        );
                        let _ = stream.write_all(resp.as_bytes()).await;
                    }
                });
            }
        });

        let dir = tempfile::tempdir().unwrap();
        let index_path = dir.path().join("relay-account.json");
        let flaky = FlakyWriteStore {
            secret: Arc::new(StdMutex::new(None)),
            fail_writes: Arc::new(AtomicBool::new(false)),
        };
        let store = SessionStore::new(
            Some(index_path.clone()),
            Some(Box::new(flaky.clone())),
            "127.0.0.1".to_string(),
        );
        let client =
            crate::relay_account::GatewayClient::new(&format!("http://127.0.0.1:{port}")).unwrap();
        let account = RelayAccount::new(client, store);
        account
            .establish_async(
                AuthTokens {
                    access_token: "at_initial".into(),
                    refresh_token: Some("rt_initial_123456".into()),
                    expires_in: Some(3600),
                    user: Some(AccountUser {
                        id: 7,
                        email: "u@example.com".into(),
                        username: "u".into(),
                    }),
                },
                None,
            )
            .await
            .unwrap();
        account.expire_access_token_for_test().await;
        flaky.fail_writes.store(true, AtomicOrdering::SeqCst);

        let value: serde_json::Value = account
            .authed_read_only_no_logout(ApiRequest::get("/user/dashboard"))
            .await
            .unwrap();
        assert_eq!(value["ok"], true);
        // Stored index & credential entry must NOT be deleted on soft-auth transient write failure.
        assert!(index_path.exists());
        assert_eq!(
            flaky.secret.lock().unwrap().as_deref(),
            Some("rt_initial_123456")
        );
        // In-memory session holds rotated refresh token and stays remembered for future retries.
        let state = account.state.lock().await;
        let session = state.session.as_ref().expect("session preserved");
        assert_eq!(session.refresh_token(), Some("rt_rotated_123456"));
        assert!(session.remembered);

        server_task.abort();
    }

    #[tokio::test]
    async fn logout_aborts_stalled_refresh_promptly() {
        use tokio::io::AsyncReadExt;

        let srv = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = srv.local_addr().unwrap().port();
        let (hit_tx, hit_rx) = tokio::sync::oneshot::channel::<()>();
        let server_task = tokio::spawn(async move {
            let mut hit_tx = Some(hit_tx);
            while let Ok((mut stream, _)) = srv.accept().await {
                if let Some(tx) = hit_tx.take() {
                    let _ = tx.send(());
                }
                tokio::spawn(async move {
                    let mut buf = [0u8; 512];
                    let _ = stream.read(&mut buf).await;
                    // Simulate hung network well beyond logout latency budget.
                    tokio::time::sleep(Duration::from_secs(30)).await;
                });
            }
        });

        let dir = tempfile::tempdir().unwrap();
        let store = SessionStore::new(
            Some(dir.path().join("relay-account.json")),
            Some(Box::new(
                super::super::secrets::memory::MemoryStore::default(),
            )),
            "127.0.0.1".to_string(),
        );
        let client =
            crate::relay_account::GatewayClient::new(&format!("http://127.0.0.1:{port}")).unwrap();
        let account = Arc::new(RelayAccount::new(client, store));
        account
            .establish_async(
                AuthTokens {
                    access_token: "at_old".into(),
                    refresh_token: Some("rt_active_123456".into()),
                    expires_in: Some(3600),
                    user: Some(AccountUser {
                        id: 9,
                        email: "u@example.com".into(),
                        username: "u".into(),
                    }),
                },
                None,
            )
            .await
            .unwrap();
        account.expire_access_token_for_test().await;

        let acc_for_refresh = Arc::clone(&account);
        let refresh_task = tokio::spawn(async move {
            acc_for_refresh
                .authed::<serde_json::Value>(ApiRequest::get("/user/dashboard"))
                .await
        });

        hit_rx.await.unwrap();
        let started = Instant::now();
        let taken = account.take_refresh_token_and_forget_async().await;
        assert!(
            started.elapsed() < Duration::from_secs(2),
            "logout must interrupt stalled refresh promptly, took {:?}",
            started.elapsed()
        );
        assert_eq!(taken.as_deref(), Some("rt_active_123456"));
        let refresh_err = refresh_task.await.unwrap().unwrap_err();
        assert_eq!(refresh_err.kind, RelayErrorKind::SessionExpired);

        server_task.abort();
    }

    #[tokio::test]
    async fn origin_snapshot_marks_transient_snapshot_on_store_error() {
        struct TransientLoadStore;
        impl SecretStore for TransientLoadStore {
            fn read(&self) -> anyhow::Result<Option<String>> {
                Err(anyhow::anyhow!("keychain locked"))
            }
            fn write(&self, _value: &str) -> anyhow::Result<()> {
                Ok(())
            }
            fn delete(&self) -> anyhow::Result<()> {
                Ok(())
            }
        }

        let dir = tempfile::tempdir().unwrap();
        let index_path = dir.path().join("relay-account.json");
        std::fs::write(
            &index_path,
            serde_json::to_vec(&json!({
                "version": INDEX_VERSION,
                "host": "127.0.0.1",
                "user": { "id": 7, "email": "snap@example.com", "username": "snap" },
                "signedInAt": "2026-12-27T00:00:00Z"
            }))
            .unwrap(),
        )
        .unwrap();

        let store = SessionStore::new(
            Some(index_path),
            Some(Box::new(TransientLoadStore) as Box<dyn SecretStore>),
            "127.0.0.1".to_string(),
        );
        let client = crate::relay_account::GatewayClient::new("http://127.0.0.1:9").unwrap();
        let account = RelayAccount::new(client, store);

        let snap = account.status_result_or_origin_snapshot().await;
        assert!(snap.transient_snapshot);
        let snap_json = serde_json::to_value(&snap).unwrap();
        assert_eq!(snap_json["transientSnapshot"], json!(true));

        // 正常状态快照不应序列化 transientSnapshot 字段
        let clean_store = SessionStore::new(
            Some(dir.path().join("missing-index.json")),
            Some(
                Box::new(super::super::secrets::memory::MemoryStore::default())
                    as Box<dyn SecretStore>,
            ),
            "127.0.0.1".to_string(),
        );
        let clean_client = crate::relay_account::GatewayClient::new("http://127.0.0.1:9").unwrap();
        let clean_account = RelayAccount::new(clean_client, clean_store);
        let normal = clean_account.status().await;
        assert!(!normal.transient_snapshot);
        let normal_json = serde_json::to_value(&normal).unwrap();
        assert!(normal_json.get("transientSnapshot").is_none());
    }

    #[tokio::test]
    async fn cold_refresh_races_past_blackholed_primary_and_warms_token() {
        use std::sync::atomic::AtomicUsize;
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        // 主域接收连接后永久静默（模拟黑洞）
        let blackhole = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let bh_origin = format!("http://{}", blackhole.local_addr().unwrap());
        let bh_task = tokio::spawn(async move {
            let mut held = Vec::new();
            while let Ok((stream, _)) = blackhole.accept().await {
                held.push(stream);
            }
        });

        // 备用域正常应答 /settings/public 与 /auth/refresh
        let healthy = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let healthy_origin = format!("http://{}", healthy.local_addr().unwrap());
        let refresh_hits = Arc::new(AtomicUsize::new(0));
        let refresh_hits_srv = Arc::clone(&refresh_hits);
        let healthy_task = tokio::spawn(async move {
            while let Ok((mut stream, _)) = healthy.accept().await {
                let refresh_hits = Arc::clone(&refresh_hits_srv);
                tokio::spawn(async move {
                    let mut buf = [0u8; 4096];
                    let n = stream.read(&mut buf).await.unwrap_or(0);
                    let req = String::from_utf8_lossy(&buf[..n]);
                    let body = if req.starts_with("POST /api/v1/auth/refresh ") {
                        refresh_hits.fetch_add(1, Ordering::AcqRel);
                        json!({
                            "code": 0,
                            "message": "ok",
                            "data": {
                                "access_token": "at_from_backup_mirror",
                                "refresh_token": "rt_rotated_backup",
                                "expires_in": 3600
                            }
                        })
                        .to_string()
                    } else {
                        json!({ "code": 0, "message": "ok", "data": {} }).to_string()
                    };
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        body.len(),
                        body
                    );
                    let _ = stream.write_all(resp.as_bytes()).await;
                });
            }
        });

        let dir = tempfile::tempdir().unwrap();
        let index_path = dir.path().join("relay-account.json");
        std::fs::write(
            &index_path,
            serde_json::to_vec(&json!({
                "version": INDEX_VERSION,
                "host": "127.0.0.1",
                "user": { "id": 42, "email": "cold@example.com", "username": "cold" },
                "signedInAt": "2027-01-01T00:00:00Z"
            }))
            .unwrap(),
        )
        .unwrap();
        let secrets = super::super::secrets::memory::MemoryStore::default();
        secrets.write("rt_saved_cold_start").unwrap();
        let store = SessionStore::new(
            Some(index_path),
            Some(Box::new(secrets) as Box<dyn SecretStore>),
            "127.0.0.1".to_string(),
        );
        let client =
            crate::relay_account::GatewayClient::new_with_fallback(&bh_origin, &healthy_origin)
                .unwrap();
        let account = RelayAccount::new(client, store);

        let started = Instant::now();
        account.warm_cold_start_session().await;
        assert!(
            started.elapsed() < Duration::from_secs(2),
            "cold-start warmup must race past blackholed primary quickly, took {:?}",
            started.elapsed()
        );
        assert_eq!(account.effective_origin(), healthy_origin);
        assert_eq!(refresh_hits.load(Ordering::Acquire), 1);

        // 预刷新后访问令牌已就绪，再次取 token 不触发重复刷新
        let (tok, _) = account.access_token_for_session(None).await.unwrap();
        assert_eq!(tok, "at_from_backup_mirror");
        assert_eq!(refresh_hits.load(Ordering::Acquire), 1);

        bh_task.abort();
        healthy_task.abort();
    }

    #[tokio::test]
    async fn cold_refresh_skips_reprobe_once_primary_verified() {
        use std::sync::atomic::AtomicUsize;
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let probe_hits = Arc::new(AtomicUsize::new(0));
        let refresh_hits = Arc::new(AtomicUsize::new(0));
        let primary = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let primary_origin = format!("http://{}", primary.local_addr().unwrap());
        let probe_hits_srv = Arc::clone(&probe_hits);
        let refresh_hits_srv = Arc::clone(&refresh_hits);
        let primary_task = tokio::spawn(async move {
            while let Ok((mut stream, _)) = primary.accept().await {
                let probe_hits = Arc::clone(&probe_hits_srv);
                let refresh_hits = Arc::clone(&refresh_hits_srv);
                tokio::spawn(async move {
                    let mut buf = [0u8; 4096];
                    let n = stream.read(&mut buf).await.unwrap_or(0);
                    let req = String::from_utf8_lossy(&buf[..n]);
                    let body = if req.starts_with("POST /api/v1/auth/refresh ") {
                        let count = refresh_hits.fetch_add(1, Ordering::AcqRel) + 1;
                        json!({
                            "code": 0,
                            "message": "ok",
                            "data": {
                                "access_token": format!("at_primary_{count}"),
                                "refresh_token": format!("rt_primary_{count}"),
                                "expires_in": 3600
                            }
                        })
                        .to_string()
                    } else {
                        probe_hits.fetch_add(1, Ordering::AcqRel);
                        json!({ "code": 0, "message": "ok", "data": {} }).to_string()
                    };
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        body.len(),
                        body
                    );
                    let _ = stream.write_all(resp.as_bytes()).await;
                });
            }
        });

        let backup = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let backup_origin = format!("http://{}", backup.local_addr().unwrap());
        let backup_task = tokio::spawn(async move {
            let mut held = Vec::new();
            while let Ok((stream, _)) = backup.accept().await {
                held.push(stream);
            }
        });

        let dir = tempfile::tempdir().unwrap();
        let index_path = dir.path().join("relay-account.json");
        std::fs::write(
            &index_path,
            serde_json::to_vec(&json!({
                "version": INDEX_VERSION,
                "host": "127.0.0.1",
                "user": { "id": 99, "email": "primary@example.com", "username": "primary" },
                "signedInAt": "2027-01-01T00:00:00Z"
            }))
            .unwrap(),
        )
        .unwrap();
        let secrets = super::super::secrets::memory::MemoryStore::default();
        secrets.write("rt_primary_0").unwrap();
        let store = SessionStore::new(
            Some(index_path),
            Some(Box::new(secrets) as Box<dyn SecretStore>),
            "127.0.0.1".to_string(),
        );
        let client =
            crate::relay_account::GatewayClient::new_with_fallback(&primary_origin, &backup_origin)
                .unwrap();
        let account = RelayAccount::new(client, store);

        account.warm_cold_start_session().await;
        assert_eq!(probe_hits.load(Ordering::Acquire), 1);
        assert_eq!(refresh_hits.load(Ordering::Acquire), 1);

        // 主域已验活，令牌到期后再次刷新不应重跑 /settings/public 竞速
        account.expire_access_token_for_test().await;
        let (tok2, _) = account.access_token_for_session(None).await.unwrap();
        assert_eq!(tok2, "at_primary_2");
        assert_eq!(probe_hits.load(Ordering::Acquire), 1);
        assert_eq!(refresh_hits.load(Ordering::Acquire), 2);

        primary_task.abort();
        backup_task.abort();
    }
}
