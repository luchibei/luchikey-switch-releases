//! 发往网关的请求：固定 UA、15 秒超时、不跟随跳转、限制回应大小，解析网关的信封和两种错误格式。
//!
//! 网关成功时回 `{code: 0, message, data}`；处理函数里的错误回 `{code: <HTTP 状态>, message,
//! reason}`，认证中间件的错误回 `{code: "TOKEN_EXPIRED", message, error: {...}}`（`code` 是字符串），
//! 限流回 `{error: "rate limit exceeded", message}` 加 `Retry-After` 头。

use std::borrow::Cow;
use std::collections::BTreeMap;
use std::io::Read;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use reqwest::{header, Method, StatusCode};
use serde::de::DeserializeOwned;
use serde_json::Value;

use super::error::{sanitize_metadata, RelayError, RelayErrorKind};

/// 不带版本号，也避开网关风控 UA 黑名单里的 `curl/`、`python-`、`httpx` 等子串。
pub(crate) const USER_AGENT: &str = "LuchiKeyClient";
const API_PREFIX: &str = "/api/v1";
const REQUEST_TIMEOUT: Duration = Duration::from_secs(15);
/// 大列表/矩阵接口（model-pricing / monitor-v2Matrix）跨境弱网给足 30 秒
const LARGE_REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
/// 网关正常的回应都很小（Key 列表一页 100 条也远不到 1 MB）
const MAX_BODY_BYTES: usize = 4 * 1024 * 1024;
/// 二进制响应（发票 PDF/原件、用量 CSV 导出）：不打印原始字节体，避免日志膨胀或泄漏用户文件。
#[derive(Clone, PartialEq, Eq)]
pub(crate) struct BinaryResponse {
    pub bytes: Vec<u8>,
    pub content_type: Option<String>,
    pub filename: Option<String>,
}

impl std::fmt::Debug for BinaryResponse {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("BinaryResponse")
            .field("bytes_len", &self.bytes.len())
            .field("content_type", &self.content_type)
            .field("filename", &self.filename)
            .finish()
    }
}
/// 网关原文最多留这么多字（只用于日志和兜底提示）
const MAX_MESSAGE_CHARS: usize = 300;
/// `Retry-After` 超过一天按一天算
const MAX_RETRY_AFTER_SECS: u64 = 24 * 60 * 60;

/// 一次网关请求。`path` 是 `/api/v1` 之后的部分，以 `/` 开头。
#[derive(Clone, PartialEq)]
pub(crate) struct ApiRequest {
    pub method: Method,
    pub path: String,
    pub query: Vec<(String, String)>,
    pub body: Option<Value>,
    pub idempotency_key: Option<String>,
    pub checkin_device_id: Option<String>,
    pub max_body_bytes: Option<usize>,
    pub timeout_override: Option<Duration>,
}

/// 不打印请求体字段值和请求查询参数值，避免密码/令牌/验证码进入日志
impl std::fmt::Debug for ApiRequest {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let body_summary: Option<String> = self.body.as_ref().map(|v| match v {
            Value::Object(map) => {
                let keys: Vec<&str> = map.keys().map(String::as_str).collect();
                format!("<redacted keys={keys:?}>")
            }
            _ => "<redacted>".to_string(),
        });
        f.debug_struct("ApiRequest")
            .field("method", &self.method)
            .field("path", &self.path)
            .field("query_count", &self.query.len())
            .field("body", &body_summary)
            .field("has_idempotency_key", &self.idempotency_key.is_some())
            .field("has_checkin_device_id", &self.checkin_device_id.is_some())
            .finish()
    }
}

impl ApiRequest {
    pub(crate) fn new(method: Method, path: impl Into<String>, body: Option<Value>) -> Self {
        Self {
            method,
            path: path.into(),
            query: Vec::new(),
            body,
            idempotency_key: None,
            checkin_device_id: None,
            max_body_bytes: None,
            timeout_override: None,
        }
    }

    pub fn get(path: impl Into<String>) -> Self {
        Self::new(Method::GET, path, None)
    }

    pub fn post(path: impl Into<String>, body: Value) -> Self {
        Self::new(Method::POST, path, Some(body))
    }

    pub fn delete(path: impl Into<String>) -> Self {
        Self::new(Method::DELETE, path, None)
    }

    pub fn with_query(self, key: &str, value: impl ToString) -> Self {
        let mut query = self.query;
        query.push((key.to_string(), value.to_string()));
        Self { query, ..self }
    }

    pub fn with_idempotency_key(self, key: impl Into<String>) -> Self {
        Self {
            idempotency_key: Some(key.into()),
            ..self
        }
    }

    pub fn with_checkin_device_id(self, device_id: impl Into<String>) -> Self {
        Self {
            checkin_device_id: Some(device_id.into()),
            ..self
        }
    }

    pub fn with_max_body_bytes(self, max_bytes: usize) -> Self {
        Self {
            max_body_bytes: Some(max_bytes),
            ..self
        }
    }

    pub fn with_timeout(self, timeout: Duration) -> Self {
        Self {
            timeout_override: Some(timeout),
            ..self
        }
    }
}

/// 幂等键只认 UUID 的写法（36 位，十六进制和连字符），统一成小写；别的写法是 `None`。
/// 有类型的命令（新建 Key）和白名单调用（下单、抽奖）用的是同一条规则。
pub(crate) fn normalize_idempotency_key(raw: &str) -> Option<String> {
    let valid = raw.len() == 36 && raw.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-');
    valid.then(|| raw.to_ascii_lowercase())
}

/// 回退到备用域后多久由单个幂等 GET 请求探测切回主域（`.cc`）。
const FALLBACK_TTL: Duration = Duration::from_secs(300);
/// 主域（`active_index == 0`）验活后的免重复竞速窗口。
const PRIMARY_VERIFIED_TTL: Duration = FALLBACK_TTL;
/// 检测到死本地代理后，短时间内直接直连，避免多域重复踩 127.0.0.1 拒绝连接。
const DEAD_PROXY_TTL: Duration = Duration::from_secs(30);
/// 全部候选域均传输失败时的预探测冷却窗口，避免连续点击反复卡顿。
const FAILED_PROBE_COOLDOWN: Duration = Duration::from_secs(30);
/// 幂等只读请求（GET/HEAD）多域延迟对冲间隔（避免主域静默丢包时干等 15–30s 超时）。
const HEDGE_STAGGER_DELAY: Duration = Duration::from_millis(2500);
/// 二进制下载响应头（建连 + TLS + TTFB）等待上限：避免黑洞镜像卡满 120s 整单超时。
const BINARY_HEADER_TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Debug, Default)]
struct RoutingState {
    active_index: usize,
    pinned_index: Option<usize>,
    epoch: u64,
    switched_at: Option<Instant>,
    primary_verified_at: Option<Instant>,
    primary_probe_inflight: bool,
    dead_proxy_until: Option<Instant>,
}

struct SendOnceError {
    err: RelayError,
    /// 可触发多域轮换（传输层故障、边缘 502/503/504/520..=526/530 且非网关应用应答、或 3xx/HTML 劫持）。
    is_failover: bool,
    /// 请求确定尚未进入真实网关（TCP 建连失败或边缘 3xx/网页劫持），非幂等写也可安全切域重试。
    is_connect: bool,
    http_status: Option<StatusCode>,
}

fn should_rotate_http_error(status: StatusCode, is_gateway_answer: bool, err: &RelayError) -> bool {
    if err.reason.as_deref() == Some("ANSWERED_BY_WEB_PAGE") {
        return true;
    }
    !is_gateway_answer && crate::proxy::forwarder::is_luchikey_failover_http_status(status)
}

struct PrimaryProbeGuard<'a> {
    routing: &'a Mutex<RoutingState>,
}

impl Drop for PrimaryProbeGuard<'_> {
    fn drop(&mut self) {
        if let Ok(mut state) = self.routing.lock() {
            state.primary_probe_inflight = false;
        }
    }
}

/// `.setup()` 阶段后台初始化全局 HTTP 客户端与中转站客户端时的就绪屏障。
/// 单元测试中不调用 `begin_http_client_startup_init()`，等待函数立即返回（0 开销）。
static HTTP_CLIENT_STARTUP_RX: OnceLock<tokio::sync::watch::Receiver<bool>> = OnceLock::new();

pub(crate) struct HttpClientStartupGuard {
    tx: Option<tokio::sync::watch::Sender<bool>>,
}

impl Drop for HttpClientStartupGuard {
    fn drop(&mut self) {
        if let Some(tx) = self.tx.take() {
            let _ = tx.send(true);
        }
    }
}

/// 在 `.setup()` 启动后台 `http_client::init` 前调用，守卫释放（正常结束或早退/panic）时自动唤醒等待方。
pub(crate) fn begin_http_client_startup_init() -> HttpClientStartupGuard {
    let (tx, rx) = tokio::sync::watch::channel(false);
    if HTTP_CLIENT_STARTUP_RX.set(rx).is_ok() {
        HttpClientStartupGuard { tx: Some(tx) }
    } else {
        let _ = tx.send(true);
        HttpClientStartupGuard { tx: None }
    }
}

/// 若 `.setup()` 仍在后台线程初始化全局 HTTP 客户端与原生根证书缓存，则异步等待其就绪，
/// 避免首屏并发请求竞态重复构建客户端或绕过刚配置的全局代理。
pub(crate) async fn wait_http_client_startup_ready() {
    let Some(rx) = HTTP_CLIENT_STARTUP_RX.get() else {
        return;
    };
    if *rx.borrow() {
        return;
    }
    let mut rx = rx.clone();
    let _ = rx.wait_for(|ready| *ready).await;
}

/// 在阻塞线程池上解析目标 URL 对应的不跟随重定向 HTTP 客户端，
/// 避免冷启动或系统代理变更重建客户端时在 Tokio 异步工作线程上同步加载系统根证书/注册表。
pub(super) async fn resolve_no_redirect_client_async(url: &str) -> Result<reqwest::Client, String> {
    wait_http_client_startup_ready().await;
    let url = url.to_string();
    tokio::task::spawn_blocking(move || crate::proxy::http_client::no_redirect_for_url(&url))
        .await
        .map_err(|e| format!("Failed to resolve HTTP client: {e}"))?
}

/// 在阻塞线程池上解析直连回退不跟随重定向 HTTP 客户端。
pub(super) async fn resolve_direct_no_redirect_client_async() -> Result<reqwest::Client, String> {
    wait_http_client_startup_ready().await;
    tokio::task::spawn_blocking(crate::proxy::http_client::direct_no_redirect_client_for_fallback)
        .await
        .map_err(|e| format!("Failed to resolve direct HTTP client: {e}"))?
}

/// 指向一个网关（正式是 [`crate::edition::HOME_URLS`] 五域环形候选，测试是本机的模拟网关）。
/// 当当前活跃域发生传输层连接失败时，按幂等/握手安全策略沿五域环形自动回退，
/// 同时保持 `host` 恒为统一凭据主机名，避免系统凭据库条目分裂。
#[derive(Clone)]
enum DomainHealthLink {
    Global,
    #[cfg(test)]
    Custom(Arc<crate::proxy::forwarder::LuchiKeyDomainHealth>),
}

impl std::fmt::Debug for DomainHealthLink {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Global => f.write_str("DomainHealthLink::Global"),
            #[cfg(test)]
            Self::Custom(_) => f.write_str("DomainHealthLink::Custom(..)"),
        }
    }
}

impl DomainHealthLink {
    fn as_ref(&self) -> &crate::proxy::forwarder::LuchiKeyDomainHealth {
        match self {
            Self::Global => crate::proxy::forwarder::global_luchikey_domain_health(),
            #[cfg(test)]
            Self::Custom(health) => health,
        }
    }
}

#[derive(Debug, Clone)]
pub(crate) struct GatewayClient {
    origins: Vec<String>,
    active_index: Arc<AtomicUsize>,
    routing: Arc<Mutex<RoutingState>>,
    fallback_probe_lock: Arc<tokio::sync::Mutex<()>>,
    last_failed_probe_at: Arc<Mutex<Option<Instant>>>,
    domain_health: Option<DomainHealthLink>,
    host: String,
    #[cfg(test)]
    hedge_delay_override: Option<Duration>,
}

struct HedgedReadRoute<'a> {
    candidates: &'a [usize],
    current_idx: usize,
    configured_primary_idx: usize,
    start_epoch: u64,
    probe_primary_on_ttl: bool,
}

impl GatewayClient {
    fn validate_origin(origin: &str) -> Result<(String, String), RelayError> {
        let url = url::Url::parse(origin)
            .map_err(|e| RelayError::bad_gateway_address(format!("bad gateway url: {e}")))?;
        let host = url
            .host_str()
            .filter(|host| !host.is_empty())
            .ok_or_else(|| RelayError::bad_gateway_address("gateway url has no host"))?
            .to_ascii_lowercase();
        let scheme_ok = url.scheme() == "https"
            || (url.scheme() == "http" && crate::proxy::http_client::is_loopback_url(origin));
        let plain_origin = url.path() == "/"
            && url.query().is_none()
            && url.fragment().is_none()
            && url.username().is_empty()
            && url.password().is_none();
        if !scheme_ok || !plain_origin {
            return Err(RelayError::bad_gateway_address(
                "gateway url must be a plain https origin",
            ));
        }
        Ok((url.origin().ascii_serialization(), host))
    }

    pub(super) fn is_sticky_http_status(status: StatusCode) -> bool {
        let code = status.as_u16();
        code < 500 && !matches!(code, 408 | 429 | 499)
    }

    fn request_for_origin<'a>(request: &'a ApiRequest, origin: &str) -> Cow<'a, ApiRequest> {
        if request.idempotency_key.is_none() || !crate::edition::HOME_URLS.contains(&origin) {
            return Cow::Borrowed(request);
        }
        let Some(Value::Object(map)) = &request.body else {
            return Cow::Borrowed(request);
        };
        let Some(Value::String(raw_return_url)) = map.get("return_url") else {
            return Cow::Borrowed(request);
        };
        let rewritten = crate::edition::map_url_for_host(raw_return_url, Some(origin));
        if rewritten == *raw_return_url {
            return Cow::Borrowed(request);
        }
        let mut cloned = request.clone();
        if let Some(Value::Object(cloned_map)) = &mut cloned.body {
            cloned_map.insert("return_url".to_string(), Value::String(rewritten));
        }
        Cow::Owned(cloned)
    }

    /// `origin` 只能是 `https://主机[:端口]`；本机地址（测试）可以用 http。
    pub fn new(origin: &str) -> Result<Self, RelayError> {
        let (normalized, host) = Self::validate_origin(origin)?;
        let (origins, initial_index, unified_host) = if let Some(idx) = crate::edition::HOME_URLS
            .iter()
            .position(|candidate| *candidate == normalized)
        {
            (
                crate::edition::HOME_URLS
                    .iter()
                    .map(|candidate| (*candidate).to_string())
                    .collect(),
                idx,
                "sub2api.luchikey.com".to_string(),
            )
        } else {
            (vec![normalized], 0, host)
        };
        Ok(Self {
            origins,
            active_index: Arc::new(AtomicUsize::new(initial_index)),
            routing: Arc::new(Mutex::new(RoutingState {
                active_index: initial_index,
                pinned_index: None,
                epoch: 0,
                switched_at: (initial_index != 0).then(Instant::now),
                primary_verified_at: None,
                primary_probe_inflight: false,
                dead_proxy_until: None,
            })),
            fallback_probe_lock: Arc::new(tokio::sync::Mutex::new(())),
            last_failed_probe_at: Arc::new(Mutex::new(None)),
            domain_health: None,
            host: unified_host,
            #[cfg(test)]
            hedge_delay_override: None,
        })
    }

    /// 将正式官方多域客户端与全局本地代理镜像健康表双向绑定（`TP-M3-08` / `M3-12`）：
    /// - 账号 API 探测/提交健康镜像、上报失败镜像或手动固定镜像时，同步更新代理健康表；
    /// - 代理 HTTP/WS 故障转移到新镜像时，通过回调即时更新本客户端 `active_index`（不覆写手动固定态、不回声循环）。
    pub(crate) fn attach_global_domain_health(&mut self) {
        self.attach_domain_health_link(DomainHealthLink::Global);
    }

    #[cfg(test)]
    pub(crate) fn attach_domain_health_for_test(
        &mut self,
        health: Arc<crate::proxy::forwarder::LuchiKeyDomainHealth>,
    ) {
        self.attach_domain_health_link(DomainHealthLink::Custom(health));
    }

    fn attach_domain_health_link(&mut self, link: DomainHealthLink) {
        if self.origins.len() <= 1
            || !self
                .origins
                .iter()
                .any(|origin| crate::edition::HOME_URLS.contains(&origin.as_str()))
        {
            return;
        }
        self.domain_health = Some(link.clone());
        let health = link.as_ref();
        if let Some(active_origin) = health.active_origin_for_sub2api() {
            let pinned = health.is_pinned_for_family("sub2api");
            Self::apply_external_origin_state(
                &self.origins,
                &self.routing,
                &self.active_index,
                &active_origin,
                pinned,
            );
        } else {
            let current_idx = self.active_index.load(Ordering::Acquire);
            if current_idx != 0 && current_idx < self.origins.len() {
                health.sync_external_healthy_origin(
                    self.origins.first().map(String::as_str),
                    &self.origins[current_idx],
                    Instant::now(),
                );
            }
        }

        let origins = self.origins.clone();
        let routing_weak = Arc::downgrade(&self.routing);
        let active_weak = Arc::downgrade(&self.active_index);
        health.register_sub2api_switch_listener(Arc::new(move |new_origin| {
            let (Some(routing), Some(active_index)) =
                (routing_weak.upgrade(), active_weak.upgrade())
            else {
                return;
            };
            Self::apply_external_origin_state(&origins, &routing, &active_index, new_origin, false);
        }));
    }

    fn apply_external_origin_state(
        origins: &[String],
        routing: &Mutex<RoutingState>,
        active_index: &AtomicUsize,
        new_origin: &str,
        align_pin: bool,
    ) {
        let normalized = new_origin.trim().trim_end_matches('/');
        let Some(target_idx) = origins
            .iter()
            .position(|cand| cand.eq_ignore_ascii_case(normalized))
        else {
            return;
        };
        if let Ok(mut state) = routing.lock() {
            if align_pin {
                state.pinned_index = Some(target_idx);
            }
            let primary_idx = state.pinned_index.unwrap_or(0);
            let changed = state.active_index != target_idx;
            if changed {
                state.active_index = target_idx;
                state.epoch = state.epoch.saturating_add(1);
                state.switched_at = (target_idx != primary_idx).then(Instant::now);
                active_index.store(target_idx, Ordering::Release);
            } else if target_idx != primary_idx && state.switched_at.is_none() {
                state.switched_at = Some(Instant::now());
            } else if target_idx == primary_idx {
                state.switched_at = None;
            }
        }
    }

    fn pull_active_origin_from_health(&self) {
        let Some(health) = self.domain_health.as_ref() else {
            return;
        };
        let Some(active_origin) = health.as_ref().active_origin_for_sub2api() else {
            return;
        };
        Self::apply_external_origin_state(
            &self.origins,
            &self.routing,
            &self.active_index,
            &active_origin,
            false,
        );
    }

    fn sync_healthy_origin_to_health(&self, target_idx: usize) {
        let Some(health) = self.domain_health.as_ref() else {
            return;
        };
        let Some(healthy_origin) = self.origins.get(target_idx) else {
            return;
        };
        health.as_ref().sync_external_healthy_origin(
            self.origins.first().map(String::as_str),
            healthy_origin,
            Instant::now(),
        );
    }

    pub(super) fn sync_failed_origin_to_health(&self, failed_idx: usize) {
        let Some(health) = self.domain_health.as_ref() else {
            return;
        };
        let Some(failed_origin) = self.origins.get(failed_idx) else {
            return;
        };
        health
            .as_ref()
            .sync_external_failed_origin(failed_origin, Instant::now());
    }

    #[cfg(test)]
    pub(crate) fn new_with_origins(origins: &[&str]) -> Result<Self, RelayError> {
        if origins.is_empty() {
            return Err(RelayError::bad_gateway_address(
                "gateway origins cannot be empty",
            ));
        }
        let mut normalized = Vec::with_capacity(origins.len());
        let mut primary_host = String::new();
        for (idx, origin) in origins.iter().enumerate() {
            let (norm, host) = Self::validate_origin(origin)?;
            if idx == 0 {
                primary_host = host;
            }
            normalized.push(norm);
        }
        Ok(Self {
            origins: normalized,
            active_index: Arc::new(AtomicUsize::new(0)),
            routing: Arc::new(Mutex::new(RoutingState::default())),
            fallback_probe_lock: Arc::new(tokio::sync::Mutex::new(())),
            last_failed_probe_at: Arc::new(Mutex::new(None)),
            domain_health: None,
            host: primary_host,
            hedge_delay_override: None,
        })
    }

    #[cfg(test)]
    pub(crate) fn with_hedge_delay_for_test(mut self, delay: Duration) -> Self {
        self.hedge_delay_override = Some(delay);
        self
    }

    #[cfg(test)]
    pub(crate) fn new_with_fallback(primary: &str, fallback: &str) -> Result<Self, RelayError> {
        Self::new_with_origins(&[primary, fallback])
    }

    /// 当前激活的网关站点 origin（主域或已自动回退的备用域）。
    pub fn effective_origin(&self) -> &str {
        let idx = self.active_index.load(Ordering::Acquire);
        self.origins
            .get(idx)
            .map(String::as_str)
            .unwrap_or_else(|| self.origins[0].as_str())
    }

    /// 所有可用的候选网关站点 origin。
    pub fn available_origins(&self) -> &[String] {
        &self.origins
    }

    /// 用户手动固定的网关站点 origin；`None` 表示自动选优。
    pub fn preferred_origin(&self) -> Option<&str> {
        let state = self.routing.lock().unwrap_or_else(|p| p.into_inner());
        state
            .pinned_index
            .and_then(|idx| self.origins.get(idx).map(String::as_str))
    }

    /// 手动切换或重置固定网关站点 origin（`None` 恢复自动选优）。
    pub fn set_preferred_origin(&self, origin: Option<&str>) -> Result<String, RelayError> {
        let target_idx = match origin.map(str::trim).filter(|s| !s.is_empty()) {
            None => None,
            Some(raw) => {
                let normalized = raw.trim_end_matches('/');
                let idx = self
                    .origins
                    .iter()
                    .position(|cand| cand.eq_ignore_ascii_case(normalized))
                    .ok_or_else(|| {
                        RelayError::with_reason(
                            RelayErrorKind::InvalidRequest,
                            "INVALID_RELAY_ORIGIN",
                            "unsupported relay origin",
                        )
                    })?;
                Some(idx)
            }
        };
        let next_idx = target_idx.unwrap_or(0);
        if let Ok(mut state) = self.routing.lock() {
            state.pinned_index = target_idx;
            state.active_index = next_idx;
            state.epoch = state.epoch.saturating_add(1);
            state.switched_at = None;
            state.primary_verified_at = None;
            state.primary_probe_inflight = false;
            state.dead_proxy_until = None;
        }
        self.active_index.store(next_idx, Ordering::Release);
        if let Ok(mut guard) = self.last_failed_probe_at.lock() {
            *guard = None;
        }
        let applied = self.origins[next_idx].clone();
        if let Some(health) = self.domain_health.as_ref() {
            health
                .as_ref()
                .switch_preferred_origin(target_idx.map(|_| applied.as_str()));
        }
        Ok(applied)
    }

    fn mark_primary_verified(&self, expected_epoch: Option<u64>) {
        if let Ok(mut state) = self.routing.lock() {
            if state.active_index == 0
                && expected_epoch.is_none_or(|expected| state.epoch == expected)
            {
                state.primary_verified_at = Some(Instant::now());
            }
        }
    }

    fn clear_primary_verified(&self) {
        if let Ok(mut state) = self.routing.lock() {
            state.primary_verified_at = None;
        }
    }

    /// 冷刷新前检查是否仍停在未固定且未验活的主域（先尝试复用代理镜像健康表）：
    /// 仅当存在多候选域、未切换备用域、未手动固定、且主域尚未在 TTL 内验活时返回 `true`。
    pub(super) fn needs_cold_refresh_origin_probe(&self) -> bool {
        if self.origins.len() <= 1 {
            return false;
        }
        self.pull_active_origin_from_health();
        self.routing.lock().is_ok_and(|state| {
            state.active_index == 0
                && state.pinned_index.is_none()
                && !state
                    .primary_verified_at
                    .is_some_and(|verified| verified.elapsed() < PRIMARY_VERIFIED_TTL)
        })
    }

    /// 冷刷新前确保已复用健康表或完成并发镜像选优，避免非幂等 `POST /auth/refresh` 直接撞上黑洞主域。
    pub(super) async fn ensure_origin_ready_for_cold_refresh(&self) {
        if !self.needs_cold_refresh_origin_probe() {
            return;
        }
        self.ensure_preferred_origin().await;
    }

    /// 冷启动或打开系统浏览器登录/下载前预探测：并发竞速全部候选域（单域 2.5s 超时），
    /// 取首个可达域并立即取消其余在途探测；若首达为备用域则提前固化粘性路由，避免用户撞上黑洞或 SNI RST。
    pub async fn ensure_preferred_origin(&self) {
        if self.origins.len() <= 1 {
            return;
        }
        self.pull_active_origin_from_health();
        if self.active_index.load(Ordering::Acquire) != 0 {
            return;
        }
        if self
            .routing
            .lock()
            .is_ok_and(|state| state.pinned_index.is_some())
        {
            return;
        }
        let _probe_lock = self.fallback_probe_lock.lock().await;
        if self.active_index.load(Ordering::Acquire) != 0
            || self
                .routing
                .lock()
                .is_ok_and(|state| state.pinned_index.is_some())
        {
            return;
        }
        if let Ok(guard) = self.last_failed_probe_at.lock() {
            if let Some(at) = *guard {
                if at.elapsed() < FAILED_PROBE_COOLDOWN {
                    return;
                }
            }
        }
        let expected_epoch = self.routing.lock().unwrap_or_else(|p| p.into_inner()).epoch;
        let probe = ApiRequest::get("/settings/public").with_timeout(Duration::from_millis(2500));

        let mut join_set = tokio::task::JoinSet::new();
        for idx in 0..self.origins.len() {
            let client = self.clone();
            let origin = self.origins[idx].clone();
            let probe = probe.clone();
            join_set.spawn(async move {
                let res = client
                    .send_once::<serde_json::Value>(&origin, &probe, None)
                    .await;
                (idx, res)
            });
        }

        while let Some(joined) = join_set.join_next().await {
            let Ok((idx, outcome)) = joined else {
                continue;
            };
            let reachable = match outcome {
                Ok(_) => true,
                Err(err) => {
                    if err.is_failover {
                        if idx == 0 {
                            self.clear_primary_verified();
                        }
                        self.sync_failed_origin_to_health(idx);
                    }
                    !err.is_failover && err.http_status.is_some_and(Self::is_sticky_http_status)
                }
            };
            if reachable {
                join_set.abort_all();
                if idx != 0 {
                    self.commit_sticky_route(expected_epoch, idx);
                } else {
                    self.mark_primary_verified(Some(expected_epoch));
                    self.sync_healthy_origin_to_health(0);
                }
                return;
            }
        }

        if let Ok(mut guard) = self.last_failed_probe_at.lock() {
            *guard = Some(Instant::now());
        }
    }

    /// 网关站点 origin（主域）
    #[cfg(test)]
    pub fn origin(&self) -> &str {
        &self.origins[0]
    }

    /// 网关主机名（凭据名、索引文件里用，恒为主域）
    pub fn host(&self) -> &str {
        &self.host
    }

    /// 按当前粘性路由返回环形候选 origin 列表（首选当前有效 origin，其次按环形顺序排列其余候选域）。
    #[cfg(test)]
    pub(super) fn candidate_origins(&self) -> Vec<&str> {
        let len = self.origins.len();
        let active = self.active_index.load(Ordering::Acquire) % len;
        (0..len)
            .map(|offset| self.origins[(active + offset) % len].as_str())
            .collect()
    }

    /// 返回当前路由代际、活跃索引与按环形排序的候选索引（供 `key_test` 等复用粘性路由）。
    pub(super) fn candidate_origin_indices_and_epoch(&self) -> (u64, usize, Vec<usize>) {
        let len = self.origins.len();
        let state = self.routing.lock().unwrap_or_else(|p| p.into_inner());
        let active = state.active_index % len;
        let epoch = state.epoch;
        let indices = (0..len).map(|offset| (active + offset) % len).collect();
        (epoch, active, indices)
    }

    pub(super) fn origin_at(&self, idx: usize) -> Option<&str> {
        self.origins.get(idx).map(String::as_str)
    }

    /// 系统休眠唤醒或网络切换等场景下重置粘性回退与死代理标记，下次请求优先尝试主域（或用户固定的域）。
    pub fn reset_fallback(&self) {
        if let Ok(mut state) = self.routing.lock() {
            let primary_idx = state.pinned_index.unwrap_or(0);
            if state.active_index != primary_idx || state.switched_at.is_some() {
                state.active_index = primary_idx;
                state.epoch = state.epoch.saturating_add(1);
                state.switched_at = None;
                state.primary_probe_inflight = false;
                self.active_index.store(primary_idx, Ordering::Release);
            }
            state.primary_verified_at = None;
            state.dead_proxy_until = None;
        }
        if let Ok(mut guard) = self.last_failed_probe_at.lock() {
            *guard = None;
        }
        if let Some(health) = self.domain_health.as_ref() {
            health.as_ref().reset();
        }
    }

    #[cfg(test)]
    pub(crate) fn force_fallback_age_for_test(&self, age: Duration) {
        let target_idx = 1.min(self.origins.len().saturating_sub(1));
        self.force_fallback_to_for_test(target_idx, age);
    }

    #[cfg(test)]
    pub(crate) fn force_fallback_to_for_test(&self, target_idx: usize, age: Duration) {
        if let Ok(mut state) = self.routing.lock() {
            let clamped = target_idx.min(self.origins.len().saturating_sub(1));
            state.active_index = clamped;
            state.epoch = state.epoch.saturating_add(1);
            state.switched_at = Instant::now().checked_sub(age);
            self.active_index.store(clamped, Ordering::Release);
        }
    }

    pub(super) fn commit_sticky_route(&self, expected_epoch: u64, target_idx: usize) {
        if target_idx >= self.origins.len() {
            return;
        }
        let committed = if let Ok(mut state) = self.routing.lock() {
            if state.epoch != expected_epoch {
                false
            } else {
                let primary_idx = state.pinned_index.unwrap_or(0);
                if target_idx != primary_idx {
                    if let Ok(mut guard) = self.last_failed_probe_at.lock() {
                        *guard = None;
                    }
                }
                if state.active_index != target_idx {
                    state.active_index = target_idx;
                    state.epoch = state.epoch.saturating_add(1);
                    state.switched_at = (target_idx != primary_idx).then(Instant::now);
                    self.active_index.store(target_idx, Ordering::Release);
                } else if target_idx != primary_idx {
                    state.switched_at = Some(Instant::now());
                }
                state.primary_verified_at = (target_idx == 0).then(Instant::now);
                true
            }
        } else {
            false
        };
        if committed {
            self.sync_healthy_origin_to_health(target_idx);
        }
    }

    fn refresh_fallback_timer(&self) {
        if let Ok(mut state) = self.routing.lock() {
            let primary_idx = state.pinned_index.unwrap_or(0);
            if state.active_index != primary_idx {
                state.switched_at = Some(Instant::now());
            }
        }
    }

    pub(super) fn has_live_dead_proxy_mark(&self) -> bool {
        self.routing
            .lock()
            .ok()
            .and_then(|state| state.dead_proxy_until)
            .is_some_and(|until| until > Instant::now())
    }

    pub(super) fn mark_dead_proxy(&self) {
        if let Ok(mut state) = self.routing.lock() {
            state.dead_proxy_until = Some(Instant::now() + DEAD_PROXY_TTL);
        }
    }

    pub(super) fn clear_dead_proxy(&self) {
        if let Ok(mut state) = self.routing.lock() {
            state.dead_proxy_until = None;
        }
    }

    pub(super) fn hedge_stagger_delay(&self) -> Duration {
        #[cfg(test)]
        if let Some(delay) = self.hedge_delay_override {
            return delay;
        }
        HEDGE_STAGGER_DELAY
    }

    /// 幂等只读请求（GET/HEAD）多域延迟对冲（staggered hedging）：
    /// `t=0` 发首候选，若在 `HEDGE_STAGGER_DELAY`（2.5s）内未响应则并发追加下一候选；
    /// 若在途候选快速传输失败且已无在途请求，则立即发起下一候选。首个成功响应或 HTTP 业务响应
    /// 到达后立即返回并取消其余在途请求，同时提交粘性路由。
    async fn send_hedged_read<T: DeserializeOwned>(
        &self,
        request: &ApiRequest,
        bearer: Option<&str>,
        route: HedgedReadRoute<'_>,
    ) -> Result<T, RelayError> {
        use futures::stream::{FuturesUnordered, StreamExt};

        let HedgedReadRoute {
            candidates,
            current_idx,
            configured_primary_idx,
            start_epoch,
            probe_primary_on_ttl,
        } = route;

        let stagger = self.hedge_stagger_delay();
        let mut inflight = FuturesUnordered::new();
        let mut next_pos = 0usize;
        let mut first_transport_err: Option<RelayError> = None;
        let mut first_http_failover_err: Option<RelayError> = None;

        let commit_on_success = |idx: usize| {
            if probe_primary_on_ttl {
                if idx == configured_primary_idx {
                    self.commit_sticky_route(start_epoch, configured_primary_idx);
                    return;
                }
                self.refresh_fallback_timer();
            }
            if idx != current_idx {
                let (latest_idx, latest_epoch) = {
                    let state = self.routing.lock().unwrap_or_else(|p| p.into_inner());
                    (state.active_index, state.epoch)
                };
                let already_switched =
                    !probe_primary_on_ttl && latest_epoch != start_epoch && latest_idx == idx;
                let effective_epoch = if already_switched {
                    latest_epoch
                } else {
                    start_epoch
                };
                if !already_switched {
                    self.commit_sticky_route(effective_epoch, idx);
                }
            }
        };

        let make_attempt = |idx: usize| {
            let origin = self.origins[idx].as_str();
            async move {
                let req = Self::request_for_origin(request, origin);
                let res = self.send_once::<T>(origin, &req, bearer).await;
                (idx, res)
            }
        };

        if let Some(&idx) = candidates.get(next_pos) {
            next_pos += 1;
            inflight.push(make_attempt(idx));
        }
        let hedge_timer = tokio::time::sleep(stagger);
        tokio::pin!(hedge_timer);

        while !inflight.is_empty() || next_pos < candidates.len() {
            let has_more = next_pos < candidates.len();
            if inflight.is_empty() && has_more {
                let idx = candidates[next_pos];
                next_pos += 1;
                inflight.push(make_attempt(idx));
                hedge_timer
                    .as_mut()
                    .reset(tokio::time::Instant::now() + stagger);
                continue;
            }

            let finished = if has_more {
                tokio::select! {
                    biased;
                    item = inflight.next() => item,
                    () = &mut hedge_timer => {
                        let idx = candidates[next_pos];
                        next_pos += 1;
                        inflight.push(make_attempt(idx));
                        hedge_timer
                            .as_mut()
                            .reset(tokio::time::Instant::now() + stagger);
                        continue;
                    }
                }
            } else {
                inflight.next().await
            };

            let Some((idx, outcome)) = finished else {
                break;
            };

            match outcome {
                Ok(data) => {
                    if idx == 0 {
                        self.mark_primary_verified(None);
                    }
                    commit_on_success(idx);
                    return Ok(data);
                }
                Err(err) if !err.is_failover => {
                    if err.http_status.is_some_and(Self::is_sticky_http_status) {
                        if idx == 0 {
                            self.mark_primary_verified(None);
                        }
                        commit_on_success(idx);
                    }
                    return Err(err.err);
                }
                Err(err) => {
                    if idx == 0 {
                        self.clear_primary_verified();
                    }
                    if probe_primary_on_ttl && idx == configured_primary_idx {
                        self.refresh_fallback_timer();
                    } else {
                        self.sync_failed_origin_to_health(idx);
                    }
                    if err.http_status.is_some() {
                        if first_http_failover_err.is_none() {
                            first_http_failover_err = Some(err.err);
                        }
                    } else if first_transport_err.is_none() {
                        first_transport_err = Some(err.err);
                    }
                }
            }
        }

        Err(first_http_failover_err
            .or(first_transport_err)
            .unwrap_or_else(|| {
                RelayError::new(RelayErrorKind::Network, "all gateway origins failed")
            }))
    }

    fn can_fallback_retry(request: &ApiRequest, is_connect_err: bool) -> bool {
        if matches!(request.method, Method::GET | Method::HEAD) || request.idempotency_key.is_some()
        {
            return true;
        }
        is_connect_err
    }

    /// 发请求，成功时把信封里的 `data` 解析成 `T`。
    pub async fn send<T: DeserializeOwned>(
        &self,
        request: &ApiRequest,
        bearer: Option<&str>,
    ) -> Result<T, RelayError> {
        let is_idempotent_read = matches!(request.method, Method::GET | Method::HEAD);
        let (current_idx, configured_primary_idx, start_epoch, probe_primary_on_ttl) = {
            let mut state = self.routing.lock().unwrap_or_else(|p| p.into_inner());
            let configured_primary = state.pinned_index.unwrap_or(0);
            let expired = state.active_index != configured_primary
                && state
                    .switched_at
                    .is_some_and(|switched| switched.elapsed() >= FALLBACK_TTL);
            let probe_primary = self.origins.len() > 1
                && is_idempotent_read
                && expired
                && !state.primary_probe_inflight;
            if probe_primary {
                state.primary_probe_inflight = true;
            }
            (
                state.active_index,
                configured_primary,
                state.epoch,
                probe_primary,
            )
        };
        let _probe_guard = probe_primary_on_ttl.then(|| PrimaryProbeGuard {
            routing: &self.routing,
        });

        let (primary_idx, alt_indices): (usize, Vec<usize>) = if self.origins.len() <= 1 {
            (0, Vec::new())
        } else if probe_primary_on_ttl {
            let mut alts = Vec::with_capacity(self.origins.len() - 1);
            alts.push(current_idx);
            for offset in 1..self.origins.len() {
                let idx = (current_idx + offset) % self.origins.len();
                if idx != configured_primary_idx && idx != current_idx {
                    alts.push(idx);
                }
            }
            (configured_primary_idx, alts)
        } else {
            let mut alts = Vec::with_capacity(self.origins.len() - 1);
            for offset in 1..self.origins.len() {
                alts.push((current_idx + offset) % self.origins.len());
            }
            (current_idx, alts)
        };
        if is_idempotent_read && !alt_indices.is_empty() {
            let mut candidates = Vec::with_capacity(1 + alt_indices.len());
            candidates.push(primary_idx);
            candidates.extend_from_slice(&alt_indices);
            return self
                .send_hedged_read(
                    request,
                    bearer,
                    HedgedReadRoute {
                        candidates: &candidates,
                        current_idx,
                        configured_primary_idx,
                        start_epoch,
                        probe_primary_on_ttl,
                    },
                )
                .await;
        }

        let primary_target = self.origins[primary_idx].as_str();

        let first_req = Self::request_for_origin(request, primary_target);
        match self.send_once(primary_target, &first_req, bearer).await {
            Ok(data) => {
                if primary_idx == 0 {
                    self.mark_primary_verified(None);
                }
                if probe_primary_on_ttl {
                    self.commit_sticky_route(start_epoch, configured_primary_idx);
                }
                Ok(data)
            }
            Err(first_err) => {
                if first_err.is_failover && primary_idx == 0 {
                    self.clear_primary_verified();
                } else if !first_err.is_failover
                    && primary_idx == 0
                    && first_err
                        .http_status
                        .is_some_and(Self::is_sticky_http_status)
                {
                    self.mark_primary_verified(None);
                }
                if probe_primary_on_ttl {
                    if !first_err.is_failover {
                        if first_err
                            .http_status
                            .is_some_and(Self::is_sticky_http_status)
                        {
                            self.commit_sticky_route(start_epoch, configured_primary_idx);
                        }
                        return Err(first_err.err);
                    }
                    // TTL 探回主域失败：刷新备用域计时器并立即改用当前及后续备用域完成本次请求
                    self.refresh_fallback_timer();
                }

                if first_err.is_failover && !alt_indices.is_empty() {
                    if !(probe_primary_on_ttl && primary_idx == configured_primary_idx) {
                        self.sync_failed_origin_to_health(primary_idx);
                    }
                    let compute_routing = |target_idx: usize| {
                        let state = self.routing.lock().unwrap_or_else(|p| p.into_inner());
                        let latest_idx = state.active_index;
                        let latest_epoch = state.epoch;
                        let already_switched = !probe_primary_on_ttl
                            && latest_epoch != start_epoch
                            && latest_idx == target_idx;
                        let effective_epoch = if already_switched {
                            latest_epoch
                        } else {
                            start_epoch
                        };
                        (latest_epoch, already_switched, effective_epoch)
                    };

                    let mut prev_connect_only = first_err.is_connect;
                    let mut probe_candidates_start = 0usize;

                    if Self::can_fallback_retry(request, prev_connect_only) {
                        for (pos, &alt_idx) in alt_indices.iter().enumerate() {
                            if !Self::can_fallback_retry(request, prev_connect_only) {
                                probe_candidates_start = pos;
                                break;
                            }
                            let alt_origin = self.origins[alt_idx].as_str();
                            let alt_req = if prev_connect_only {
                                Self::request_for_origin(request, alt_origin)
                            } else {
                                Cow::Borrowed(first_req.as_ref())
                            };
                            // 业务请求重试不持 fallback_probe_lock，避免多个首屏并发查询在备用域串行排队
                            match self.send_once(alt_origin, &alt_req, bearer).await {
                                Ok(data) => {
                                    let (_, already_switched, effective_epoch) =
                                        compute_routing(alt_idx);
                                    if !already_switched {
                                        self.commit_sticky_route(effective_epoch, alt_idx);
                                    }
                                    return Ok(data);
                                }
                                Err(alt_err) if !alt_err.is_failover => {
                                    let (_, already_switched, effective_epoch) =
                                        compute_routing(alt_idx);
                                    if !already_switched
                                        && alt_err
                                            .http_status
                                            .is_some_and(Self::is_sticky_http_status)
                                    {
                                        self.commit_sticky_route(effective_epoch, alt_idx);
                                    }
                                    return Err(alt_err.err);
                                }
                                Err(alt_err) => {
                                    self.sync_failed_origin_to_health(alt_idx);
                                    prev_connect_only &= alt_err.is_connect;
                                    probe_candidates_start = pos + 1;
                                }
                            }
                        }
                        if probe_candidates_start >= alt_indices.len() {
                            return Err(first_err.err);
                        }
                    }

                    // 非幂等写请求发生超时/断流/边缘 5xx 时严禁重放：仅对轻量只读探路持 fallback_probe_lock 合并探测
                    let remaining_alts = &alt_indices[probe_candidates_start..];
                    if !remaining_alts.is_empty() {
                        let _probe_lock = self.fallback_probe_lock.lock().await;
                        let latest_epoch =
                            self.routing.lock().unwrap_or_else(|p| p.into_inner()).epoch;
                        if latest_epoch == start_epoch || probe_primary_on_ttl {
                            let probe = ApiRequest::get("/settings/public")
                                .with_timeout(Duration::from_secs(3));
                            for &alt_idx in remaining_alts {
                                let alt_origin = self.origins[alt_idx].as_str();
                                match self
                                    .send_once::<serde_json::Value>(alt_origin, &probe, None)
                                    .await
                                {
                                    Ok(_) => {
                                        self.commit_sticky_route(start_epoch, alt_idx);
                                        break;
                                    }
                                    Err(probe_err)
                                        if !probe_err.is_failover
                                            && probe_err
                                                .http_status
                                                .is_some_and(Self::is_sticky_http_status) =>
                                    {
                                        self.commit_sticky_route(start_epoch, alt_idx);
                                        break;
                                    }
                                    Err(_) => {}
                                }
                            }
                        }
                    }
                }
                Err(first_err.err)
            }
        }
    }

    /// 发二进制下载请求（发票 PDF/原件、用量 CSV 导出）：支持 5 域故障转移、流式字节上限与非 2xx JSON 错误解包。
    #[allow(dead_code)]
    pub async fn send_binary(
        &self,
        method: Method,
        path: &str,
        token: Option<&str>,
        max_bytes: usize,
        timeout: Duration,
    ) -> Result<BinaryResponse, RelayError> {
        self.send_binary_with_query(method, path, &[], token, max_bytes, timeout)
            .await
    }

    /// 二进制只读下载（GET/HEAD）响应头阶梯对冲：仅对冲建连与响应头阶段（单域 10s TTFB 上限 + 2.5s 阶梯），
    /// 首个有效响应头到达即取消其余镜像，避免大文件双份下载与黑洞镜像长时间卡死。
    #[allow(clippy::too_many_arguments)]
    async fn send_hedged_binary_read(
        &self,
        method: &Method,
        path: &str,
        query: &[(String, String)],
        bearer: Option<&str>,
        max_bytes: usize,
        timeout: Duration,
        route: HedgedReadRoute<'_>,
    ) -> Result<BinaryResponse, RelayError> {
        use futures::stream::{FuturesUnordered, StreamExt};

        let HedgedReadRoute {
            candidates,
            current_idx,
            configured_primary_idx,
            start_epoch,
            probe_primary_on_ttl,
        } = route;

        let stagger = self.hedge_stagger_delay();
        let mut inflight = FuturesUnordered::new();
        let mut next_pos = 0usize;
        let mut first_failover_err: Option<RelayError> = None;
        let mut first_http_failover_err: Option<RelayError> = None;

        let commit_on_success = |idx: usize| {
            if probe_primary_on_ttl {
                if idx == configured_primary_idx {
                    self.commit_sticky_route(start_epoch, configured_primary_idx);
                    return;
                }
                self.refresh_fallback_timer();
            }
            if idx != current_idx {
                let (latest_idx, latest_epoch) = {
                    let state = self.routing.lock().unwrap_or_else(|p| p.into_inner());
                    (state.active_index, state.epoch)
                };
                let already_switched =
                    !probe_primary_on_ttl && latest_epoch != start_epoch && latest_idx == idx;
                let effective_epoch = if already_switched {
                    latest_epoch
                } else {
                    start_epoch
                };
                if !already_switched {
                    self.commit_sticky_route(effective_epoch, idx);
                }
            }
        };

        let make_attempt = |idx: usize| {
            let origin = self.origins[idx].as_str();
            async move {
                let res = self
                    .send_binary_headers_once(origin, method, path, query, bearer, timeout)
                    .await;
                (idx, res)
            }
        };

        if let Some(&idx) = candidates.get(next_pos) {
            next_pos += 1;
            inflight.push(make_attempt(idx));
        }
        let hedge_timer = tokio::time::sleep(stagger);
        tokio::pin!(hedge_timer);

        let mut winner: Option<(usize, reqwest::Response)> = None;
        while !inflight.is_empty() || next_pos < candidates.len() {
            let has_more = next_pos < candidates.len();
            if inflight.is_empty() && has_more {
                let idx = candidates[next_pos];
                next_pos += 1;
                inflight.push(make_attempt(idx));
                hedge_timer
                    .as_mut()
                    .reset(tokio::time::Instant::now() + stagger);
                continue;
            }

            let finished = if has_more {
                tokio::select! {
                    biased;
                    item = inflight.next() => item,
                    () = &mut hedge_timer => {
                        let idx = candidates[next_pos];
                        next_pos += 1;
                        inflight.push(make_attempt(idx));
                        hedge_timer
                            .as_mut()
                            .reset(tokio::time::Instant::now() + stagger);
                        continue;
                    }
                }
            } else {
                inflight.next().await
            };

            let Some((idx, outcome)) = finished else {
                break;
            };

            match outcome {
                Ok(response) => {
                    winner = Some((idx, response));
                    break;
                }
                Err(err) if !err.is_failover => {
                    if err.http_status.is_some_and(Self::is_sticky_http_status) {
                        commit_on_success(idx);
                    }
                    return Err(err.err);
                }
                Err(err) => {
                    if probe_primary_on_ttl && idx == configured_primary_idx {
                        self.refresh_fallback_timer();
                    } else {
                        self.sync_failed_origin_to_health(idx);
                    }
                    if err.http_status.is_some() {
                        if first_http_failover_err.is_none() {
                            first_http_failover_err = Some(err.err);
                        }
                    } else if first_failover_err.is_none() {
                        first_failover_err = Some(err.err);
                    }
                }
            }
        }
        // 立即释放其余在途对冲请求，防止败者镜像浪费连接或拉取正文。
        drop(inflight);

        let Some((winner_idx, response)) = winner else {
            return Err(first_http_failover_err
                .or(first_failover_err)
                .unwrap_or_else(|| {
                    RelayError::new(RelayErrorKind::Network, "all gateway origins failed")
                }));
        };

        match finish_binary_body(response, max_bytes, true).await {
            Ok(bin) => {
                commit_on_success(winner_idx);
                Ok(bin)
            }
            Err(body_err) if !body_err.is_failover => Err(body_err.err),
            Err(body_err) => {
                let err_to_return = body_err.err;
                for &alt_idx in candidates.iter().filter(|&&c| c != winner_idx) {
                    let alt_origin = self.origins[alt_idx].as_str();
                    match self
                        .send_binary_once(
                            alt_origin, method, path, query, bearer, max_bytes, timeout,
                        )
                        .await
                    {
                        Ok(bin) => {
                            commit_on_success(alt_idx);
                            return Ok(bin);
                        }
                        Err(alt_err) if !alt_err.is_failover => {
                            if alt_err.http_status.is_some_and(Self::is_sticky_http_status) {
                                commit_on_success(alt_idx);
                            }
                            return Err(alt_err.err);
                        }
                        Err(_) => {}
                    }
                }
                Err(err_to_return)
            }
        }
    }

    pub async fn send_binary_with_query(
        &self,
        method: Method,
        path: &str,
        query: &[(String, String)],
        token: Option<&str>,
        max_bytes: usize,
        timeout: Duration,
    ) -> Result<BinaryResponse, RelayError> {
        let is_idempotent_read = matches!(method, Method::GET | Method::HEAD);
        let (current_idx, configured_primary_idx, start_epoch, probe_primary_on_ttl) = {
            let mut state = self.routing.lock().unwrap_or_else(|p| p.into_inner());
            let configured_primary = state.pinned_index.unwrap_or(0);
            let expired = state.active_index != configured_primary
                && state
                    .switched_at
                    .is_some_and(|switched| switched.elapsed() >= FALLBACK_TTL);
            let probe_primary = self.origins.len() > 1
                && is_idempotent_read
                && expired
                && !state.primary_probe_inflight;
            if probe_primary {
                state.primary_probe_inflight = true;
            }
            (
                state.active_index,
                configured_primary,
                state.epoch,
                probe_primary,
            )
        };
        let _probe_guard = probe_primary_on_ttl.then(|| PrimaryProbeGuard {
            routing: &self.routing,
        });

        let (primary_idx, alt_indices): (usize, Vec<usize>) = if self.origins.len() <= 1 {
            (0, Vec::new())
        } else if probe_primary_on_ttl {
            let mut alts = Vec::with_capacity(self.origins.len() - 1);
            alts.push(current_idx);
            for offset in 1..self.origins.len() {
                let idx = (current_idx + offset) % self.origins.len();
                if idx != configured_primary_idx && idx != current_idx {
                    alts.push(idx);
                }
            }
            (configured_primary_idx, alts)
        } else {
            let mut alts = Vec::with_capacity(self.origins.len() - 1);
            for offset in 1..self.origins.len() {
                alts.push((current_idx + offset) % self.origins.len());
            }
            (current_idx, alts)
        };

        if is_idempotent_read && !alt_indices.is_empty() {
            let mut candidates = Vec::with_capacity(1 + alt_indices.len());
            candidates.push(primary_idx);
            candidates.extend_from_slice(&alt_indices);
            return self
                .send_hedged_binary_read(
                    &method,
                    path,
                    query,
                    token,
                    max_bytes,
                    timeout,
                    HedgedReadRoute {
                        candidates: &candidates,
                        current_idx,
                        configured_primary_idx,
                        start_epoch,
                        probe_primary_on_ttl,
                    },
                )
                .await;
        }

        let primary_origin = self.origins[primary_idx].as_str();
        match self
            .send_binary_once(
                primary_origin,
                &method,
                path,
                query,
                token,
                max_bytes,
                timeout,
            )
            .await
        {
            Ok(resp) => {
                if probe_primary_on_ttl {
                    self.commit_sticky_route(start_epoch, configured_primary_idx);
                }
                Ok(resp)
            }
            Err(first_err) => {
                if probe_primary_on_ttl {
                    if !first_err.is_failover {
                        if first_err
                            .http_status
                            .is_some_and(Self::is_sticky_http_status)
                        {
                            self.commit_sticky_route(start_epoch, configured_primary_idx);
                        }
                        return Err(first_err.err);
                    }
                    self.refresh_fallback_timer();
                }

                if first_err.is_failover && !alt_indices.is_empty() {
                    if !(probe_primary_on_ttl && primary_idx == configured_primary_idx) {
                        self.sync_failed_origin_to_health(primary_idx);
                    }
                    let mut prev_connect_only = first_err.is_connect;
                    if is_idempotent_read || prev_connect_only {
                        for &alt_idx in &alt_indices {
                            if !is_idempotent_read && !prev_connect_only {
                                break;
                            }
                            let alt_origin = self.origins[alt_idx].as_str();
                            match self
                                .send_binary_once(
                                    alt_origin, &method, path, query, token, max_bytes, timeout,
                                )
                                .await
                            {
                                Ok(resp) => {
                                    let (latest_idx, latest_epoch) = {
                                        let state =
                                            self.routing.lock().unwrap_or_else(|p| p.into_inner());
                                        (state.active_index, state.epoch)
                                    };
                                    let already_switched = !probe_primary_on_ttl
                                        && latest_epoch != start_epoch
                                        && latest_idx == alt_idx;
                                    if !already_switched {
                                        self.commit_sticky_route(start_epoch, alt_idx);
                                    }
                                    return Ok(resp);
                                }
                                Err(alt_err) if !alt_err.is_failover => {
                                    if alt_err.http_status.is_some_and(Self::is_sticky_http_status)
                                    {
                                        self.commit_sticky_route(start_epoch, alt_idx);
                                    }
                                    return Err(alt_err.err);
                                }
                                Err(alt_err) => {
                                    self.sync_failed_origin_to_health(alt_idx);
                                    prev_connect_only &= alt_err.is_connect;
                                }
                            }
                        }
                    }
                }
                Err(first_err.err)
            }
        }
    }

    async fn execute_with_proxy_fallback(
        &self,
        url: &str,
        build: impl Fn(&reqwest::Client) -> reqwest::RequestBuilder,
    ) -> Result<reqwest::Response, SendOnceError> {
        if self.has_live_dead_proxy_mark() {
            let direct = resolve_direct_no_redirect_client_async()
                .await
                .map_err(|e| SendOnceError {
                    err: RelayError::with_reason(
                        RelayErrorKind::Local,
                        "HTTP_CLIENT_INIT_FAILED",
                        e,
                    ),
                    is_failover: false,
                    is_connect: false,
                    http_status: None,
                })?;
            build(&direct).send().await.map_err(|e| {
                if e.is_connect() {
                    self.clear_dead_proxy();
                }
                let is_connect = e.is_connect();
                SendOnceError {
                    err: transport_error(e),
                    is_failover: true,
                    is_connect,
                    http_status: None,
                }
            })
        } else {
            let http = resolve_no_redirect_client_async(url)
                .await
                .map_err(|e| SendOnceError {
                    err: RelayError::with_reason(
                        RelayErrorKind::Local,
                        "HTTP_CLIENT_INIT_FAILED",
                        e,
                    ),
                    is_failover: false,
                    is_connect: false,
                    http_status: None,
                })?;
            match build(&http).send().await {
                Ok(resp) => Ok(resp),
                Err(err)
                    if crate::proxy::http_client::should_fallback_to_direct_on_proxy_error(
                        url, &err,
                    ) =>
                {
                    self.mark_dead_proxy();
                    log::warn!(
                        "[RelayAccount] Local proxy connection refused for {}, falling back to direct connection",
                        crate::url_for_log(url)
                    );
                    let direct = resolve_direct_no_redirect_client_async()
                        .await
                        .map_err(|e| SendOnceError {
                            err: RelayError::with_reason(
                                RelayErrorKind::Local,
                                "HTTP_CLIENT_INIT_FAILED",
                                e,
                            ),
                            is_failover: false,
                            is_connect: false,
                            http_status: None,
                        })?;
                    build(&direct).send().await.map_err(|e| {
                        let is_connect = e.is_connect();
                        SendOnceError {
                            err: transport_error(e),
                            is_failover: true,
                            is_connect,
                            http_status: None,
                        }
                    })
                }
                Err(err) => {
                    let is_connect = err.is_connect();
                    Err(SendOnceError {
                        err: transport_error(err),
                        is_failover: true,
                        is_connect,
                        http_status: None,
                    })
                }
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    async fn send_binary_headers_once(
        &self,
        origin: &str,
        method: &Method,
        path: &str,
        query: &[(String, String)],
        bearer: Option<&str>,
        timeout: Duration,
    ) -> Result<reqwest::Response, SendOnceError> {
        let url = format!("{origin}{API_PREFIX}{path}");
        let header_timeout = timeout.min(BINARY_HEADER_TIMEOUT);
        let response = tokio::time::timeout(
            header_timeout,
            self.execute_with_proxy_fallback(&url, |http| {
                build_binary_request(http, method, &url, query, bearer, timeout)
            }),
        )
        .await
        .map_err(|_| SendOnceError {
            err: RelayError::new(
                RelayErrorKind::Timeout,
                "timed out waiting for response headers",
            ),
            is_failover: true,
            is_connect: false,
            http_status: None,
        })??;

        let status = response.status();
        let is_gateway_answer =
            crate::proxy::forwarder::is_luchikey_gateway_answer(response.headers());
        let retry_after = parse_retry_after(response.headers());
        let content_encoding = response
            .headers()
            .get(header::CONTENT_ENCODING)
            .and_then(|v| v.to_str().ok())
            .map(|s| s.trim().to_ascii_lowercase());
        let content_type = response
            .headers()
            .get(header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        if status.is_redirection() {
            return Err(SendOnceError {
                err: RelayError {
                    status: Some(status.as_u16()),
                    ..RelayError::with_reason(
                        RelayErrorKind::Network,
                        "ANSWERED_BY_WEB_PAGE",
                        format!("HTTP {} with a web page", status.as_u16()),
                    )
                },
                is_failover: true,
                is_connect: true,
                http_status: Some(status),
            });
        }

        if !status.is_success() {
            let err_limit = MAX_BODY_BYTES;
            let raw_body = read_limited(response, err_limit).await.map_err(|e| {
                let is_failover =
                    matches!(e.kind, RelayErrorKind::Network | RelayErrorKind::Timeout);
                SendOnceError {
                    err: e,
                    is_failover,
                    is_connect: false,
                    http_status: Some(status),
                }
            })?;
            let body = decompress_if_needed(content_encoding.as_deref(), raw_body, err_limit)
                .unwrap_or_default();
            let err = decode_gateway_error(status, retry_after, &body);
            let is_failover = should_rotate_http_error(status, is_gateway_answer, &err);
            return Err(SendOnceError {
                err,
                is_failover,
                is_connect: false,
                http_status: Some(status),
            });
        }

        let is_html = content_type.as_deref().is_some_and(|ct| {
            ct.split(';').next().is_some_and(|mime| {
                let m = mime.trim();
                m.eq_ignore_ascii_case("text/html")
                    || m.eq_ignore_ascii_case("application/xhtml+xml")
            })
        });
        if is_html {
            return Err(SendOnceError {
                err: RelayError {
                    status: Some(status.as_u16()),
                    ..RelayError::with_reason(
                        RelayErrorKind::Network,
                        "ANSWERED_BY_WEB_PAGE",
                        format!("HTTP {} with a web page", status.as_u16()),
                    )
                },
                is_failover: true,
                is_connect: true,
                http_status: Some(status),
            });
        }

        Ok(response)
    }

    #[allow(clippy::too_many_arguments)]
    async fn send_binary_once(
        &self,
        origin: &str,
        method: &Method,
        path: &str,
        query: &[(String, String)],
        bearer: Option<&str>,
        max_bytes: usize,
        timeout: Duration,
    ) -> Result<BinaryResponse, SendOnceError> {
        let response = self
            .send_binary_headers_once(origin, method, path, query, bearer, timeout)
            .await?;
        finish_binary_body(
            response,
            max_bytes,
            *method == Method::GET || *method == Method::HEAD,
        )
        .await
    }

    async fn send_once<T: DeserializeOwned>(
        &self,
        origin: &str,
        request: &ApiRequest,
        bearer: Option<&str>,
    ) -> Result<T, SendOnceError> {
        let url = format!("{origin}{API_PREFIX}{}", request.path);
        let timeout = request.timeout_override.unwrap_or_else(|| {
            if request.max_body_bytes.is_some() {
                LARGE_REQUEST_TIMEOUT
            } else {
                REQUEST_TIMEOUT
            }
        });

        let response = self
            .execute_with_proxy_fallback(&url, |http| {
                build_gateway_request(http, &url, request, bearer, timeout)
            })
            .await?;
        let status = response.status();
        let is_gateway_answer =
            crate::proxy::forwarder::is_luchikey_gateway_answer(response.headers());
        let retry_after = parse_retry_after(response.headers());
        let content_encoding = response
            .headers()
            .get(header::CONTENT_ENCODING)
            .and_then(|v| v.to_str().ok())
            .map(|s| s.trim().to_ascii_lowercase());
        let limit = request.max_body_bytes.unwrap_or(MAX_BODY_BYTES);
        let raw_body = read_limited(response, limit).await.map_err(|e| {
            let is_failover = matches!(e.kind, RelayErrorKind::Network | RelayErrorKind::Timeout);
            SendOnceError {
                err: e,
                is_failover,
                is_connect: false,
                http_status: None,
            }
        })?;
        let is_idempotent_read = matches!(request.method, Method::GET | Method::HEAD);
        let body =
            decompress_if_needed(content_encoding.as_deref(), raw_body, limit).map_err(|e| {
                let is_corrupt = is_corrupt_compressed_error(&e);
                SendOnceError {
                    err: e,
                    is_failover: is_corrupt && is_idempotent_read,
                    is_connect: false,
                    http_status: if is_corrupt { None } else { Some(status) },
                }
            })?;
        decode(status, retry_after, &body).map_err(|e| {
            let is_failover = should_rotate_http_error(status, is_gateway_answer, &e);
            let is_connect = e.reason.as_deref() == Some("ANSWERED_BY_WEB_PAGE");
            SendOnceError {
                err: e,
                is_failover,
                is_connect,
                http_status: Some(status),
            }
        })
    }
}

async fn finish_binary_body(
    response: reqwest::Response,
    max_bytes: usize,
    is_idempotent_read: bool,
) -> Result<BinaryResponse, SendOnceError> {
    let status = response.status();
    let content_encoding = response
        .headers()
        .get(header::CONTENT_ENCODING)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.trim().to_ascii_lowercase());
    let content_type = response
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let filename = parse_content_disposition_filename(response.headers());

    let raw_body = read_limited(response, max_bytes).await.map_err(|e| {
        let is_failover = matches!(e.kind, RelayErrorKind::Network | RelayErrorKind::Timeout);
        SendOnceError {
            err: e,
            is_failover,
            is_connect: false,
            http_status: Some(status),
        }
    })?;
    let bytes =
        decompress_if_needed(content_encoding.as_deref(), raw_body, max_bytes).map_err(|e| {
            let is_corrupt = is_corrupt_compressed_error(&e);
            SendOnceError {
                err: e,
                is_failover: is_corrupt && is_idempotent_read,
                is_connect: false,
                http_status: if is_corrupt { None } else { Some(status) },
            }
        })?;

    Ok(BinaryResponse {
        bytes,
        content_type,
        filename,
    })
}

fn build_gateway_request(
    http: &reqwest::Client,
    url: &str,
    request: &ApiRequest,
    bearer: Option<&str>,
    timeout: Duration,
) -> reqwest::RequestBuilder {
    let mut builder = http
        .request(request.method.clone(), url)
        .timeout(timeout)
        .header(header::USER_AGENT, USER_AGENT)
        .header(header::ACCEPT, "application/json")
        .header(header::ACCEPT_ENCODING, "gzip, br")
        .header(header::ACCEPT_LANGUAGE, accept_language());
    if !request.query.is_empty() {
        builder = builder.query(&request.query);
    }
    if let Some(token) = bearer {
        builder = builder.bearer_auth(token);
    }
    if let Some(key) = &request.idempotency_key {
        builder = builder.header("Idempotency-Key", key);
    }
    if let Some(device_id) = &request.checkin_device_id {
        builder = builder.header("X-Checkin-Device-ID", device_id);
    }
    if let Some(body) = &request.body {
        builder = builder.json(body);
    }
    builder
}

fn build_binary_request(
    http: &reqwest::Client,
    method: &Method,
    url: &str,
    query: &[(String, String)],
    bearer: Option<&str>,
    timeout: Duration,
) -> reqwest::RequestBuilder {
    let mut builder = http
        .request(method.clone(), url)
        .timeout(timeout)
        .header(header::USER_AGENT, USER_AGENT)
        .header(header::ACCEPT, "*/*")
        .header(header::ACCEPT_ENCODING, "gzip, br")
        .header(header::ACCEPT_LANGUAGE, accept_language());
    if !query.is_empty() {
        builder = builder.query(query);
    }
    if let Some(token) = bearer {
        builder = builder.bearer_auth(token);
    }
    builder
}

/// 从 `Content-Disposition` 响应头解析文件名，优先遵循 RFC 5987 `filename*`，回退至 `filename`。
pub(super) fn parse_content_disposition_filename(headers: &header::HeaderMap) -> Option<String> {
    let raw = headers.get(header::CONTENT_DISPOSITION)?.to_str().ok()?;
    parse_content_disposition_header_value(raw)
}

fn split_cd_params(raw: &str) -> Vec<&str> {
    let mut parts = Vec::new();
    let bytes = raw.as_bytes();
    let mut start = 0usize;
    let mut in_quotes = false;
    let mut escaped = false;
    for (idx, &b) in bytes.iter().enumerate() {
        if in_quotes {
            if escaped {
                escaped = false;
            } else if b == b'\\' {
                escaped = true;
            } else if b == b'"' {
                in_quotes = false;
            }
        } else if b == b'"' {
            in_quotes = true;
        } else if b == b';' {
            parts.push(&raw[start..idx]);
            start = idx + 1;
        }
    }
    parts.push(&raw[start..]);
    parts
}

fn unquote_cd_value(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.len() >= 2 && trimmed.starts_with('"') && trimmed.ends_with('"') {
        let inner = &trimmed[1..trimmed.len() - 1];
        let mut out = String::with_capacity(inner.len());
        let mut chars = inner.chars();
        while let Some(c) = chars.next() {
            if c == '\\' {
                if let Some(next) = chars.next() {
                    out.push(next);
                }
            } else {
                out.push(c);
            }
        }
        out
    } else {
        trimmed.to_string()
    }
}

fn hex_nibble(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

fn percent_decode_bytes(input: &str) -> Option<Vec<u8>> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                return None;
            }
            let hi = hex_nibble(bytes[i + 1])?;
            let lo = hex_nibble(bytes[i + 2])?;
            out.push((hi << 4) | lo);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    Some(out)
}

fn decode_rfc5987_ext_value(raw: &str) -> Option<String> {
    let unquoted = unquote_cd_value(raw);
    let (charset, rest) = unquoted.split_once('\'')?;
    let (_lang, encoded) = rest.split_once('\'')?;
    let bytes = percent_decode_bytes(encoded)?;
    let decoded = match charset.trim().to_ascii_lowercase().as_str() {
        "" | "utf-8" | "utf8" | "us-ascii" => String::from_utf8(bytes).ok()?,
        "iso-8859-1" | "latin1" => bytes.into_iter().map(char::from).collect(),
        _ => return None,
    };
    let trimmed = decoded.trim();
    (!trimmed.is_empty()).then(|| trimmed.to_string())
}

pub(super) fn parse_content_disposition_header_value(raw: &str) -> Option<String> {
    let mut ext_filename: Option<String> = None;
    let mut plain_filename: Option<String> = None;
    for param in split_cd_params(raw).into_iter().skip(1) {
        let Some((key, value)) = param.split_once('=') else {
            continue;
        };
        let key = key.trim().to_ascii_lowercase();
        if key == "filename*" {
            if let Some(decoded) = decode_rfc5987_ext_value(value) {
                ext_filename = Some(decoded);
            }
        } else if key == "filename" {
            let unquoted = unquote_cd_value(value);
            let trimmed = unquoted.trim();
            if !trimmed.is_empty() {
                plain_filename = Some(trimmed.to_string());
            }
        }
    }
    ext_filename.or(plain_filename)
}

/// 按应用的界面语言要网关的本地化文案（分组名、兑换结果）。
fn accept_language() -> String {
    match crate::settings::get_settings().language.as_deref() {
        Some("zh-TW") => "zh-TW".to_string(),
        Some("zh") | None => "zh-CN".to_string(),
        Some(lang) if lang.len() <= 8 && lang.bytes().all(|b| b.is_ascii_alphabetic()) => {
            lang.to_string()
        }
        Some(_) => "zh-CN".to_string(),
    }
}

pub(super) fn transport_error(error: reqwest::Error) -> RelayError {
    let kind = if error.is_timeout() {
        RelayErrorKind::Timeout
    } else {
        RelayErrorKind::Network
    };
    RelayError::new(kind, error.without_url().to_string())
}

fn parse_retry_after(headers: &header::HeaderMap) -> Option<u64> {
    let raw = headers.get(header::RETRY_AFTER)?.to_str().ok()?.trim();
    if let Ok(secs) = raw.parse::<u64>() {
        return Some(secs.min(MAX_RETRY_AFTER_SECS));
    }
    let target = chrono::DateTime::parse_from_rfc2822(raw).ok()?;
    let wait_secs = target
        .signed_duration_since(chrono::Utc::now())
        .num_seconds();
    if wait_secs <= 0 {
        return None;
    }
    Some((wait_secs as u64).min(MAX_RETRY_AFTER_SECS))
}

pub(super) async fn read_limited(
    mut response: reqwest::Response,
    max_bytes: usize,
) -> Result<Vec<u8>, RelayError> {
    let too_large = || RelayError::new(RelayErrorKind::UnexpectedResponse, "response is too large");
    if response
        .content_length()
        .is_some_and(|len| len > max_bytes as u64)
    {
        return Err(too_large());
    }
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(transport_error)? {
        if body.len().saturating_add(chunk.len()) > max_bytes {
            return Err(too_large());
        }
        body.extend_from_slice(&chunk);
    }
    Ok(body)
}

const CORRUPT_COMPRESSED_REASON: &str = "INVALID_COMPRESSED_RESPONSE";

pub(super) fn is_corrupt_compressed_error(err: &RelayError) -> bool {
    err.kind == RelayErrorKind::UnexpectedResponse
        && err.reason.as_deref() == Some(CORRUPT_COMPRESSED_REASON)
}

fn read_decoder_limited<R: Read>(mut reader: R, max_bytes: usize) -> Result<Vec<u8>, RelayError> {
    let mut capped = (&mut reader).take((max_bytes as u64).saturating_add(1));
    let mut out = Vec::new();
    capped.read_to_end(&mut out).map_err(|_| {
        RelayError::with_reason(
            RelayErrorKind::UnexpectedResponse,
            CORRUPT_COMPRESSED_REASON,
            "invalid compressed response",
        )
    })?;
    if out.len() > max_bytes {
        return Err(RelayError::new(
            RelayErrorKind::UnexpectedResponse,
            "response is too large",
        ));
    }
    Ok(out)
}

pub(super) fn decompress_if_needed(
    encoding: Option<&str>,
    body: Vec<u8>,
    max_bytes: usize,
) -> Result<Vec<u8>, RelayError> {
    match encoding {
        None | Some("") | Some("identity") => Ok(body),
        Some("gzip" | "x-gzip") => {
            let decoder = flate2::read::GzDecoder::new(body.as_slice());
            read_decoder_limited(decoder, max_bytes)
        }
        Some("br") => {
            let decoder = brotli::Decompressor::new(body.as_slice(), 4096);
            read_decoder_limited(decoder, max_bytes)
        }
        Some(_) => Ok(body),
    }
}

fn decode<T: DeserializeOwned>(
    status: StatusCode,
    retry_after: Option<u64>,
    body: &[u8],
) -> Result<T, RelayError> {
    let parsed: Option<Value> = serde_json::from_slice(body).ok();
    // 网关的接口从不跳转，也从不回网页：中间有别的东西答了话（要先登录的 Wi-Fi、安全软件）。
    // 当成连不上处理，旧数据照常显示，别让用户去更新软件。
    let is_page = body.trim_ascii_start().first() == Some(&b'<');
    if status.is_redirection() || (status.is_success() && parsed.is_none() && is_page) {
        return Err(RelayError {
            status: Some(status.as_u16()),
            ..RelayError::with_reason(
                RelayErrorKind::Network,
                "ANSWERED_BY_WEB_PAGE",
                format!("HTTP {} with a web page", status.as_u16()),
            )
        });
    }
    if !status.is_success() {
        return Err(decode_gateway_error(status, retry_after, body));
    }

    let unexpected = |message: String| RelayError {
        status: Some(status.as_u16()),
        ..RelayError::new(RelayErrorKind::UnexpectedResponse, message)
    };
    let Some(Value::Object(envelope)) = parsed else {
        return Err(unexpected("response is not a JSON object".into()));
    };
    if envelope.get("code").and_then(Value::as_i64) != Some(0) {
        let message = envelope
            .get("message")
            .and_then(Value::as_str)
            .map(truncate)
            .unwrap_or_else(|| "response has no success code".into());
        let reason = envelope
            .get("reason")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let metadata = error_metadata(Some(&Value::Object(envelope)));
        return Err(RelayError {
            reason,
            ..unexpected(message)
        }
        .with_metadata(metadata));
    }
    let data = envelope.get("data").cloned().unwrap_or(Value::Null);
    // 不带 serde 的原文：里面可能有回应里的值（令牌、Key）
    serde_json::from_value(data)
        .map_err(|e| unexpected(format!("unexpected data ({:?})", e.classify())))
}

fn decode_gateway_error(status: StatusCode, retry_after: Option<u64>, body: &[u8]) -> RelayError {
    let parsed: Option<Value> = serde_json::from_slice(body).ok();
    let (reason, message) = error_fields(parsed.as_ref(), status);
    let metadata = error_metadata(parsed.as_ref());
    RelayError::from_gateway(status.as_u16(), reason, message, retry_after).with_metadata(metadata)
}

/// 从错误回应里提取 `metadata` 映射（限制最多 16 项、单值 256 字）。
fn error_metadata(body: Option<&Value>) -> Option<BTreeMap<String, String>> {
    let body = body?;
    let object = body
        .get("metadata")
        .and_then(Value::as_object)
        .or_else(|| {
            body.get("error")
                .and_then(|e| e.get("metadata"))
                .and_then(Value::as_object)
        })?;
    let mut map = BTreeMap::new();
    for (k, v) in object {
        let val = match v {
            Value::String(s) => s.clone(),
            Value::Number(n) => n.to_string(),
            Value::Bool(b) => b.to_string(),
            _ => continue,
        };
        map.insert(k.clone(), val);
    }
    sanitize_metadata(map)
}

/// 从错误回应里取原因码和原文，兼容网关的三种错误格式。
fn error_fields(body: Option<&Value>, status: StatusCode) -> (Option<String>, String) {
    let text = |value: Option<&Value>| {
        value
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
    };
    let Some(body) = body else {
        return (None, format!("HTTP {}", status.as_u16()));
    };
    let reason = text(body.get("reason"))
        .or_else(|| text(body.get("code")))
        .or_else(|| text(body.get("error").and_then(|e| e.get("code"))))
        .filter(|r| r.len() <= 64 && r.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_'));
    let message = text(body.get("message"))
        .or_else(|| text(body.get("error").and_then(|e| e.get("message"))))
        .or_else(|| text(body.get("error")))
        .map(|m| truncate(&m))
        .unwrap_or_else(|| format!("HTTP {}", status.as_u16()));
    (reason, message)
}

fn truncate(text: &str) -> String {
    text.chars().take(MAX_MESSAGE_CHARS).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn decode_value(status: u16, body: &str) -> Result<Value, RelayError> {
        decode(StatusCode::from_u16(status).unwrap(), None, body.as_bytes())
    }

    #[test]
    fn origin_must_be_https_or_loopback() {
        let client = GatewayClient::new("https://sub2api.luchikey.com").unwrap();
        assert_eq!(
            format!("{}{API_PREFIX}", client.effective_origin()),
            "https://sub2api.luchikey.com/api/v1"
        );
        assert_eq!(client.origin(), crate::edition::HOME_URL);
        assert_eq!(client.host(), "sub2api.luchikey.com");
        assert!(GatewayClient::new(crate::edition::HOME_URL).is_ok());
        assert!(GatewayClient::new("http://127.0.0.1:8080").is_ok());

        for bad in [
            "http://sub2api.luchikey.com",
            "https://sub2api.luchikey.com/api",
            "https://user:pw@sub2api.luchikey.com",
            "https://sub2api.luchikey.com/?a=1",
            "ftp://sub2api.luchikey.com",
            "not a url",
        ] {
            assert!(GatewayClient::new(bad).is_err(), "{bad} should be refused");
        }
    }

    #[test]
    fn success_envelope_yields_data() {
        let value = decode_value(200, r#"{"code":0,"message":"success","data":{"a":1}}"#).unwrap();
        assert_eq!(value, json!({"a": 1}));
        // 没有 data 的成功回应（如删除）解析成 null
        assert!(decode::<()>(StatusCode::OK, None, br#"{"code":0,"message":"success"}"#).is_ok());
    }

    #[test]
    fn success_status_without_zero_code_is_unexpected() {
        let error = decode_value(200, r#"{"code":500,"message":"boom"}"#).unwrap_err();
        assert_eq!(error.kind, RelayErrorKind::UnexpectedResponse);
        assert_eq!(error.message, "boom");
        for garbled in ["", "ok", "[1]"] {
            let error = decode_value(200, garbled).unwrap_err();
            assert_eq!(error.kind, RelayErrorKind::UnexpectedResponse, "{garbled}");
        }
    }

    /// 要先登录的 Wi-Fi 会拿网页或跳转顶替网关的回应：是网络问题，不是软件太旧。
    #[test]
    fn a_web_page_instead_of_the_gateway_is_a_network_problem() {
        for (status, body) in [
            (200, "<html>login</html>"),
            (200, "\r\n  <!DOCTYPE html>"),
            (302, ""),
            (307, "<a href=\"http://wifi.example\">"),
        ] {
            let error = decode_value(status, body).unwrap_err();
            assert_eq!(error.kind, RelayErrorKind::Network, "{status} {body}");
            assert_eq!(error.reason.as_deref(), Some("ANSWERED_BY_WEB_PAGE"));
            assert_eq!(error.status, Some(status));
        }
        // CDN 自己的报错页带着 5xx：照旧算服务器出错。
        let error = decode_value(502, "<html>Bad gateway</html>").unwrap_err();
        assert_eq!(error.kind, RelayErrorKind::Server);
    }

    #[test]
    fn handler_error_envelope() {
        let error = decode_value(
            409,
            r#"{"code":409,"message":"redeem code already used","reason":"REDEEM_CODE_USED"}"#,
        )
        .unwrap_err();
        assert_eq!(error.kind, RelayErrorKind::Conflict);
        assert_eq!(error.reason.as_deref(), Some("REDEEM_CODE_USED"));
        assert_eq!(error.status, Some(409));
    }

    #[test]
    fn middleware_error_with_string_code() {
        let error = decode_value(
            401,
            r#"{"code":"TOKEN_EXPIRED","message":"Token has expired","error":{"type":"token_expired","message":"Token has expired","code":"TOKEN_EXPIRED"}}"#,
        )
        .unwrap_err();
        assert_eq!(error.kind, RelayErrorKind::SessionExpired);
        assert_eq!(error.reason.as_deref(), Some("TOKEN_EXPIRED"));
        assert!(error.is_unauthorized());
    }

    #[test]
    fn rate_limit_body_and_retry_after() {
        let mut headers = header::HeaderMap::new();
        headers.insert(header::RETRY_AFTER, "120".parse().unwrap());
        let retry_after = parse_retry_after(&headers);
        let error = decode::<Value>(
            StatusCode::TOO_MANY_REQUESTS,
            retry_after,
            br#"{"error":"rate limit exceeded","message":"Too many requests, please try again later"}"#,
        )
        .unwrap_err();
        assert_eq!(error.kind, RelayErrorKind::RateLimited);
        assert_eq!(error.retry_after, Some(120));
        assert_eq!(
            error.reason, None,
            "free text in `error` is not a reason code"
        );

        headers.insert(header::RETRY_AFTER, "999999999".parse().unwrap());
        assert_eq!(parse_retry_after(&headers), Some(MAX_RETRY_AFTER_SECS));
        headers.insert(
            header::RETRY_AFTER,
            "Wed, 21 Oct 2015 07:28:00 GMT".parse().unwrap(),
        );
        assert_eq!(parse_retry_after(&headers), None);
    }

    #[test]
    fn non_json_error_keeps_the_status() {
        let error = decode_value(502, "<html>Bad Gateway</html>").unwrap_err();
        assert_eq!(error.kind, RelayErrorKind::Server);
        assert_eq!(error.message, "HTTP 502");
    }

    #[test]
    fn long_messages_are_truncated() {
        let long = "x".repeat(2000);
        let body = json!({"code": 400, "message": long}).to_string();
        let error = decode_value(400, &body).unwrap_err();
        assert_eq!(error.message.chars().count(), MAX_MESSAGE_CHARS);
    }

    #[test]
    fn request_builders_do_not_share_state() {
        let base = ApiRequest::get("/keys");
        let paged = base.clone().with_query("page", 2);
        assert!(base.query.is_empty());
        assert_eq!(paged.query, vec![("page".to_string(), "2".to_string())]);
        let created = ApiRequest::post("/keys", json!({})).with_idempotency_key("abc");
        assert_eq!(created.idempotency_key.as_deref(), Some("abc"));
        assert_eq!(created.method, Method::POST);
    }

    #[test]
    fn idempotency_keys_must_look_like_a_uuid() {
        let id = "0F8FAD5B-D9CB-469F-A165-70867728950E";
        assert_eq!(
            normalize_idempotency_key(id).as_deref(),
            Some("0f8fad5b-d9cb-469f-a165-70867728950e")
        );
        for bad in [
            "",
            "not-a-uuid",
            "ord-0f8fad5b-d9cb-469f-a165-70867728950e",
            "0f8fad5b-d9cb-469f-a165-70867728950e\n",
            "0f8fad5b-d9cb-469f-a165-70867728950g",
            "0f8fad5b d9cb 469f a165 70867728950e",
        ] {
            assert_eq!(normalize_idempotency_key(bad), None, "{bad:?}");
        }
    }

    #[test]
    fn request_debug_redacts_body_values() {
        let req = ApiRequest::post(
            "/user/totp/setup",
            json!({
                "password": "pw-secret-value",
                "refresh_token": "rt-secret-value",
                "totp_code": "654321",
                "setup_token": "setup-secret-value",
            }),
        )
        .with_idempotency_key("idem-secret");
        let printed = format!("{req:?}");
        assert!(!printed.contains("pw-secret-value"));
        assert!(!printed.contains("rt-secret-value"));
        assert!(!printed.contains("654321"));
        assert!(!printed.contains("setup-secret-value"));
        assert!(!printed.contains("idem-secret"));
        assert!(printed.contains("password"));
    }

    #[test]
    fn decompresses_gzip_and_brotli_and_blocks_zip_bombs() {
        use std::io::Write;
        let payload = br#"{"code":0,"message":"ok","data":{"hello":"world"}}"#;

        let mut gz = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
        gz.write_all(payload).unwrap();
        let gz_bytes = gz.finish().unwrap();
        assert_eq!(
            decompress_if_needed(Some("gzip"), gz_bytes, 1024).unwrap(),
            payload
        );

        let mut br_bytes = Vec::new();
        {
            let mut br = brotli::CompressorWriter::new(&mut br_bytes, 4096, 5, 22);
            br.write_all(payload).unwrap();
        }
        assert_eq!(
            decompress_if_needed(Some("br"), br_bytes, 1024).unwrap(),
            payload
        );

        // 解压后超出 max_bytes 必须拒绝（防止压缩炸弹）
        let huge = vec![b'a'; 4096];
        let mut gz_huge = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::best());
        gz_huge.write_all(&huge).unwrap();
        let gz_huge_bytes = gz_huge.finish().unwrap();
        assert!(gz_huge_bytes.len() < 512);
        let err = decompress_if_needed(Some("gzip"), gz_huge_bytes, 512).unwrap_err();
        assert_eq!(err.kind, RelayErrorKind::UnexpectedResponse);
        assert!(
            !is_corrupt_compressed_error(&err),
            "oversized response must not be classified as corrupt compressed stream"
        );

        let corrupt_err =
            decompress_if_needed(Some("gzip"), b"not-a-valid-gzip-stream".to_vec(), 512)
                .unwrap_err();
        assert_eq!(corrupt_err.kind, RelayErrorKind::UnexpectedResponse);
        assert!(
            is_corrupt_compressed_error(&corrupt_err),
            "corrupt compressed stream must be failover-eligible on idempotent reads"
        );
    }

    #[tokio::test]
    async fn sticky_fallback_on_connect_error_and_safe_retry_invariants() {
        use std::io::{Read as _, Write as _};
        use std::net::TcpListener;

        // 1) 主端口直接关闭（模拟连接拒绝/SNI RST），备用端口返回 200 OK
        let dead = TcpListener::bind("127.0.0.1:0").unwrap();
        let dead_port = dead.local_addr().unwrap().port();
        drop(dead);

        let fb = TcpListener::bind("127.0.0.1:0").unwrap();
        let fb_port = fb.local_addr().unwrap().port();
        let handle = std::thread::spawn(move || {
            for _ in 0..2 {
                if let Ok((mut stream, _)) = fb.accept() {
                    let mut buf = [0u8; 512];
                    let _ = stream.read(&mut buf);
                    let body = r#"{"code":0,"message":"ok","data":{"ping":"pong"}}"#;
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        body.len(),
                        body
                    );
                    let _ = stream.write_all(resp.as_bytes());
                }
            }
        });

        let client = GatewayClient::new_with_fallback(
            &format!("http://127.0.0.1:{dead_port}"),
            &format!("http://127.0.0.1:{fb_port}"),
        )
        .unwrap();
        assert_eq!(client.host(), "127.0.0.1");
        assert_eq!(client.effective_origin(), client.origin());

        let res: serde_json::Value = client.send(&ApiRequest::get("/ping"), None).await.unwrap();
        assert_eq!(res["ping"], "pong");
        // 已记住粘性备用域
        assert_eq!(
            client.effective_origin(),
            format!("http://127.0.0.1:{fb_port}")
        );

        // 即使无 idempotency_key 的 POST 在主域连接拒绝时也可安全回退（已切粘性直连备用域）
        let res2: serde_json::Value = client
            .send(&ApiRequest::post("/ping", json!({})), None)
            .await
            .unwrap();
        assert_eq!(res2["ping"], "pong");
        let _ = handle.join();

        // 2) 安全重试策略断言：HTTP 响应与无幂等键超时 POST 不得跨域名重放
        assert!(GatewayClient::can_fallback_retry(
            &ApiRequest::get("/k"),
            false
        ));
        assert!(GatewayClient::can_fallback_retry(
            &ApiRequest::post("/k", json!({})).with_idempotency_key("idem-1"),
            false
        ));
        assert!(!GatewayClient::can_fallback_retry(
            &ApiRequest::post("/k", json!({})),
            false
        ));
        assert!(GatewayClient::can_fallback_retry(
            &ApiRequest::post("/k", json!({})),
            true
        ));

        // 3) 黑洞超时场景：无幂等键 POST 超时不重放写请求，但只读探路后应翻转粘性域至备用域
        let blackhole = TcpListener::bind("127.0.0.1:0").unwrap();
        let bh_port = blackhole.local_addr().unwrap().port();
        let _bh_handle = std::thread::spawn(move || {
            let mut held = Vec::new();
            while let Ok((stream, _)) = blackhole.accept() {
                held.push(stream);
            }
        });

        let fb2 = TcpListener::bind("127.0.0.1:0").unwrap();
        let fb2_port = fb2.local_addr().unwrap().port();
        let post_replayed = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let post_replayed_c = post_replayed.clone();
        let fb2_handle = std::thread::spawn(move || {
            if let Ok((mut stream, _)) = fb2.accept() {
                let mut buf = [0u8; 512];
                let n = stream.read(&mut buf).unwrap_or(0);
                let req_head = String::from_utf8_lossy(&buf[..n]);
                if req_head.starts_with("POST ") {
                    post_replayed_c.store(true, std::sync::atomic::Ordering::Relaxed);
                }
                let body = r#"{"code":0,"message":"ok","data":{}}"#;
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                let _ = stream.write_all(resp.as_bytes());
            }
        });

        let bh_client = GatewayClient::new_with_fallback(
            &format!("http://127.0.0.1:{bh_port}"),
            &format!("http://127.0.0.1:{fb2_port}"),
        )
        .unwrap();
        let timeout_err = bh_client
            .send::<serde_json::Value>(
                &ApiRequest::post("/auth/refresh", json!({}))
                    .with_timeout(Duration::from_millis(200)),
                None,
            )
            .await
            .unwrap_err();
        assert_eq!(timeout_err.kind, RelayErrorKind::Timeout);
        assert!(!post_replayed.load(std::sync::atomic::Ordering::Relaxed));
        assert_eq!(
            bh_client.effective_origin(),
            format!("http://127.0.0.1:{fb2_port}")
        );
        let _ = fb2_handle.join();
    }

    #[test]
    fn cn_origin_starts_on_cn_with_unified_host_and_rewrites_return_url() {
        let cn_client = GatewayClient::new(crate::edition::HOME_CN_URL).unwrap();
        assert_eq!(cn_client.origin(), crate::edition::HOME_URL);
        assert_eq!(cn_client.effective_origin(), crate::edition::HOME_CN_URL);
        assert_eq!(cn_client.host(), "sub2api.luchikey.com");

        let order_req = ApiRequest::post(
            "/payment/orders",
            json!({
                "amount": 100,
                "return_url": "https://sub2api.luchikey.com/orders?id=1#pay"
            }),
        )
        .with_idempotency_key("11111111-1111-4111-8111-111111111111");
        let mapped = GatewayClient::request_for_origin(&order_req, crate::edition::HOME_CN_URL);
        assert_eq!(
            mapped.body.as_ref().unwrap()["return_url"],
            "https://sub2api.luchikey.cn/orders?id=1#pay"
        );
        let mapped_back =
            GatewayClient::request_for_origin(mapped.as_ref(), crate::edition::HOME_URL);
        assert_eq!(
            mapped_back.body.as_ref().unwrap()["return_url"],
            "https://luchikeyai.com/orders?id=1#pay"
        );
    }

    #[tokio::test]
    async fn sticky_status_filter_epoch_cas_and_ttl_probe() {
        use std::io::{Read as _, Write as _};
        use std::net::TcpListener;

        assert!(GatewayClient::is_sticky_http_status(StatusCode::OK));
        assert!(GatewayClient::is_sticky_http_status(StatusCode::NOT_FOUND));
        assert!(!GatewayClient::is_sticky_http_status(
            StatusCode::REQUEST_TIMEOUT
        ));
        assert!(!GatewayClient::is_sticky_http_status(
            StatusCode::TOO_MANY_REQUESTS
        ));
        assert!(!GatewayClient::is_sticky_http_status(
            StatusCode::from_u16(499).unwrap()
        ));
        assert!(!GatewayClient::is_sticky_http_status(
            StatusCode::BAD_GATEWAY
        ));

        // 1) 备用域返回 502 时不应固化粘性
        let dead = TcpListener::bind("127.0.0.1:0").unwrap();
        let dead_port = dead.local_addr().unwrap().port();
        drop(dead);

        let fb_502 = TcpListener::bind("127.0.0.1:0").unwrap();
        let fb_port = fb_502.local_addr().unwrap().port();
        let h_502 = std::thread::spawn(move || {
            if let Ok((mut stream, _)) = fb_502.accept() {
                let mut buf = [0u8; 512];
                let _ = stream.read(&mut buf);
                let _ = stream.write_all(
                    b"HTTP/1.1 502 Bad Gateway\r\nContent-Length: 3\r\nConnection: close\r\n\r\nbad",
                );
            }
        });
        let client = GatewayClient::new_with_fallback(
            &format!("http://127.0.0.1:{dead_port}"),
            &format!("http://127.0.0.1:{fb_port}"),
        )
        .unwrap();
        let err = client
            .send::<serde_json::Value>(&ApiRequest::get("/ping"), None)
            .await
            .unwrap_err();
        assert_eq!(err.status, Some(502));
        assert_eq!(client.effective_origin(), client.origin());
        let _ = h_502.join();

        // 2) TTL 到期后 GET 探回主域并切回
        let primary = TcpListener::bind("127.0.0.1:0").unwrap();
        let primary_port = primary.local_addr().unwrap().port();
        let h_primary = std::thread::spawn(move || {
            if let Ok((mut stream, _)) = primary.accept() {
                let mut buf = [0u8; 512];
                let _ = stream.read(&mut buf);
                let body = r#"{"code":0,"message":"ok","data":{"ok":true}}"#;
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                let _ = stream.write_all(resp.as_bytes());
            }
        });
        let client_ttl = GatewayClient::new_with_fallback(
            &format!("http://127.0.0.1:{primary_port}"),
            &format!("http://127.0.0.1:{dead_port}"),
        )
        .unwrap();
        client_ttl.force_fallback_age_for_test(FALLBACK_TTL + Duration::from_secs(10));
        assert_ne!(client_ttl.effective_origin(), client_ttl.origin());
        let res: serde_json::Value = client_ttl
            .send(&ApiRequest::get("/ping"), None)
            .await
            .unwrap();
        assert_eq!(res["ok"], true);
        assert_eq!(client_ttl.effective_origin(), client_ttl.origin());
        let _ = h_primary.join();

        // 3) CAS epoch 防陈旧写回
        client_ttl.commit_sticky_route(0, 1);
        assert_eq!(client_ttl.effective_origin(), client_ttl.origin());
    }

    #[tokio::test]
    async fn mirror_ring_failover_and_com_initial_origin() {
        use std::io::{Read as _, Write as _};
        use std::net::TcpListener;

        // 1) 官方各镜像域初始化均共享统一凭据主机名，并按环形顺序输出候选域
        let cc = GatewayClient::new(crate::edition::HOME_URL).unwrap();
        assert_eq!(cc.host(), "sub2api.luchikey.com");
        assert_eq!(
            cc.candidate_origins(),
            vec![
                crate::edition::HOME_URL,
                crate::edition::HOME_CC_URL,
                crate::edition::HOME_ORG_URL,
                crate::edition::HOME_CN_URL,
                crate::edition::HOME_FALLBACK_URL,
            ]
        );
        let cn = GatewayClient::new(crate::edition::HOME_CN_URL).unwrap();
        assert_eq!(cn.host(), "sub2api.luchikey.com");
        assert_eq!(
            cn.candidate_origins(),
            vec![
                crate::edition::HOME_CN_URL,
                crate::edition::HOME_FALLBACK_URL,
                crate::edition::HOME_URL,
                crate::edition::HOME_CC_URL,
                crate::edition::HOME_ORG_URL,
            ]
        );
        let com = GatewayClient::new(crate::edition::HOME_FALLBACK_URL).unwrap();
        assert_eq!(com.host(), "sub2api.luchikey.com");
        assert_eq!(com.effective_origin(), crate::edition::HOME_FALLBACK_URL);
        assert_eq!(
            com.candidate_origins(),
            vec![
                crate::edition::HOME_FALLBACK_URL,
                crate::edition::HOME_URL,
                crate::edition::HOME_CC_URL,
                crate::edition::HOME_ORG_URL,
                crate::edition::HOME_CN_URL,
            ]
        );

        // 2) 前两域不可达时自动穿透到第 3 域并固化粘性
        let dead1 = TcpListener::bind("127.0.0.1:0").unwrap();
        let dead1_port = dead1.local_addr().unwrap().port();
        drop(dead1);
        let dead2 = TcpListener::bind("127.0.0.1:0").unwrap();
        let dead2_port = dead2.local_addr().unwrap().port();
        drop(dead2);

        let third = TcpListener::bind("127.0.0.1:0").unwrap();
        let third_port = third.local_addr().unwrap().port();
        let h_third = std::thread::spawn(move || {
            if let Ok((mut stream, _)) = third.accept() {
                let mut buf = [0u8; 512];
                let _ = stream.read(&mut buf);
                let body = r#"{"code":0,"message":"ok","data":{"node":"third"}}"#;
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                let _ = stream.write_all(resp.as_bytes());
            }
        });

        let ring_client = GatewayClient::new_with_origins(&[
            &format!("http://127.0.0.1:{dead1_port}"),
            &format!("http://127.0.0.1:{dead2_port}"),
            &format!("http://127.0.0.1:{third_port}"),
        ])
        .unwrap();
        let res: serde_json::Value = ring_client
            .send(&ApiRequest::get("/ping"), None)
            .await
            .unwrap();
        assert_eq!(res["node"], "third");
        assert_eq!(
            ring_client.effective_origin(),
            format!("http://127.0.0.1:{third_port}")
        );
        assert_eq!(
            ring_client.candidate_origins(),
            vec![
                format!("http://127.0.0.1:{third_port}"),
                format!("http://127.0.0.1:{dead1_port}"),
                format!("http://127.0.0.1:{dead2_port}"),
            ]
        );
        let _ = h_third.join();

        // 3) ensure_preferred_origin 同样支持穿透两域探测到第 3 域
        let probe_third = TcpListener::bind("127.0.0.1:0").unwrap();
        let probe_port = probe_third.local_addr().unwrap().port();
        let h_probe = std::thread::spawn(move || {
            if let Ok((mut stream, _)) = probe_third.accept() {
                let mut buf = [0u8; 512];
                let _ = stream.read(&mut buf);
                let body = r#"{"code":0,"message":"ok","data":{}}"#;
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                let _ = stream.write_all(resp.as_bytes());
            }
        });
        let probe_client = GatewayClient::new_with_origins(&[
            &format!("http://127.0.0.1:{dead1_port}"),
            &format!("http://127.0.0.1:{dead2_port}"),
            &format!("http://127.0.0.1:{probe_port}"),
        ])
        .unwrap();
        probe_client.ensure_preferred_origin().await;
        assert_eq!(
            probe_client.effective_origin(),
            format!("http://127.0.0.1:{probe_port}")
        );
        let _ = h_probe.join();
    }

    #[tokio::test]
    async fn ensure_preferred_origin_skips_reprobe_during_cooldown() {
        let l1 = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let dead_primary = l1.local_addr().unwrap().port();
        drop(l1);
        let l2 = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let dead_fb = l2.local_addr().unwrap().port();
        drop(l2);
        let client = GatewayClient::new_with_fallback(
            &format!("http://127.0.0.1:{dead_primary}"),
            &format!("http://127.0.0.1:{dead_fb}"),
        )
        .unwrap();
        client.ensure_preferred_origin().await;
        assert!(client.last_failed_probe_at.lock().unwrap().is_some());
        let recorded = *client.last_failed_probe_at.lock().unwrap();
        client.ensure_preferred_origin().await;
        assert_eq!(*client.last_failed_probe_at.lock().unwrap(), recorded);
    }

    #[tokio::test]
    async fn concurrent_fallback_reads_fan_out_after_first_switch() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};

        // 模拟主域传输立即中断（Windows 对未监听 localhost 端口 SYN 重传 ~2.05s，改由立即断开触发即时传输错误）
        let dead_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let dead_port = dead_listener.local_addr().unwrap().port();
        let dead_srv = tokio::spawn(async move {
            while let Ok((stream, _)) = dead_listener.accept().await {
                drop(stream);
            }
        });

        let fb_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let fb_port = fb_listener.local_addr().unwrap().port();
        let active = Arc::new(AtomicUsize::new(0));
        let max_in_flight = Arc::new(AtomicUsize::new(0));
        let active_srv = Arc::clone(&active);
        let max_srv = Arc::clone(&max_in_flight);

        let server = tokio::spawn(async move {
            loop {
                let Ok((mut stream, _)) = fb_listener.accept().await else {
                    break;
                };
                let act = Arc::clone(&active_srv);
                let mx = Arc::clone(&max_srv);
                tokio::spawn(async move {
                    let mut buf = [0u8; 1024];
                    let _ = stream.read(&mut buf).await;
                    let cur = act.fetch_add(1, Ordering::SeqCst) + 1;
                    mx.fetch_max(cur, Ordering::SeqCst);
                    tokio::time::sleep(Duration::from_millis(120)).await;
                    act.fetch_sub(1, Ordering::SeqCst);
                    let body = r#"{"code":0,"message":"ok","data":{"ok":true}}"#;
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        body.len(),
                        body
                    );
                    let _ = stream.write_all(resp.as_bytes()).await;
                });
            }
        });

        let client = GatewayClient::new_with_fallback(
            &format!("http://127.0.0.1:{dead_port}"),
            &format!("http://127.0.0.1:{fb_port}"),
        )
        .unwrap();

        let started = Instant::now();
        let req1 = ApiRequest::get("/ping");
        let req2 = ApiRequest::get("/ping");
        let req3 = ApiRequest::get("/ping");
        let req4 = ApiRequest::get("/ping");
        let (r1, r2, r3, r4) = tokio::join!(
            client.send::<serde_json::Value>(&req1, None),
            client.send::<serde_json::Value>(&req2, None),
            client.send::<serde_json::Value>(&req3, None),
            client.send::<serde_json::Value>(&req4, None),
        );
        let elapsed = started.elapsed();
        assert_eq!(r1.unwrap()["ok"], true);
        assert_eq!(r2.unwrap()["ok"], true);
        assert_eq!(r3.unwrap()["ok"], true);
        assert_eq!(r4.unwrap()["ok"], true);

        let peak = max_in_flight.load(Ordering::SeqCst);
        eprintln!("concurrent_fallback_reads peak={peak}, elapsed={elapsed:?}");
        assert!(
            peak >= 2,
            "expected concurrent fan-out after switch, got max_in_flight={peak}"
        );
        assert!(
            elapsed < Duration::from_millis(420),
            "expected faster than serial 480ms, got {elapsed:?}"
        );
        dead_srv.abort();
        server.abort();
    }

    #[tokio::test]
    async fn concurrent_non_idempotent_writes_never_replay_and_probe_once() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};

        let primary_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let primary_port = primary_listener.local_addr().unwrap().port();
        let primary_srv = tokio::spawn(async move {
            loop {
                let Ok((mut stream, _)) = primary_listener.accept().await else {
                    break;
                };
                tokio::spawn(async move {
                    let mut buf = [0u8; 1024];
                    let _ = stream.read(&mut buf).await;
                    tokio::time::sleep(Duration::from_millis(400)).await;
                });
            }
        });

        let fb_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let fb_port = fb_listener.local_addr().unwrap().port();
        let probe_cnt = Arc::new(AtomicUsize::new(0));
        let post_cnt = Arc::new(AtomicUsize::new(0));
        let p_srv = Arc::clone(&probe_cnt);
        let w_srv = Arc::clone(&post_cnt);
        let fb_srv = tokio::spawn(async move {
            loop {
                let Ok((mut stream, _)) = fb_listener.accept().await else {
                    break;
                };
                let pc = Arc::clone(&p_srv);
                let wc = Arc::clone(&w_srv);
                tokio::spawn(async move {
                    let mut buf = [0u8; 2048];
                    let n = stream.read(&mut buf).await.unwrap_or(0);
                    let req = String::from_utf8_lossy(&buf[..n]);
                    if req.starts_with("POST ") {
                        wc.fetch_add(1, Ordering::SeqCst);
                    } else if req.contains("/settings/public") {
                        pc.fetch_add(1, Ordering::SeqCst);
                    }
                    let body = r#"{"code":0,"message":"ok","data":{"ok":true}}"#;
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        body.len(),
                        body
                    );
                    let _ = stream.write_all(resp.as_bytes()).await;
                });
            }
        });

        let client = GatewayClient::new_with_fallback(
            &format!("http://127.0.0.1:{primary_port}"),
            &format!("http://127.0.0.1:{fb_port}"),
        )
        .unwrap();

        let mk = || {
            ApiRequest::post("/auth/refresh", json!({})).with_timeout(Duration::from_millis(120))
        };
        let w1 = mk();
        let w2 = mk();
        let w3 = mk();
        let (e1, e2, e3) = tokio::join!(
            client.send::<serde_json::Value>(&w1, None),
            client.send::<serde_json::Value>(&w2, None),
            client.send::<serde_json::Value>(&w3, None),
        );
        assert!(e1.is_err() && e2.is_err() && e3.is_err());
        assert_eq!(
            post_cnt.load(Ordering::SeqCst),
            0,
            "non-idempotent POST must never replay"
        );
        assert_eq!(
            probe_cnt.load(Ordering::SeqCst),
            1,
            "expected single readonly probe"
        );
        assert_eq!(
            client.effective_origin(),
            format!("http://127.0.0.1:{fb_port}")
        );

        primary_srv.abort();
        fb_srv.abort();
    }

    #[tokio::test]
    async fn concurrent_fallback_reads_run_in_parallel_without_probe_lock_serialization() {
        use std::sync::atomic::AtomicUsize;
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        // 不可达主域（立即断开避免 Windows localhost SYN 重传 2s 干扰并发耗时断言）
        let dead_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let dead_port = dead_listener.local_addr().unwrap().port();
        let dead_srv = tokio::spawn(async move {
            while let Ok((stream, _)) = dead_listener.accept().await {
                drop(stream);
            }
        });

        // 慢备用域：每个请求耗时 350ms，记录峰值并发度
        let fb_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let fb_port = fb_listener.local_addr().unwrap().port();
        let inflight = Arc::new(AtomicUsize::new(0));
        let max_inflight = Arc::new(AtomicUsize::new(0));
        let inflight_srv = Arc::clone(&inflight);
        let max_srv = Arc::clone(&max_inflight);
        let fb_srv = tokio::spawn(async move {
            loop {
                let Ok((mut stream, _)) = fb_listener.accept().await else {
                    break;
                };
                let cur = Arc::clone(&inflight_srv);
                let peak = Arc::clone(&max_srv);
                tokio::spawn(async move {
                    let active = cur.fetch_add(1, Ordering::SeqCst) + 1;
                    peak.fetch_max(active, Ordering::SeqCst);
                    let mut buf = [0u8; 1024];
                    let _ = stream.read(&mut buf).await;
                    tokio::time::sleep(Duration::from_millis(350)).await;
                    let body = r#"{"code":0,"message":"ok","data":{"ok":true}}"#;
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        body.len(),
                        body
                    );
                    let _ = stream.write_all(resp.as_bytes()).await;
                    cur.fetch_sub(1, Ordering::SeqCst);
                });
            }
        });

        let client = GatewayClient::new_with_fallback(
            &format!("http://127.0.0.1:{dead_port}"),
            &format!("http://127.0.0.1:{fb_port}"),
        )
        .unwrap();

        let mk = |path: &str| ApiRequest::get(path).with_timeout(Duration::from_secs(3));
        let req_a = mk("/a");
        let req_b = mk("/b");
        let req_c = mk("/c");
        let started = Instant::now();
        let (r1, r2, r3) = tokio::join!(
            client.send::<serde_json::Value>(&req_a, None),
            client.send::<serde_json::Value>(&req_b, None),
            client.send::<serde_json::Value>(&req_c, None),
        );
        let elapsed = started.elapsed();
        assert!(r1.is_ok() && r2.is_ok() && r3.is_ok());
        assert!(
            max_inflight.load(Ordering::SeqCst) >= 2,
            "fallback reads must execute concurrently, observed max_inflight={}",
            max_inflight.load(Ordering::SeqCst)
        );
        assert!(
            elapsed < Duration::from_millis(950),
            "3 parallel 350ms fallback reads should not serialize (elapsed={elapsed:?})"
        );
        assert_eq!(
            client.effective_origin(),
            format!("http://127.0.0.1:{fb_port}")
        );

        dead_srv.abort();
        fb_srv.abort();
    }

    #[tokio::test]
    async fn ensure_preferred_origin_races_concurrently_past_blackholed_primary() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let bh1 = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let bh1_port = bh1.local_addr().unwrap().port();
        let bh1_task = tokio::spawn(async move {
            let mut held = Vec::new();
            while let Ok((stream, _)) = bh1.accept().await {
                held.push(stream);
            }
        });

        let bh2 = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let bh2_port = bh2.local_addr().unwrap().port();
        let bh2_task = tokio::spawn(async move {
            let mut held = Vec::new();
            while let Ok((stream, _)) = bh2.accept().await {
                held.push(stream);
            }
        });

        let healthy = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let healthy_port = healthy.local_addr().unwrap().port();
        let healthy_task = tokio::spawn(async move {
            if let Ok((mut stream, _)) = healthy.accept().await {
                let mut buf = [0u8; 1024];
                let _ = stream.read(&mut buf).await;
                let body = r#"{"code":0,"message":"ok","data":{}}"#;
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                let _ = stream.write_all(resp.as_bytes()).await;
            }
        });

        let client = GatewayClient::new_with_origins(&[
            &format!("http://127.0.0.1:{bh1_port}"),
            &format!("http://127.0.0.1:{bh2_port}"),
            &format!("http://127.0.0.1:{healthy_port}"),
        ])
        .unwrap();

        let started = Instant::now();
        client.ensure_preferred_origin().await;
        let elapsed = started.elapsed();

        assert_eq!(
            client.effective_origin(),
            format!("http://127.0.0.1:{healthy_port}")
        );
        assert!(
            elapsed < Duration::from_millis(1200),
            "concurrent origin race must not wait for serial 2.5s blackhole timeouts (elapsed={elapsed:?})"
        );

        // Cross-platform reset_fallback restores primary origin
        client.reset_fallback();
        assert_eq!(
            client.effective_origin(),
            format!("http://127.0.0.1:{bh1_port}")
        );

        bh1_task.abort();
        bh2_task.abort();
        healthy_task.abort();
    }

    #[tokio::test]
    async fn hedged_get_recovers_from_blackhole_and_commits_sticky() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let bh = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let bh_port = bh.local_addr().unwrap().port();
        let bh_task = tokio::spawn(async move {
            let mut held = Vec::new();
            while let Ok((stream, _)) = bh.accept().await {
                held.push(stream);
            }
        });

        let fb = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let fb_port = fb.local_addr().unwrap().port();
        let fb_task = tokio::spawn(async move {
            if let Ok((mut stream, _)) = fb.accept().await {
                let mut buf = [0u8; 1024];
                let _ = stream.read(&mut buf).await;
                let body = r#"{"code":0,"message":"ok","data":{"hedged":true}}"#;
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                let _ = stream.write_all(resp.as_bytes()).await;
            }
        });

        let client = GatewayClient::new_with_fallback(
            &format!("http://127.0.0.1:{bh_port}"),
            &format!("http://127.0.0.1:{fb_port}"),
        )
        .unwrap()
        .with_hedge_delay_for_test(Duration::from_millis(120));

        let started = Instant::now();
        let res: serde_json::Value = client
            .send(
                &ApiRequest::get("/ping").with_timeout(Duration::from_secs(5)),
                None,
            )
            .await
            .unwrap();
        let elapsed = started.elapsed();

        assert_eq!(res["hedged"], true);
        assert_eq!(
            client.effective_origin(),
            format!("http://127.0.0.1:{fb_port}")
        );
        assert!(
            elapsed < Duration::from_millis(1500),
            "staggered hedged GET should finish well before primary 5s timeout (elapsed={elapsed:?})"
        );

        bh_task.abort();
        fb_task.abort();
    }

    #[tokio::test]
    async fn set_preferred_origin_pins_and_resets_route_and_rejects_unknown() {
        let client = GatewayClient::new_with_origins(&[
            "https://sub2api.luchi.cc",
            "https://luchikeyai.com",
            "https://app.luchikey.org",
        ])
        .unwrap();

        assert_eq!(client.preferred_origin(), None);
        assert_eq!(client.effective_origin(), "https://sub2api.luchi.cc");

        let pinned = client
            .set_preferred_origin(Some("https://app.luchikey.org/"))
            .unwrap();
        assert_eq!(pinned, "https://app.luchikey.org");
        assert_eq!(client.preferred_origin(), Some("https://app.luchikey.org"));
        assert_eq!(client.effective_origin(), "https://app.luchikey.org");

        // ensure_preferred_origin must not overwrite a user-pinned origin
        client.ensure_preferred_origin().await;
        assert_eq!(client.effective_origin(), "https://app.luchikey.org");

        let err = client
            .set_preferred_origin(Some("https://evil.example"))
            .unwrap_err();
        assert_eq!(err.reason.as_deref(), Some("INVALID_RELAY_ORIGIN"));

        let reset = client.set_preferred_origin(None).unwrap();
        assert_eq!(reset, "https://sub2api.luchi.cc");
        assert_eq!(client.preferred_origin(), None);
        assert_eq!(client.effective_origin(), "https://sub2api.luchi.cc");
    }

    #[test]
    fn decodes_gateway_error_metadata_with_bounds() {
        let err = decode_value(
            400,
            r#"{"code":400,"message":"amount out of range","reason":"INVALID_AMOUNT","metadata":{"min":"10","max":"5000","currency":"CNY","extra_num":42}}"#,
        )
        .unwrap_err();
        assert_eq!(err.kind, RelayErrorKind::InvalidRequest);
        assert_eq!(err.reason.as_deref(), Some("INVALID_AMOUNT"));
        let meta = err.metadata.as_ref().expect("metadata decoded");
        assert_eq!(meta.get("min").map(String::as_str), Some("10"));
        assert_eq!(meta.get("max").map(String::as_str), Some("5000"));
        assert_eq!(meta.get("currency").map(String::as_str), Some("CNY"));
        assert_eq!(meta.get("extra_num").map(String::as_str), Some("42"));

        // 超出上限的键数和值长都会安全截断
        let mut huge = serde_json::Map::new();
        for i in 0..30 {
            huge.insert(format!("k{i:02}"), Value::String("x".repeat(400)));
        }
        let body = json!({
            "code": 409,
            "message": "quote changed",
            "reason": "INVOICE_QUOTE_CHANGED",
            "metadata": huge,
        })
        .to_string();
        let bounded = decode_value(409, &body).unwrap_err();
        let bounded_meta = bounded.metadata.expect("bounded metadata");
        assert_eq!(bounded_meta.len(), super::super::error::MAX_METADATA_KEYS);
        assert!(bounded_meta
            .values()
            .all(|v| v.chars().count() == super::super::error::MAX_METADATA_VALUE_CHARS));
    }

    #[test]
    fn parses_content_disposition_rfc5987_and_plain_filenames() {
        assert_eq!(
            parse_content_disposition_header_value(r#"attachment; filename="invoice_123.pdf""#)
                .as_deref(),
            Some("invoice_123.pdf")
        );
        assert_eq!(
            parse_content_disposition_header_value("attachment; filename=usage_2026-12-20.csv")
                .as_deref(),
            Some("usage_2026-12-20.csv")
        );
        assert_eq!(
            parse_content_disposition_header_value(
                r#"attachment; filename="fallback.pdf"; filename*=UTF-8''%E5%8F%91%E7%A5%A8_2026.pdf"#
            )
            .as_deref(),
            Some("发票_2026.pdf")
        );
        assert_eq!(
            parse_content_disposition_header_value(
                "attachment; filename*=utf-8'zh-CN'%E7%94%B5%E5%AD%90%E5%8F%91%E7%A5%A8.ofd"
            )
            .as_deref(),
            Some("电子发票.ofd")
        );
        // 引号内分号与转义字符不得截断参数
        assert_eq!(
            parse_content_disposition_header_value(r#"attachment; filename="a;b\"c.pdf""#)
                .as_deref(),
            Some(r#"a;b"c.pdf"#)
        );
        // 非法 percent 编码时优雅回退到普通 filename
        assert_eq!(
            parse_content_disposition_header_value(
                r#"attachment; filename="safe.pdf"; filename*=UTF-8''%ZZbad.pdf"#
            )
            .as_deref(),
            Some("safe.pdf")
        );
        assert_eq!(parse_content_disposition_header_value("attachment"), None);
    }

    #[tokio::test]
    async fn ttl_probe_restores_pinned_mirror_never_index_zero() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        // origin[0]: 默认主域（不该被 TTL 回探选中或写入）
        let srv0 = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port0 = srv0.local_addr().unwrap().port();
        let hit0 = Arc::new(AtomicUsize::new(0));
        let hit0_c = Arc::clone(&hit0);
        let t0 = tokio::spawn(async move {
            while let Ok((mut stream, _)) = srv0.accept().await {
                hit0_c.fetch_add(1, Ordering::SeqCst);
                let mut buf = [0u8; 512];
                let _ = stream.read(&mut buf).await;
                let body = r#"{"code":0,"message":"ok","data":{"origin":0}}"#;
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                let _ = stream.write_all(resp.as_bytes()).await;
            }
        });

        // origin[1]: 用户手动 Pin 的镜像域
        let srv1 = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port1 = srv1.local_addr().unwrap().port();
        let t1 = tokio::spawn(async move {
            while let Ok((mut stream, _)) = srv1.accept().await {
                let mut buf = [0u8; 512];
                let _ = stream.read(&mut buf).await;
                let body = r#"{"code":0,"message":"ok","data":{"origin":1}}"#;
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                let _ = stream.write_all(resp.as_bytes()).await;
            }
        });

        // origin[2]: 偶发降级后落脚的备用域
        let srv2 = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port2 = srv2.local_addr().unwrap().port();
        let t2 = tokio::spawn(async move {
            while let Ok((mut stream, _)) = srv2.accept().await {
                let mut buf = [0u8; 512];
                let _ = stream.read(&mut buf).await;
                let body = r#"{"code":0,"message":"ok","data":{"origin":2}}"#;
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                let _ = stream.write_all(resp.as_bytes()).await;
            }
        });

        let origin0 = format!("http://127.0.0.1:{port0}");
        let origin1 = format!("http://127.0.0.1:{port1}");
        let origin2 = format!("http://127.0.0.1:{port2}");
        let client = GatewayClient::new_with_origins(&[&origin0, &origin1, &origin2]).unwrap();

        // 1) Pin 到索引 1，再模拟降级到索引 2 且超过 FALLBACK_TTL
        client.set_preferred_origin(Some(&origin1)).unwrap();
        client.force_fallback_to_for_test(2, FALLBACK_TTL + Duration::from_secs(10));
        assert_eq!(client.effective_origin(), origin2);

        // 2) TTL 到期后 hedged GET 应探回用户 Pin 的 origin1，并固化到 origin1（绝不能回落到 origin0）
        let res: Value = client.send(&ApiRequest::get("/ping"), None).await.unwrap();
        assert_eq!(res["origin"], 1);
        assert_eq!(client.effective_origin(), origin1);
        assert_eq!(client.preferred_origin(), Some(origin1.as_str()));
        assert_eq!(hit0.load(Ordering::SeqCst), 0);
        assert!(client.routing.lock().unwrap().switched_at.is_none());

        t0.abort();
        t1.abort();
        t2.abort();
    }

    #[tokio::test]
    async fn send_binary_supports_failover_rfc5987_cap_and_json_errors() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        // 1) 主域断开 + 备域返回 PDF（带 RFC 5987 文件名）
        let dead = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let dead_port = dead.local_addr().unwrap().port();
        let dead_srv = tokio::spawn(async move {
            while let Ok((stream, _)) = dead.accept().await {
                drop(stream);
            }
        });

        let ok_srv = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let ok_port = ok_srv.local_addr().unwrap().port();
        let ok_task = tokio::spawn(async move {
            while let Ok((mut stream, _)) = ok_srv.accept().await {
                let mut buf = [0u8; 2048];
                let n = stream.read(&mut buf).await.unwrap_or(0);
                let req = String::from_utf8_lossy(&buf[..n]);
                if req.contains("/invoices/9/files/pdf") {
                    assert!(req.contains("accept: */*") || req.contains("Accept: */*"));
                    let payload = b"%PDF-1.7\nhello";
                    let header = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/pdf\r\nContent-Disposition: attachment; filename=\"inv.pdf\"; filename*=UTF-8''%E5%8F%91%E7%A5%A8_9.pdf\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        payload.len()
                    );
                    let _ = stream.write_all(header.as_bytes()).await;
                    let _ = stream.write_all(payload).await;
                } else if req.contains("/invoices/9/files/too-big") {
                    // 无 Content-Length 的流式大响应：验证 chunk 级字节上限拒绝
                    let header = "HTTP/1.1 200 OK\r\nContent-Type: application/pdf\r\nConnection: close\r\n\r\n";
                    let _ = stream.write_all(header.as_bytes()).await;
                    let _ = stream.write_all(b"%PDF-1.7-01234567890123456789").await;
                } else if req.contains("/invoices/9/files/missing") {
                    let body = r#"{"code":404,"message":"invoice file missing","reason":"INVOICE_FILE_NOT_FOUND","metadata":{"invoice_id":"9"}}"#;
                    let resp = format!(
                        "HTTP/1.1 404 Not Found\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        body.len(),
                        body
                    );
                    let _ = stream.write_all(resp.as_bytes()).await;
                }
            }
        });

        let client = GatewayClient::new_with_fallback(
            &format!("http://127.0.0.1:{dead_port}"),
            &format!("http://127.0.0.1:{ok_port}"),
        )
        .unwrap();

        // 故障转移 + RFC 5987 文件名 + 二进制正文
        let pdf = client
            .send_binary(
                Method::GET,
                "/invoices/9/files/pdf",
                Some("tok"),
                1024,
                Duration::from_secs(5),
            )
            .await
            .unwrap();
        assert_eq!(pdf.bytes, b"%PDF-1.7\nhello");
        assert_eq!(pdf.content_type.as_deref(), Some("application/pdf"));
        assert_eq!(pdf.filename.as_deref(), Some("发票_9.pdf"));
        assert_eq!(
            client.effective_origin(),
            format!("http://127.0.0.1:{ok_port}")
        );

        // 流式字节上限拒绝
        let cap_err = client
            .send_binary(
                Method::GET,
                "/invoices/9/files/too-big",
                Some("tok"),
                16,
                Duration::from_secs(5),
            )
            .await
            .unwrap_err();
        assert_eq!(cap_err.kind, RelayErrorKind::UnexpectedResponse);

        // 非 2xx JSON 错误信封 + metadata 解包
        let not_found = client
            .send_binary(
                Method::GET,
                "/invoices/9/files/missing",
                Some("tok"),
                16,
                Duration::from_secs(5),
            )
            .await
            .unwrap_err();
        assert_eq!(not_found.kind, RelayErrorKind::NotFound);
        assert_eq!(not_found.status, Some(404));
        assert_eq!(not_found.reason.as_deref(), Some("INVOICE_FILE_NOT_FOUND"));
        assert_eq!(
            not_found
                .metadata
                .as_ref()
                .and_then(|m| m.get("invoice_id"))
                .map(String::as_str),
            Some("9")
        );

        dead_srv.abort();
        ok_task.abort();
    }

    #[tokio::test]
    async fn edge_5xx_and_web_page_rotate_while_gateway_5xx_stops() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        // Primary returns edge 502 (no x-client-request-id) for /edge-502,
        // HTML captive portal for /portal, and gateway 503 (WITH x-client-request-id) for /gw-503.
        let primary = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let primary_port = primary.local_addr().unwrap().port();
        let primary_task = tokio::spawn(async move {
            while let Ok((mut stream, _)) = primary.accept().await {
                tokio::spawn(async move {
                    let mut buf = [0u8; 2048];
                    let n = stream.read(&mut buf).await.unwrap_or(0);
                    let req = String::from_utf8_lossy(&buf[..n]);
                    let resp = if req.contains("/api/v1/edge-502") {
                        "HTTP/1.1 502 Bad Gateway\r\nContent-Type: text/html\r\nContent-Length: 11\r\nConnection: close\r\n\r\nBad Gateway"
                    } else if req.contains("/api/v1/portal") {
                        "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: 18\r\nConnection: close\r\n\r\n<html>login</html>"
                    } else {
                        "HTTP/1.1 503 Service Unavailable\r\nX-Client-Request-Id: req-123\r\nContent-Type: application/json\r\nContent-Length: 45\r\nConnection: close\r\n\r\n{\"code\":503,\"message\":\"overloaded\",\"reason\":\"O\"}"
                    };
                    let _ = stream.write_all(resp.as_bytes()).await;
                });
            }
        });

        let backup = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let backup_port = backup.local_addr().unwrap().port();
        let backup_hits = Arc::new(AtomicUsize::new(0));
        let backup_hits_c = Arc::clone(&backup_hits);
        let backup_task = tokio::spawn(async move {
            while let Ok((mut stream, _)) = backup.accept().await {
                let hits = Arc::clone(&backup_hits_c);
                tokio::spawn(async move {
                    let mut buf = [0u8; 2048];
                    let _ = stream.read(&mut buf).await;
                    hits.fetch_add(1, Ordering::SeqCst);
                    let body = r#"{"code":0,"message":"ok","data":{"from":"backup"}}"#;
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        body.len(),
                        body
                    );
                    let _ = stream.write_all(resp.as_bytes()).await;
                });
            }
        });

        // 1. Gateway 503 with X-Client-Request-Id MUST NOT rotate to backup
        let client_gw = GatewayClient::new_with_fallback(
            &format!("http://127.0.0.1:{primary_port}"),
            &format!("http://127.0.0.1:{backup_port}"),
        )
        .unwrap()
        .with_hedge_delay_for_test(Duration::from_secs(5));
        let err = client_gw
            .send::<Value>(&ApiRequest::get("/gw-503"), None)
            .await
            .unwrap_err();
        assert_eq!(err.kind, RelayErrorKind::Server);
        assert_eq!(backup_hits.load(Ordering::SeqCst), 0);

        // 2. Edge 502 without X-Client-Request-Id rotates to backup immediately
        let client_edge = GatewayClient::new_with_fallback(
            &format!("http://127.0.0.1:{primary_port}"),
            &format!("http://127.0.0.1:{backup_port}"),
        )
        .unwrap()
        .with_hedge_delay_for_test(Duration::from_secs(5));
        let ok_edge: Value = client_edge
            .send(&ApiRequest::get("/edge-502"), None)
            .await
            .unwrap();
        assert_eq!(ok_edge["from"], "backup");

        // 3. Captive portal 200 HTML rotates to backup immediately
        let client_portal = GatewayClient::new_with_fallback(
            &format!("http://127.0.0.1:{primary_port}"),
            &format!("http://127.0.0.1:{backup_port}"),
        )
        .unwrap()
        .with_hedge_delay_for_test(Duration::from_secs(5));
        let ok_portal: Value = client_portal
            .send(&ApiRequest::get("/portal"), None)
            .await
            .unwrap();
        assert_eq!(ok_portal["from"], "backup");

        primary_task.abort();
        backup_task.abort();
    }

    #[tokio::test]
    async fn send_binary_staggered_hedging_rescues_blackholed_primary() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        // Blackholed primary accepts TCP and stalls forever
        let blackhole = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let blackhole_port = blackhole.local_addr().unwrap().port();
        let blackhole_task = tokio::spawn(async move {
            while let Ok((stream, _)) = blackhole.accept().await {
                tokio::spawn(async move {
                    let _keep = stream;
                    tokio::time::sleep(Duration::from_secs(30)).await;
                });
            }
        });

        // Fast backup mirror returns PDF immediately
        let backup = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let backup_port = backup.local_addr().unwrap().port();
        let backup_task = tokio::spawn(async move {
            while let Ok((mut stream, _)) = backup.accept().await {
                tokio::spawn(async move {
                    let mut buf = [0u8; 2048];
                    let _ = stream.read(&mut buf).await;
                    let pdf = b"%PDF-1.7\nhedged";
                    let hdr = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/pdf\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        pdf.len()
                    );
                    let _ = stream.write_all(hdr.as_bytes()).await;
                    let _ = stream.write_all(pdf).await;
                });
            }
        });

        let client = GatewayClient::new_with_fallback(
            &format!("http://127.0.0.1:{blackhole_port}"),
            &format!("http://127.0.0.1:{backup_port}"),
        )
        .unwrap()
        .with_hedge_delay_for_test(Duration::from_millis(80));

        let started = Instant::now();
        let resp = client
            .send_binary(
                Method::GET,
                "/invoices/1/files/pdf",
                Some("tok"),
                1024,
                Duration::from_secs(10),
            )
            .await
            .unwrap();
        assert_eq!(resp.bytes, b"%PDF-1.7\nhedged");
        assert!(
            started.elapsed() < Duration::from_secs(2),
            "hedged binary download should rescue stalled primary well before header timeout"
        );
        assert_eq!(
            client.effective_origin(),
            format!("http://127.0.0.1:{backup_port}")
        );

        blackhole_task.abort();
        backup_task.abort();
    }

    #[tokio::test]
    async fn resolve_no_redirect_client_async_offloads_off_worker_and_returns_client() {
        let client = resolve_no_redirect_client_async("http://127.0.0.1:18080")
            .await
            .expect("loopback no_redirect client");
        let direct = resolve_direct_no_redirect_client_async()
            .await
            .expect("direct fallback client");
        // Verify both resolve cleanly without blocking or failing.
        let _ = (client, direct);
    }

    #[tokio::test]
    async fn startup_guard_releases_waiters_on_drop() {
        let (tx, rx) = tokio::sync::watch::channel(false);
        let guard = HttpClientStartupGuard { tx: Some(tx) };
        let mut waiter_rx = rx.clone();
        let waiter = tokio::spawn(async move {
            waiter_rx
                .wait_for(|ready| *ready)
                .await
                .expect("startup barrier must become ready");
        });
        tokio::task::yield_now().await;
        assert!(!*rx.borrow());
        drop(guard);
        tokio::time::timeout(Duration::from_secs(2), waiter)
            .await
            .expect("waiter must wake promptly on guard drop")
            .expect("waiter task succeeded");
        assert!(*rx.borrow());
    }

    #[tokio::test]
    async fn http_499_client_closed_request_is_not_retried_and_not_sticky() {
        use std::sync::atomic::{AtomicUsize, Ordering as AtomicOrdering};
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let primary_hits = Arc::new(AtomicUsize::new(0));
        let backup_hits = Arc::new(AtomicUsize::new(0));

        let primary = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let primary_port = primary.local_addr().unwrap().port();
        let p_hits = primary_hits.clone();
        let primary_task = tokio::spawn(async move {
            while let Ok((mut stream, _)) = primary.accept().await {
                let p_hits = p_hits.clone();
                tokio::spawn(async move {
                    p_hits.fetch_add(1, AtomicOrdering::SeqCst);
                    let mut buf = [0u8; 2048];
                    let _ = stream.read(&mut buf).await;
                    let body = r#"{"code":499,"message":"client closed request","reason":"CLIENT_CLOSED_REQUEST"}"#;
                    let resp = format!(
                        "HTTP/1.1 499 Client Closed Request\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        body.len(),
                        body
                    );
                    let _ = stream.write_all(resp.as_bytes()).await;
                });
            }
        });

        let backup = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let backup_port = backup.local_addr().unwrap().port();
        let b_hits = backup_hits.clone();
        let backup_task = tokio::spawn(async move {
            while let Ok((mut stream, _)) = backup.accept().await {
                let b_hits = b_hits.clone();
                tokio::spawn(async move {
                    b_hits.fetch_add(1, AtomicOrdering::SeqCst);
                    let mut buf = [0u8; 2048];
                    let _ = stream.read(&mut buf).await;
                    let body = r#"{"code":0,"message":"ok","data":{"ok":true}}"#;
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        body.len(),
                        body
                    );
                    let _ = stream.write_all(resp.as_bytes()).await;
                });
            }
        });

        let client = GatewayClient::new_with_fallback(
            &format!("http://127.0.0.1:{primary_port}"),
            &format!("http://127.0.0.1:{backup_port}"),
        )
        .unwrap()
        .with_hedge_delay_for_test(Duration::from_secs(5));

        let err = client
            .send::<Value>(&ApiRequest::get("/usage/stats"), Some("tok"))
            .await
            .unwrap_err();
        assert_eq!(err.kind, RelayErrorKind::ClientCancelled);
        assert_eq!(err.status, Some(499));
        assert_eq!(err.reason.as_deref(), Some("CLIENT_CLOSED_REQUEST"));
        assert_eq!(primary_hits.load(AtomicOrdering::SeqCst), 1);
        assert_eq!(
            backup_hits.load(AtomicOrdering::SeqCst),
            0,
            "499 must never fail over or retry on backup mirrors"
        );

        // Secondary returning 499 after dead primary must NOT commit secondary as sticky healthy
        let dead = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let dead_port = dead.local_addr().unwrap().port();
        drop(dead);
        let client2 = GatewayClient::new_with_fallback(
            &format!("http://127.0.0.1:{dead_port}"),
            &format!("http://127.0.0.1:{primary_port}"),
        )
        .unwrap()
        .with_hedge_delay_for_test(Duration::from_secs(5));
        let err2 = client2
            .send::<Value>(&ApiRequest::get("/usage/stats"), Some("tok"))
            .await
            .unwrap_err();
        assert_eq!(err2.kind, RelayErrorKind::ClientCancelled);
        assert_eq!(
            client2.effective_origin(),
            format!("http://127.0.0.1:{dead_port}"),
            "499 from fallback origin must not commit sticky route"
        );

        primary_task.abort();
        backup_task.abort();
    }

    #[test]
    fn domain_health_bidirectional_sync_avoids_split_brain_and_feedback_loops() {
        let health = Arc::new(crate::proxy::forwarder::LuchiKeyDomainHealth::new());
        let mut client = GatewayClient::new(crate::edition::HOME_URL).unwrap();
        client.attach_domain_health_for_test(Arc::clone(&health));

        assert_eq!(client.effective_origin(), crate::edition::HOME_URL);
        assert_eq!(health.active_origin_for_sub2api(), None);

        // 1. Account API commits a sticky mirror winner (e.g. cold-start probe chose .org, idx 2)
        //    -> Proxy health immediately routes to .org without pinning.
        let (epoch, _, _) = client.candidate_origin_indices_and_epoch();
        client.commit_sticky_route(epoch, 2);
        assert_eq!(client.effective_origin(), crate::edition::HOME_ORG_URL);
        assert_eq!(
            health.active_origin_for_sub2api().as_deref(),
            Some(crate::edition::HOME_ORG_URL)
        );
        assert!(!health.is_pinned_for_family("sub2api"));

        // 2. Account API reports a failure on .org -> Proxy advances past .org to .cn (idx 3).
        client.sync_failed_origin_to_health(2);
        assert_eq!(
            health.active_origin_for_sub2api().as_deref(),
            Some(crate::edition::HOME_CN_URL)
        );

        // 3. Proxy HTTP/WS failover commits sub2api.luchi.cc (idx 1)
        //    -> Registered switch listener updates GatewayClient::effective_origin() immediately.
        let t0 = Instant::now();
        let plan = health.plan_order_at("sub2api", 0, t0);
        health.commit_healthy_at("sub2api", 0, plan.start_epoch, 1, t0);
        drop(plan);
        assert_eq!(client.effective_origin(), crate::edition::HOME_CC_URL);
        assert_eq!(client.preferred_origin(), None);

        // 4. Manual pin via GatewayClient::set_preferred_origin(Some(.com)) pins BOTH sides
        //    and blocks external auto-probe overrides.
        let pinned = client
            .set_preferred_origin(Some(crate::edition::HOME_FALLBACK_URL))
            .unwrap();
        assert_eq!(pinned, crate::edition::HOME_FALLBACK_URL);
        assert_eq!(
            client.preferred_origin(),
            Some(crate::edition::HOME_FALLBACK_URL)
        );
        assert_eq!(
            health.active_origin_for_sub2api().as_deref(),
            Some(crate::edition::HOME_FALLBACK_URL)
        );
        assert!(health.is_pinned_for_family("sub2api"));

        // External auto-probe sync cannot override the user's manual pin.
        assert!(!health.sync_external_healthy_origin(
            Some(crate::edition::HOME_URL),
            crate::edition::HOME_ORG_URL,
            t0,
        ));
        assert_eq!(
            health.active_origin_for_sub2api().as_deref(),
            Some(crate::edition::HOME_FALLBACK_URL)
        );

        // Temporary proxy failover while pinned updates active origin without dropping manual pin.
        let pinned_plan = health.plan_order_at("sub2api", 0, t0);
        health.commit_healthy_at("sub2api", 0, pinned_plan.start_epoch, 3, t0);
        drop(pinned_plan);
        assert_eq!(client.effective_origin(), crate::edition::HOME_CN_URL);
        assert_eq!(
            client.preferred_origin(),
            Some(crate::edition::HOME_FALLBACK_URL)
        );

        // OS resume reset_fallback restores both sides to the user-pinned mirror.
        client.reset_fallback();
        assert_eq!(client.effective_origin(), crate::edition::HOME_FALLBACK_URL);
        assert_eq!(
            health.active_origin_for_sub2api().as_deref(),
            Some(crate::edition::HOME_FALLBACK_URL)
        );
        assert!(health.is_pinned_for_family("sub2api"));

        // 5. Clearing pin (Auto mode) unpins BOTH GatewayClient and LuchiKeyDomainHealth.
        let reset = client.set_preferred_origin(None).unwrap();
        assert_eq!(reset, crate::edition::HOME_URL);
        assert_eq!(client.preferred_origin(), None);
        assert!(!health.is_pinned_for_family("sub2api"));
        assert_eq!(health.active_origin_for_sub2api(), None);

        // 6. Late-attaching GatewayClient pulls pre-existing proxy active mirror on attach,
        //    and dropping a client safely retires its Weak listener without panicking.
        let plan2 = health.plan_order_at("sub2api", 0, t0);
        health.commit_healthy_at("sub2api", 0, plan2.start_epoch, 2, t0);
        drop(plan2);
        let mut late_client = GatewayClient::new(crate::edition::HOME_URL).unwrap();
        late_client.attach_domain_health_for_test(Arc::clone(&health));
        assert_eq!(late_client.effective_origin(), crate::edition::HOME_ORG_URL);

        drop(client);
        drop(late_client);
        let plan3 = health.plan_order_at("sub2api", 0, t0);
        health.commit_healthy_at("sub2api", 0, plan3.start_epoch, 4, t0);
        drop(plan3);
        assert_eq!(
            health.active_origin_for_sub2api().as_deref(),
            Some(crate::edition::HOME_FALLBACK_URL)
        );
    }
}
