//! 通用浏览器回调登录（OAuth / Passkey / 人机验证）。
//!
//! 在 `127.0.0.1:0` 启动一次性本地回环回调监听，同时支持 `luchikey://auth/callback?code=...&state=...`
//! 深链接回调；校验随机 `state` 防 CSRF，设 5 分钟超时与取消能力，拿到一次性 `code` 后调用
//! `POST /auth/studio-handoff/exchange { code, target: "desktop" }` 换取令牌对并写入系统凭据库。

use std::sync::{LazyLock, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::json;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::sync::{oneshot, watch};
use url::Url;

use super::client::ApiRequest;
use super::error::{RelayError, RelayErrorKind};
use super::session::{check_tokens, AccountStatus};
use super::types::AuthTokens;
use super::RelayAccount;

const BROWSER_AUTH_TIMEOUT: Duration = Duration::from_secs(300);
const MAX_HTTP_CALLBACK_BYTES: usize = 16 * 1024;
const CALLBACK_PATH: &str = "/auth/callback";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum BrowserAuthMode {
    #[serde(rename = "oauth")]
    OAuth,
    Passkey,
    Captcha,
}

impl BrowserAuthMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::OAuth => "oauth",
            Self::Passkey => "passkey",
            Self::Captcha => "captcha",
        }
    }
}

#[derive(Debug, Clone)]
struct ActiveBrowserAuth {
    flow_id: u64,
    expected_state: String,
    cancel_tx: watch::Sender<bool>,
    deeplink_tx: std::sync::Arc<Mutex<Option<oneshot::Sender<BrowserAuthCallback>>>>,
}

#[derive(Debug, Clone)]
struct BrowserAuthCallback {
    code: String,
    state: String,
}

static ACTIVE_AUTH: LazyLock<Mutex<Option<ActiveBrowserAuth>>> = LazyLock::new(|| Mutex::new(None));
static NEXT_FLOW_ID: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);

fn new_csrf_state() -> String {
    format!(
        "{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    )
}

fn is_valid_auth_code(code: &str) -> bool {
    (16..=256).contains(&code.len())
        && code
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn ct_eq_str(a: &str, b: &str) -> bool {
    !a.is_empty() && bool::from(subtle::ConstantTimeEq::ct_eq(a.as_bytes(), b.as_bytes()))
}

fn parse_callback_query(query: &str) -> Option<BrowserAuthCallback> {
    let mut code = None;
    let mut state = None;
    for (k, v) in url::form_urlencoded::parse(query.as_bytes()) {
        match k.as_ref() {
            "code" if !v.is_empty() => {
                if code.is_some() {
                    return None;
                }
                code = Some(v.into_owned());
            }
            "state" if !v.is_empty() => {
                if state.is_some() {
                    return None;
                }
                state = Some(v.into_owned());
            }
            _ => {}
        }
    }
    Some(BrowserAuthCallback {
        code: code?,
        state: state?,
    })
}

fn parse_http_callback_request(raw: &str) -> Option<BrowserAuthCallback> {
    let request_line = raw.lines().next()?;
    let mut parts = request_line.split_whitespace();
    let method = parts.next()?;
    let target = parts.next()?;
    if !method.eq_ignore_ascii_case("GET") {
        return None;
    }
    let (path, query) = target.split_once('?')?;
    if path.trim_end_matches('/') != CALLBACK_PATH {
        return None;
    }
    parse_callback_query(query)
}

/// 等浏览器回跳用的本机端口开不了（多半被安全软件拦住）。
fn callback_unavailable(step: &str, error: std::io::Error) -> RelayError {
    RelayError::with_reason(
        RelayErrorKind::Local,
        "LOGIN_CALLBACK_UNAVAILABLE",
        format!("{step}: {error}"),
    )
}

fn normalize_provider(provider: Option<&str>) -> Result<Option<String>, RelayError> {
    let Some(raw) = provider.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    let valid = raw.len() <= 32
        && raw
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
    if valid {
        Ok(Some(raw.to_ascii_lowercase()))
    } else {
        Err(RelayError::invalid_input("invalid oauth provider"))
    }
}

fn build_browser_auth_url(
    origin: &str,
    mode: BrowserAuthMode,
    provider: Option<&str>,
    redirect_uri: &str,
    state: &str,
) -> Result<String, RelayError> {
    let base = Url::parse(origin)
        .map_err(|e| RelayError::bad_gateway_address(format!("bad gateway origin: {e}")))?;
    let mut url = base
        .join("/desktop-auth")
        .map_err(|e| RelayError::bad_gateway_address(format!("bad auth path: {e}")))?;
    {
        let mut pairs = url.query_pairs_mut();
        pairs.append_pair("mode", mode.as_str());
        if let Some(provider) = provider {
            pairs.append_pair("provider", provider);
        }
        pairs
            .append_pair("redirect_uri", redirect_uri)
            .append_pair("state", state)
            .append_pair("target", "desktop");
    }
    Ok(url.to_string())
}

fn html_response(status_line: &str, title: &str, body_text: &str) -> Vec<u8> {
    let html = format!(
        "<!doctype html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\"><title>{title}</title></head>\
         <body style=\"font-family:system-ui,-apple-system,sans-serif;max-width:460px;margin:64px auto;padding:0 16px;text-align:center;line-height:1.6\">\
         <h2>{title}</h2><p>{body_text}</p></body></html>"
    );
    format!(
        "HTTP/1.1 {status_line}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{html}",
        html.len()
    )
    .into_bytes()
}

/// 取消当前正在等待的浏览器认证回调（若有）。
pub fn cancel_browser_auth() -> bool {
    let guard = ACTIVE_AUTH
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some(active) = guard.as_ref() {
        let _ = active.cancel_tx.send(true);
        true
    } else {
        false
    }
}

/// 由 `luchikey://auth/callback?code=...&state=...` 深链接入口调用，把回调交给正在等待的登录流。
pub(crate) fn deliver_browser_auth_deeplink(url_str: &str) -> bool {
    let Ok(parsed) = Url::parse(url_str) else {
        return false;
    };
    if parsed.scheme() != crate::edition::DEEPLINK_SCHEME {
        return false;
    }
    let host = parsed.host_str().unwrap_or("");
    let path = parsed.path().trim_end_matches('/');
    let is_auth_callback =
        (host == "auth" && path == "/callback") || (host == "v1" && path == "/auth/callback");
    if !is_auth_callback {
        return false;
    }
    let Some(query) = parsed.query() else {
        return false;
    };
    let Some(cb) = parse_callback_query(query) else {
        log::warn!("browser_auth: ignored deeplink callback missing code or state");
        return true;
    };

    let guard = ACTIVE_AUTH
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let Some(active) = guard.as_ref() else {
        log::warn!("browser_auth: received deeplink callback with no active auth flow");
        return true;
    };
    if !ct_eq_str(&active.expected_state, &cb.state) {
        log::warn!("browser_auth: ignored deeplink callback with mismatched state");
        return true;
    }
    if let Ok(mut tx_guard) = active.deeplink_tx.lock() {
        if let Some(tx) = tx_guard.take() {
            let _ = tx.send(cb);
        }
    }
    true
}

impl RelayAccount {
    /// 启动浏览器认证流程（默认 5 分钟超时），等待回环 HTTP 或 `luchikey://auth/callback` 回调，
    /// 再用 `POST /auth/studio-handoff/exchange { code, target: "desktop" }` 换取令牌并持久化会话。
    pub async fn login_via_browser(
        &self,
        app: &tauri::AppHandle,
        mode: BrowserAuthMode,
        provider: Option<&str>,
    ) -> Result<AccountStatus, RelayError> {
        self.login_via_browser_with(mode, provider, BROWSER_AUTH_TIMEOUT, |url| {
            let app = app.clone();
            let url = url.to_string();
            async move {
                tokio::task::spawn_blocking(move || crate::host_open::open_url(&app, &url))
                    .await
                    .map_err(|e| e.to_string())?
            }
        })
        .await
    }

    pub(crate) async fn login_via_browser_with<F, Fut>(
        &self,
        mode: BrowserAuthMode,
        provider: Option<&str>,
        timeout: Duration,
        open_url: F,
    ) -> Result<AccountStatus, RelayError>
    where
        F: FnOnce(&str) -> Fut,
        Fut: std::future::Future<Output = Result<(), String>>,
    {
        let provider = normalize_provider(provider)?;
        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .map_err(|e| callback_unavailable("failed to bind loopback callback listener", e))?;
        let port = listener
            .local_addr()
            .map_err(|e| callback_unavailable("no local addr", e))?
            .port();
        let redirect_uri = format!("http://127.0.0.1:{port}{CALLBACK_PATH}");
        let state = new_csrf_state();

        let flow_id = NEXT_FLOW_ID.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let (cancel_tx, mut cancel_rx) = watch::channel(false);
        let (deeplink_tx, mut deeplink_rx) = oneshot::channel::<BrowserAuthCallback>();
        let deeplink_slot = std::sync::Arc::new(Mutex::new(Some(deeplink_tx)));

        {
            let mut guard = ACTIVE_AUTH
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if let Some(prev) = guard.take() {
                let _ = prev.cancel_tx.send(true);
            }
            *guard = Some(ActiveBrowserAuth {
                flow_id,
                expected_state: state.clone(),
                cancel_tx,
                deeplink_tx: deeplink_slot,
            });
        }

        struct ClearActiveGuard(u64);
        impl Drop for ClearActiveGuard {
            fn drop(&mut self) {
                let mut guard = ACTIVE_AUTH
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner());
                if guard.as_ref().is_some_and(|a| a.flow_id == self.0) {
                    *guard = None;
                }
            }
        }
        let _clear_guard = ClearActiveGuard(flow_id);

        let cancelled_err = || {
            RelayError::with_reason(
                RelayErrorKind::InvalidRequest,
                "BROWSER_AUTH_CANCELLED",
                "browser authentication cancelled",
            )
        };

        tokio::select! {
            biased;
            changed = cancel_rx.changed() => {
                if changed.is_err() || *cancel_rx.borrow() {
                    return Err(cancelled_err());
                }
            }
            () = self.client.ensure_preferred_origin() => {}
        }
        if *cancel_rx.borrow() {
            return Err(cancelled_err());
        }

        let auth_url = build_browser_auth_url(
            self.client.effective_origin(),
            mode,
            provider.as_deref(),
            &redirect_uri,
            &state,
        )?;

        if *cancel_rx.borrow() {
            return Err(cancelled_err());
        }

        if let Err(err) = open_url(&auth_url).await {
            let safe_err = crate::error_for_log(&err.replace(&state, "<redacted>"));
            return Err(RelayError::with_reason(
                RelayErrorKind::Local,
                "BROWSER_OPEN_FAILED",
                format!("failed to open browser: {safe_err}"),
            ));
        }

        if *cancel_rx.borrow() {
            return Err(cancelled_err());
        }

        let (cb_tx, mut cb_rx) = tokio::sync::mpsc::channel::<BrowserAuthCallback>(4);
        let conn_sem = std::sync::Arc::new(tokio::sync::Semaphore::new(8));

        let callback = tokio::time::timeout(timeout, async {
            loop {
                tokio::select! {
                    biased;
                    Some(cb) = cb_rx.recv() => {
                        return Ok(cb);
                    }
                    changed = cancel_rx.changed() => {
                        if changed.is_err() || *cancel_rx.borrow() {
                            return Err(RelayError::with_reason(
                                RelayErrorKind::InvalidRequest,
                                "BROWSER_AUTH_CANCELLED",
                                "browser authentication cancelled",
                            ));
                        }
                    }
                    dl = &mut deeplink_rx => {
                        match dl {
                            Ok(cb) if ct_eq_str(&cb.state, &state) => return Ok(cb),
                            _ => {
                                if *cancel_rx.borrow() {
                                    return Err(RelayError::with_reason(
                                        RelayErrorKind::InvalidRequest,
                                        "BROWSER_AUTH_CANCELLED",
                                        "browser authentication cancelled",
                                    ));
                                }
                                return Err(RelayError::with_reason(
                                    RelayErrorKind::InvalidRequest,
                                    "BROWSER_AUTH_STATE_MISMATCH",
                                    "invalid callback state",
                                ));
                            }
                        }
                    }
                    accepted = listener.accept() => {
                        let (socket, _) = accepted
                            .map_err(|e| callback_unavailable("callback accept failed", e))?;
                        let Ok(permit) = conn_sem.clone().try_acquire_owned() else {
                            drop(socket);
                            continue;
                        };
                        let expected_state = state.clone();
                        let cb_tx = cb_tx.clone();
                        tokio::spawn(async move {
                            let _permit = permit;
                            let _ = tokio::time::timeout(
                                Duration::from_secs(5),
                                handle_callback_connection(socket, &expected_state, &cb_tx),
                            )
                            .await;
                        });
                    }
                }
            }
        })
        .await
        .map_err(|_| {
            RelayError::with_reason(
                RelayErrorKind::Timeout,
                "BROWSER_AUTH_TIMEOUT",
                "browser authentication timed out",
            )
        })??;

        if !is_valid_auth_code(&callback.code) {
            return Err(RelayError::new(
                RelayErrorKind::UnexpectedResponse,
                "invalid handoff code from browser callback",
            ));
        }

        let exchange_request = ApiRequest::post(
            "/auth/studio-handoff/exchange",
            json!({
                "code": callback.code,
                "target": "desktop",
            }),
        );
        let tokens: AuthTokens = tokio::select! {
            biased;
            changed = cancel_rx.changed() => {
                if changed.is_err() || *cancel_rx.borrow() {
                    return Err(cancelled_err());
                }
                self.client.send(&exchange_request, None).await?
            }
            res = self.client.send(&exchange_request, None) => res?,
        };
        check_tokens(&tokens)?;
        // 在 ACTIVE_AUTH 锁内原子复核取消态并摘除本 flow_id：
        // 一旦决定进入 establish_async 提交阶段，并发的 cancel_browser_auth() 将返回 false，
        // 避免 UI 误报「已取消」而会话仍被落盘的 TOCTOU 竞态。
        {
            let mut guard = ACTIVE_AUTH
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if *cancel_rx.borrow() || guard.as_ref().map(|a| a.flow_id) != Some(flow_id) {
                return Err(cancelled_err());
            }
            *guard = None;
        }
        self.establish_async(tokens, None).await
    }
}

async fn handle_callback_connection(
    mut socket: tokio::net::TcpStream,
    expected_state: &str,
    cb_tx: &tokio::sync::mpsc::Sender<BrowserAuthCallback>,
) {
    let mut buf = vec![0u8; MAX_HTTP_CALLBACK_BYTES];
    let mut total = 0usize;
    while total < buf.len() {
        let Ok(n) = socket.read(&mut buf[total..]).await else {
            break;
        };
        if n == 0 {
            break;
        }
        total += n;
        if buf[..total].windows(4).any(|w| w == b"\r\n\r\n")
            || buf[..total].windows(2).any(|w| w == b"\n\n")
        {
            break;
        }
    }
    let raw = String::from_utf8_lossy(&buf[..total]);
    match parse_http_callback_request(&raw) {
        Some(cb) if ct_eq_str(&cb.state, expected_state) => {
            let resp = html_response(
                "200 OK",
                "LuchiKey 授权完成",
                "授权已完成，您可以关闭此页面并返回 LuchiKey 客户端。",
            );
            let _ = socket.write_all(&resp).await;
            let _ = socket.shutdown().await;
            let _ = cb_tx.send(cb).await;
        }
        _ => {
            let resp = html_response(
                "400 Bad Request",
                "授权回调无效",
                "授权状态无效或已过期，请返回 LuchiKey 客户端重新发起登录。",
            );
            let _ = socket.write_all(&resp).await;
            let _ = socket.shutdown().await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::relay_account::secrets::memory::MemoryStore;
    use crate::relay_account::session::SessionStore;
    use crate::relay_account::GatewayClient;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpStream;

    async fn spawn_mock_exchange_server() -> String {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            while let Ok((mut sock, _)) = listener.accept().await {
                let mut buf = vec![0u8; 4096];
                let n = sock.read(&mut buf).await.unwrap_or(0);
                let req = String::from_utf8_lossy(&buf[..n]);
                let body = if req.contains("/api/v1/auth/studio-handoff/exchange")
                    && req.contains("\"target\":\"desktop\"")
                    && req.contains("\"code\":\"handoff_code_1234567890\"")
                {
                    json!({
                        "code": 0,
                        "message": "ok",
                        "data": {
                            "access_token": "header.payload.sig",
                            "refresh_token": "refresh-token-value",
                            "expires_in": 3600,
                            "user": { "id": 42, "email": "user@luchikey.com", "username": "luchikey" }
                        }
                    })
                    .to_string()
                } else {
                    json!({"code": 400, "message": "bad handoff"}).to_string()
                };
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = sock.write_all(resp.as_bytes()).await;
            }
        });
        format!("http://{addr}")
    }

    fn test_account(origin: &str) -> RelayAccount {
        let client = GatewayClient::new(origin).unwrap();
        let dir = tempfile::tempdir().unwrap();
        let index = dir.path().join("relay-account.json");
        std::mem::forget(dir);
        let secrets =
            Some(Box::new(MemoryStore::default())
                as Box<dyn crate::relay_account::secrets::SecretStore>);
        let store = SessionStore::new(Some(index), secrets, client.host().to_string());
        RelayAccount::new(client, store)
    }

    static TEST_FLOW_LOCK: LazyLock<tokio::sync::Mutex<()>> =
        LazyLock::new(|| tokio::sync::Mutex::new(()));

    #[tokio::test]
    async fn loopback_callback_verifies_state_and_exchanges_tokens() {
        let _guard = TEST_FLOW_LOCK.lock().await;
        let origin = spawn_mock_exchange_server().await;
        let account = test_account(&origin);

        let status = account
            .login_via_browser_with(
                BrowserAuthMode::OAuth,
                Some("github"),
                Duration::from_secs(5),
                |auth_url| {
                    let parsed = Url::parse(auth_url).unwrap();
                    assert_eq!(parsed.path(), "/desktop-auth");
                    let params: std::collections::HashMap<String, String> = parsed
                        .query_pairs()
                        .map(|(k, v)| (k.into_owned(), v.into_owned()))
                        .collect();
                    assert_eq!(params.get("mode").map(String::as_str), Some("oauth"));
                    assert_eq!(params.get("provider").map(String::as_str), Some("github"));
                    let redirect_uri = params.get("redirect_uri").unwrap().clone();
                    let state = params.get("state").unwrap().clone();
                async move {
                    tokio::spawn(async move {
                        let cb_url = Url::parse(&redirect_uri).unwrap();
                        let addr = format!(
                            "{}:{}",
                            cb_url.host_str().unwrap(),
                            cb_url.port().unwrap()
                        );
                        // 1. Send wrong state first (CSRF mismatch should be rejected with 400)
                        let mut bad_sock = TcpStream::connect(&addr).await.unwrap();
                        let bad_req = format!(
                            "GET /auth/callback?code=handoff_code_1234567890&state=wrong HTTP/1.1\r\nHost: {addr}\r\nConnection: close\r\n\r\n"
                        );
                        bad_sock.write_all(bad_req.as_bytes()).await.unwrap();
                        let mut resp_buf = String::new();
                        let _ = bad_sock.read_to_string(&mut resp_buf).await;
                        assert!(resp_buf.starts_with("HTTP/1.1 400"));

                        // 2. Send valid state
                        let mut ok_sock = TcpStream::connect(&addr).await.unwrap();
                        let ok_req = format!(
                            "GET /auth/callback?code=handoff_code_1234567890&state={state} HTTP/1.1\r\nHost: {addr}\r\nConnection: close\r\n\r\n"
                        );
                        ok_sock.write_all(ok_req.as_bytes()).await.unwrap();
                        let mut ok_buf = String::new();
                        let _ = ok_sock.read_to_string(&mut ok_buf).await;
                        assert!(ok_buf.starts_with("HTTP/1.1 200"));
                    });
                    Ok(())
                }
            })
            .await
            .expect("browser auth should succeed");

        assert!(status.signed_in);
        assert!(status.remembered);
        assert_eq!(status.user.unwrap().email, "user@luchikey.com");
    }

    #[tokio::test]
    async fn browser_auth_supports_deeplink_callback_and_cancel() {
        let _guard = TEST_FLOW_LOCK.lock().await;
        let origin = spawn_mock_exchange_server().await;
        let account = test_account(&origin);

        let status = account
            .login_via_browser_with(
                BrowserAuthMode::Passkey,
                None,
                Duration::from_secs(5),
                |auth_url| {
                    let parsed = Url::parse(auth_url).unwrap();
                    let state = parsed
                        .query_pairs()
                        .find(|(k, _)| k == "state")
                        .unwrap()
                        .1
                        .into_owned();
                    async move {
                        tokio::spawn(async move {
                            tokio::time::sleep(Duration::from_millis(20)).await;
                            let bad = "luchikey://auth/callback?code=handoff_code_1234567890&state=wrong-state";
                            assert!(deliver_browser_auth_deeplink(bad));
                            let dl = format!(
                                "luchikey://auth/callback?code=handoff_code_1234567890&state={state}"
                            );
                            assert!(deliver_browser_auth_deeplink(&dl));
                        });
                        Ok(())
                    }
                },
            )
            .await
            .expect("deeplink callback should complete browser auth");
        assert!(status.signed_in);

        let cancelled = account
            .login_via_browser_with(
                BrowserAuthMode::Captcha,
                None,
                Duration::from_secs(5),
                |_| async {
                    tokio::spawn(async {
                        tokio::time::sleep(Duration::from_millis(20)).await;
                        assert!(cancel_browser_auth());
                    });
                    Ok(())
                },
            )
            .await
            .unwrap_err();
        assert_eq!(cancelled.reason.as_deref(), Some("BROWSER_AUTH_CANCELLED"));
    }

    #[tokio::test]
    async fn browser_auth_rejects_ccswitch_scheme_deeplink_even_when_flow_active() {
        let _guard = TEST_FLOW_LOCK.lock().await;
        let origin = spawn_mock_exchange_server().await;
        let account = test_account(&origin);

        let status = account
            .login_via_browser_with(
                BrowserAuthMode::OAuth,
                None,
                Duration::from_secs(5),
                |auth_url| {
                    let parsed = Url::parse(auth_url).unwrap();
                    let state = parsed
                        .query_pairs()
                        .find(|(k, _)| k == "state")
                        .unwrap()
                        .1
                        .into_owned();
                    async move {
                        tokio::spawn(async move {
                            tokio::time::sleep(Duration::from_millis(20)).await;
                            // Foreign / upstream ccswitch:// scheme must NEVER be accepted for browser auth
                            for bad in [
                                format!(
                                    "ccswitch://auth/callback?code=handoff_code_1234567890&state={state}"
                                ),
                                format!(
                                    "CCSWITCH://auth/callback?code=handoff_code_1234567890&state={state}"
                                ),
                                format!(
                                    "ccswitch://v1/auth/callback?code=handoff_code_1234567890&state={state}"
                                ),
                            ] {
                                assert!(
                                    !deliver_browser_auth_deeplink(&bad),
                                    "ccswitch auth callback must be rejected: {bad}"
                                );
                            }
                            // Active flow remains intact and accepts only luchikey://
                            let good = format!(
                                "luchikey://auth/callback?code=handoff_code_1234567890&state={state}"
                            );
                            assert!(deliver_browser_auth_deeplink(&good));
                        });
                        Ok(())
                    }
                },
            )
            .await
            .expect("luchikey deeplink should still complete after ccswitch attempts were rejected");
        assert!(status.signed_in);
    }

    #[tokio::test]
    async fn browser_auth_callback_html_is_chinese_and_restarting_cancels_previous_deterministically(
    ) {
        let _guard = TEST_FLOW_LOCK.lock().await;
        let ok_html = String::from_utf8(html_response(
            "200 OK",
            "LuchiKey 授权完成",
            "授权已完成，您可以关闭此页面并返回 LuchiKey 客户端。",
        ))
        .unwrap();
        assert!(ok_html.contains("lang=\"zh-CN\""));
        assert!(ok_html.contains("LuchiKey 授权完成"));
        assert!(ok_html.contains("授权已完成"));

        let origin = spawn_mock_exchange_server().await;
        let account = std::sync::Arc::new(test_account(&origin));

        // Repeat replacement several times to ensure biased select! never misreports STATE_MISMATCH
        for _ in 0..8 {
            let (started_tx, started_rx) = oneshot::channel::<()>();
            let acc1 = std::sync::Arc::clone(&account);
            let first = tokio::spawn(async move {
                acc1.login_via_browser_with(
                    BrowserAuthMode::OAuth,
                    None,
                    Duration::from_secs(5),
                    |_| async move {
                        let _ = started_tx.send(());
                        Ok(())
                    },
                )
                .await
            });
            started_rx.await.unwrap();

            // Immediately start a second flow, which cancels and replaces the first flow
            let second_res = account
                .login_via_browser_with(
                    BrowserAuthMode::OAuth,
                    None,
                    Duration::from_secs(5),
                    |_| async {
                        tokio::spawn(async {
                            tokio::time::sleep(Duration::from_millis(10)).await;
                            cancel_browser_auth();
                        });
                        Ok(())
                    },
                )
                .await
                .unwrap_err();
            assert_eq!(second_res.reason.as_deref(), Some("BROWSER_AUTH_CANCELLED"));

            let first_err = first.await.unwrap().unwrap_err();
            assert_eq!(
                first_err.reason.as_deref(),
                Some("BROWSER_AUTH_CANCELLED"),
                "superseded flow must deterministically report BROWSER_AUTH_CANCELLED, got {first_err:?}"
            );
        }
    }

    #[tokio::test]
    async fn callback_drains_full_headers_before_replying() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let (cb_tx, mut cb_rx) = tokio::sync::mpsc::channel(1);
        let server = tokio::spawn(async move {
            let (sock, _) = listener.accept().await.unwrap();
            handle_callback_connection(sock, "state-ok", &cb_tx).await;
        });

        let mut client = TcpStream::connect(addr).await.unwrap();
        client
            .write_all(
                b"GET /auth/callback?code=handoff_code_1234567890&state=state-ok HTTP/1.1\r\n",
            )
            .await
            .unwrap();
        // Wait briefly: handler must NOT reply until header terminator (\r\n\r\n) arrives
        tokio::time::sleep(Duration::from_millis(30)).await;
        assert!(
            cb_rx.try_recv().is_err(),
            "handler replied before headers finished"
        );

        let padding = "X-Pad: ".to_string() + &"a".repeat(2048) + "\r\n";
        client
            .write_all(format!("Host: {addr}\r\n{padding}\r\n").as_bytes())
            .await
            .unwrap();
        let mut resp = String::new();
        client.read_to_string(&mut resp).await.unwrap();
        assert!(resp.starts_with("HTTP/1.1 200"));
        let cb = cb_rx.recv().await.expect("callback should be delivered");
        assert_eq!(cb.code, "handoff_code_1234567890");
        server.await.unwrap();
    }

    #[test]
    fn sec_sw_l02_01_ct_eq_and_reject_duplicate_callback_params() {
        assert!(ct_eq_str("abc123", "abc123"));
        assert!(!ct_eq_str("abc123", "abc124"));
        assert!(!ct_eq_str("abc123", "abc12"));
        assert!(!ct_eq_str("", ""));
        assert!(parse_callback_query("code=valid_code_123456&state=state-ok").is_some());
        assert!(
            parse_callback_query("code=first_code_123456&code=second_code_12345&state=state-ok")
                .is_none(),
            "duplicate code parameter must be rejected"
        );
        assert!(
            parse_callback_query("code=valid_code_123456&state=s1&state=s2").is_none(),
            "duplicate state parameter must be rejected"
        );
    }

    #[tokio::test]
    async fn browser_auth_cancel_during_exchange_prevents_establish() {
        let _guard = TEST_FLOW_LOCK.lock().await;
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let (exchange_hit_tx, exchange_hit_rx) = oneshot::channel::<()>();
        let (release_tx, release_rx) = oneshot::channel::<()>();
        tokio::spawn(async move {
            let mut hit_tx = Some(exchange_hit_tx);
            let mut rel_rx = Some(release_rx);
            while let Ok((mut sock, _)) = listener.accept().await {
                let mut buf = vec![0u8; 4096];
                let n = sock.read(&mut buf).await.unwrap_or(0);
                let req = String::from_utf8_lossy(&buf[..n]);
                if req.starts_with("POST /api/v1/auth/studio-handoff/exchange ") {
                    if let Some(tx) = hit_tx.take() {
                        let _ = tx.send(());
                    }
                    if let Some(rx) = rel_rx.take() {
                        let _ = rx.await;
                    }
                    let body = json!({
                        "code": 0,
                        "message": "ok",
                        "data": {
                            "access_token": "at_should_not_persist",
                            "refresh_token": "rt_should_not_persist",
                            "expires_in": 3600,
                            "user": { "id": 99, "email": "x@example.com", "username": "x" }
                        }
                    })
                    .to_string();
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    );
                    let _ = sock.write_all(resp.as_bytes()).await;
                }
            }
        });

        let account = std::sync::Arc::new(test_account(&format!("http://{addr}")));
        let acc_clone = std::sync::Arc::clone(&account);
        let login_task = tokio::spawn(async move {
            acc_clone
                .login_via_browser_with(
                    BrowserAuthMode::OAuth,
                    None,
                    Duration::from_secs(5),
                    |auth_url| {
                        let parsed = Url::parse(auth_url).unwrap();
                        let state = parsed
                            .query_pairs()
                            .find(|(k, _)| k == "state")
                            .unwrap()
                            .1
                            .into_owned();
                        async move {
                            tokio::spawn(async move {
                                tokio::time::sleep(Duration::from_millis(10)).await;
                                let cb = format!(
                                    "luchikey://auth/callback?code=handoff_code_1234567890&state={state}"
                                );
                                assert!(deliver_browser_auth_deeplink(&cb));
                            });
                            Ok(())
                        }
                    },
                )
                .await
        });

        exchange_hit_rx.await.unwrap();
        assert!(cancel_browser_auth());
        let _ = release_tx.send(());

        let err = login_task.await.unwrap().unwrap_err();
        assert_eq!(err.reason.as_deref(), Some("BROWSER_AUTH_CANCELLED"));
        assert!(!account.status().await.signed_in);
    }

    #[tokio::test]
    async fn browser_auth_cancel_returns_false_once_establish_commit_begins() {
        use crate::relay_account::secrets::SecretStore;
        use std::sync::{Arc, Mutex as StdMutex};

        struct BlockingSaveStore {
            entered_tx: StdMutex<Option<std::sync::mpsc::Sender<()>>>,
            release_rx: StdMutex<std::sync::mpsc::Receiver<()>>,
        }
        impl SecretStore for BlockingSaveStore {
            fn read(&self) -> anyhow::Result<Option<String>> {
                Ok(None)
            }
            fn write(&self, _value: &str) -> anyhow::Result<()> {
                if let Some(tx) = self.entered_tx.lock().unwrap().take() {
                    let _ = tx.send(());
                }
                let _ = self.release_rx.lock().unwrap().recv();
                Ok(())
            }
            fn delete(&self) -> anyhow::Result<()> {
                Ok(())
            }
        }

        let _guard = TEST_FLOW_LOCK.lock().await;
        let origin = spawn_mock_exchange_server().await;
        let (entered_tx, entered_rx) = std::sync::mpsc::channel();
        let (release_tx, release_rx) = std::sync::mpsc::channel();
        let dir = tempfile::tempdir().unwrap();
        let store = SessionStore::new(
            Some(dir.path().join("relay-account.json")),
            Some(Box::new(BlockingSaveStore {
                entered_tx: StdMutex::new(Some(entered_tx)),
                release_rx: StdMutex::new(release_rx),
            }) as Box<dyn SecretStore>),
            "127.0.0.1".to_string(),
        );
        let account = Arc::new(RelayAccount::new(
            GatewayClient::new(&origin).unwrap(),
            store,
        ));
        let acc_clone = Arc::clone(&account);
        let login_task = tokio::spawn(async move {
            acc_clone
                .login_via_browser_with(
                    BrowserAuthMode::OAuth,
                    None,
                    Duration::from_secs(5),
                    |auth_url| {
                        let parsed = Url::parse(auth_url).unwrap();
                        let state = parsed
                            .query_pairs()
                            .find(|(k, _)| k == "state")
                            .unwrap()
                            .1
                            .into_owned();
                        async move {
                            tokio::spawn(async move {
                                tokio::time::sleep(Duration::from_millis(10)).await;
                                let cb = format!(
                                    "luchikey://auth/callback?code=handoff_code_1234567890&state={state}"
                                );
                                assert!(deliver_browser_auth_deeplink(&cb));
                            });
                            Ok(())
                        }
                    },
                )
                .await
        });

        // 等 establish_async 已开始持久化凭据：此时 ACTIVE_AUTH 已被原子清空，
        // 并发 cancel_browser_auth() 必须返回 false，不能误导 UI「已取消」。
        tokio::task::spawn_blocking(move || {
            entered_rx
                .recv_timeout(Duration::from_secs(5))
                .expect("save must be entered");
        })
        .await
        .unwrap();
        assert!(
            !cancel_browser_auth(),
            "cancel_browser_auth must return false after establish_async commit starts"
        );
        let _ = release_tx.send(());

        let status = login_task.await.unwrap().expect("commit completes");
        assert!(status.signed_in);
    }
}
