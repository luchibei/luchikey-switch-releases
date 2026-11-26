//! 会话：访问令牌只在内存；刷新令牌存系统凭据库；索引文件只记登录的是哪个账号。
//!
//! 网关的刷新令牌是一次性的（每次刷新换一把新的，旧的再用会被当成重放），所以：刷新时一直
//! 持有状态锁（同一时刻只有一次刷新），新令牌存好后才放锁；新令牌存不进凭据库时把记住的登录
//! 整个删掉，免得下次启动拿已失效的旧令牌去刷新。

use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::json;

use super::client::ApiRequest;
use super::error::{RelayError, RelayErrorKind};
use super::secrets::{self, SecretStore};
use super::types::{AccountUser, AuthTokens};
use super::RelayAccount;

/// 访问令牌到期前这么久就先刷新
const REFRESH_MARGIN: Duration = Duration::from_secs(120);
/// 刷新刚因为断网、超时之类失败时，排在后面等锁的请求在这段时间内直接拿同一个结果，不再
/// 各自等一次 15 秒的超时（否则首页几个并发请求要排队等上一分钟，状态和退出也被堵在后面）。
/// 比前端重试的间隔（约 1 秒）短，不影响重试。
const REFRESH_FAILURE_REUSE: Duration = Duration::from_millis(500);
const INDEX_FILE: &str = "relay-account.json";
const INDEX_VERSION: u32 = 1;
/// 访问令牌是 JWT，几百字节；放进请求头前检查一下
const MAX_ACCESS_TOKEN_LEN: usize = 8 * 1024;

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
            access_expires_at: tokens
                .expires_in
                .filter(|secs| *secs > 0)
                .map(|secs| now + Duration::from_secs(secs)),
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
            Some(expires_at) if now + margin >= expires_at => None,
            _ => Some(token),
        }
    }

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
pub(crate) struct SessionStore {
    /// `None` = 应用数据目录下的 [`INDEX_FILE`]（每次现取，跟随数据目录设置）
    index_path: Option<PathBuf>,
    secrets: Option<Box<dyn SecretStore>>,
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
            secrets,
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

    /// 上次记住的登录：索引和凭据都在才算，访问令牌要现刷。
    fn load(&self) -> Option<Session> {
        let index = match self.read_index() {
            Ok(Some(index)) => index,
            Ok(None) => return None,
            Err(e) => {
                log::warn!("relay account: unreadable sign-in index, forgetting it: {e}");
                self.forget();
                return None;
            }
        };
        if index.version != INDEX_VERSION || index.host != self.host {
            self.forget();
            return None;
        }
        let Some(secrets) = &self.secrets else {
            self.forget();
            return None;
        };
        match secrets.read() {
            Ok(Some(token)) if secrets::is_storable(&token) => Some(Session {
                id: next_session_id(),
                access_token: None,
                access_expires_at: None,
                refresh_token: Some(token),
                user: Some(index.user),
                remembered: true,
            }),
            Ok(_) => {
                self.forget();
                None
            }
            // 凭据库暂时读不了：不删，下次启动再试
            Err(e) => {
                log::warn!("relay account: cannot read the saved sign-in: {e}");
                None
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

    /// 刷新后换上新的刷新令牌；存不进去就把记住的登录整个删掉。
    fn replace_refresh_token(&self, refresh_token: &str) -> bool {
        if let Some(secrets) = &self.secrets {
            if secrets::is_storable(refresh_token) {
                match secrets.write(refresh_token) {
                    Ok(()) => return true,
                    Err(e) => log::warn!("relay account: cannot save the rotated sign-in: {e}"),
                }
            }
        }
        self.forget();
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

    fn read_index(&self) -> anyhow::Result<Option<SessionIndex>> {
        match std::fs::read(self.index_path()) {
            Ok(bytes) => Ok(Some(serde_json::from_slice(&bytes)?)),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(e.into()),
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
    pub(crate) fn ensure_loaded(&self, state: &mut SessionState) {
        if !state.loaded {
            state.loaded = true;
            if state.session.is_none() {
                state.session = self.store.load();
            }
        }
    }

    pub(crate) fn status_of(&self, state: &SessionState) -> AccountStatus {
        AccountStatus {
            signed_in: state.session.is_some(),
            user: state.session.as_ref().and_then(|s| s.user.clone()),
            remembered: state.session.as_ref().is_some_and(|s| s.remembered),
            two_factor_pending: state.pending_two_factor.is_some(),
            host: self.store.host().to_string(),
        }
    }

    /// 当前账号状态（第一次调用时恢复上次记住的登录，不发网络请求）。
    pub async fn status(&self) -> AccountStatus {
        let mut state = self.state.lock().await;
        self.ensure_loaded(&mut state);
        self.status_of(&state)
    }

    /// 用登录或两步验证拿到的令牌建立会话，取代原来的。
    pub(crate) fn establish(&self, state: &mut SessionState, tokens: AuthTokens) -> AccountStatus {
        let user = tokens.user.clone();
        let remembered = self
            .store
            .remember(user.as_ref(), tokens.refresh_token.as_deref());
        state.loaded = true;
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
        self.status_of(state)
    }

    /// 清掉会话（内存和记住的）。
    pub(crate) fn forget_session(&self, state: &mut SessionState) {
        state.session = None;
        state.pending_two_factor = None;
        state.pending_mcp_consents.clear();
        state.last_refresh_failure = None;
        self.store.forget();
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

    /// 同 [`Self::authed`]，同时返回实际承载该请求的 `session_id`，供事后按会话精确登出。
    pub(crate) async fn authed_with_session<T: DeserializeOwned>(
        &self,
        request: ApiRequest,
    ) -> Result<(T, u64), RelayError> {
        let (token, session_id) = self.access_token().await?;
        match self.client.send(&request, Some(&token)).await {
            Err(error) if error.is_unauthorized() => {}
            other => return other.map(|value| (value, session_id)),
        }
        let token = self.refresh_after_unauthorized(&token, session_id).await?;
        match self.client.send(&request, Some(&token)).await {
            Err(error) if error.is_unauthorized() => {
                let mut state = self.state.lock().await;
                let still_current = state
                    .session
                    .as_ref()
                    .and_then(|s| s.access_token.as_deref())
                    == Some(token.as_str());
                if still_current {
                    log::info!("relay account: gateway keeps rejecting the session ({error})");
                    self.forget_session(&mut state);
                }
                Err(RelayError {
                    kind: RelayErrorKind::SessionExpired,
                    ..error
                })
            }
            other => other.map(|value| (value, session_id)),
        }
    }

    /// 能用的访问令牌和这次登录的编号（到期了先刷新）。
    async fn access_token(&self) -> Result<(String, u64), RelayError> {
        let mut state = self.state.lock().await;
        self.ensure_loaded(&mut state);
        let session = state
            .session
            .as_ref()
            .ok_or_else(RelayError::not_signed_in)?;
        let session_id = session.id;
        if let Some(token) = session.usable_access_token(Instant::now()) {
            return Ok((token.to_string(), session_id));
        }
        let token = self.refresh_locked(&mut state).await?;
        Ok((token, session_id))
    }

    /// 网关拒了 `rejected` 这个访问令牌：别的请求已经刷新过就用新的，否则刷新。
    /// 期间退出又登录了（不是 `session_id` 这次登录了）就不重试：请求是替上一个账号发的。
    pub(super) async fn refresh_after_unauthorized(
        &self,
        rejected: &str,
        session_id: u64,
    ) -> Result<String, RelayError> {
        let mut state = self.state.lock().await;
        let session = state.session.take().ok_or_else(RelayError::not_signed_in)?;
        if session.id != session_id {
            state.session = Some(session);
            return Err(RelayError::new(
                RelayErrorKind::SessionExpired,
                "signed in to another account meanwhile",
            ));
        }
        if session.access_token.as_deref() != Some(rejected) {
            if let Some(token) = session.usable_access_token(Instant::now()) {
                let token = token.to_string();
                state.session = Some(session);
                return Ok(token);
            }
        }
        state.session = Some(session.without_access_token());
        self.refresh_locked(&mut state).await
    }

    /// 拿刷新令牌换新令牌。调用方持有状态锁。
    async fn refresh_locked(&self, state: &mut SessionState) -> Result<String, RelayError> {
        let Some(session) = state.session.clone() else {
            return Err(RelayError::not_signed_in());
        };
        let Some(refresh_token) = session.refresh_token.clone() else {
            // 不能续期的会话：访问令牌真正过期就结束
            if let Some(token) = session.usable_access_token(Instant::now()) {
                return Ok(token.to_string());
            }
            self.forget_session(state);
            return Err(RelayError::session_expired());
        };

        if let Some((failed_at, error)) = &state.last_refresh_failure {
            if failed_at.elapsed() < REFRESH_FAILURE_REUSE {
                return Err(error.clone());
            }
        }

        let request = ApiRequest::post("/auth/refresh", json!({ "refresh_token": refresh_token }));
        let tokens = match self.client.send::<AuthTokens>(&request, None).await {
            Ok(tokens) => tokens,
            Err(error) if ends_session(&error) => {
                log::info!("relay account: refresh rejected ({error}); signing out");
                self.forget_session(state);
                return Err(RelayError {
                    kind: RelayErrorKind::SessionExpired,
                    ..error
                });
            }
            Err(error) => {
                state.last_refresh_failure = Some((Instant::now(), error.clone()));
                return Err(error);
            }
        };
        state.last_refresh_failure = None;
        if let Err(error) = check_tokens(&tokens) {
            self.forget_session(state);
            return Err(error);
        }

        let remembered = match tokens.refresh_token.as_deref().filter(|t| !t.is_empty()) {
            Some(rotated) if session.remembered => self.store.replace_refresh_token(rotated),
            Some(_) => false,
            None => {
                if session.remembered {
                    self.store.forget();
                }
                false
            }
        };
        let access_token = tokens.access_token.clone();
        state.session = Some(Session::from_tokens(
            session.id,
            tokens,
            session.user,
            remembered,
            Instant::now(),
        ));
        Ok(access_token)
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
        };
        let printed = format!("{state:?}");
        assert!(!printed.contains("secret"), "{printed}");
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
}
