//! 按 ID 测一把 Key 连不连得通：Key 在 Rust 里查、在 Rust 里用，前端只拿到结果。
//!
//! 和接入向导里的检查一样，拿这把 Key 向网关要一次模型列表（`/v1/models`）：网关在这一步验
//! Key（对不对、停没停用、过没过期、账号和分组让不让用、IP 白名单），不算用量，也不动
//! 「上次使用」。要模型列表时网关不查余额和额度（线上 334db3191：额度用完的 Key 也能列模型），
//! 所以测通了只说明这把 Key 网关认，不保证余额够、也不保证上游账号此刻一定有货。

use std::time::{Duration, Instant};

use reqwest::{header, StatusCode};
use serde_json::Value;

use super::api::check_key_id;
use super::client::{
    decompress_if_needed, read_limited, transport_error, ApiRequest, GatewayClient, USER_AGENT,
};
use super::error::{RelayError, RelayErrorKind};
use super::types::{KeyTestErrorKind, KeyTestResult, RelayApiKey};
use super::RelayAccount;

/// 网关站点下的模型列表（不在 `/api/v1` 下面，用 Key 认证）
const MODELS_PATH: &str = "/v1/models";
const PROBE_TIMEOUT: Duration = Duration::from_secs(15);
/// 模型列表很小（几百个模型也就几十 KB）
const MAX_PROBE_BYTES: usize = 4 * 1024 * 1024;
/// 原因码最长多少字（和 `client.rs` 里取网关原因码的规则一样）
const MAX_REASON_LEN: usize = 64;

fn failed(status: Option<u16>, kind: KeyTestErrorKind, reason: Option<String>) -> KeyTestResult {
    KeyTestResult {
        ok: false,
        status,
        error_kind: Some(kind),
        reason,
        ..KeyTestResult::default()
    }
}

/// Key 要能放进 `Authorization` 头；网关给的 Key 不该有别的字符
fn check_bearer(key: &str) -> Result<(), RelayError> {
    if !key.is_empty() && key.bytes().all(|b| b.is_ascii_graphic()) {
        Ok(())
    } else {
        Err(RelayError::new(
            RelayErrorKind::UnexpectedResponse,
            "gateway returned an unusable key",
        ))
    }
}

/// OpenAI 格式的模型列表（`{object: "list", data: [...]}`）里有几个模型
fn model_count(body: Option<&Value>) -> Option<usize> {
    body?.get("data")?.as_array().map(Vec::len)
}

/// 错误回应里的原因码（`code` 或 `error.code`）。只留像代码的短串，并且绝不把 Key 带出去。
fn reason_code(body: Option<&Value>, key: &str) -> Option<String> {
    let body = body?;
    let nested = body.get("error").and_then(|error| error.get("code"));
    [body.get("code"), nested]
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(str::trim)
        .find(|code| {
            !code.is_empty()
                && code.len() <= MAX_REASON_LEN
                && code.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
                && !code.contains(key)
        })
        .map(str::to_string)
}

fn failure_kind(status: u16) -> KeyTestErrorKind {
    match status {
        401 => KeyTestErrorKind::Unauthorized,
        403 => KeyTestErrorKind::Forbidden,
        429 => KeyTestErrorKind::RateLimited,
        500..=599 => KeyTestErrorKind::Server,
        _ => KeyTestErrorKind::UnexpectedResponse,
    }
}

/// 网关回了什么 → 测试结果（不含耗时）
fn judge(status: StatusCode, body: &[u8], key: &str) -> KeyTestResult {
    let parsed: Option<Value> = serde_json::from_slice(body).ok();
    let code = status.as_u16();
    if !status.is_success() {
        return failed(
            Some(code),
            failure_kind(code),
            reason_code(parsed.as_ref(), key),
        );
    }
    match model_count(parsed.as_ref()) {
        Some(count) => KeyTestResult {
            ok: true,
            status: Some(code),
            model_count: Some(count),
            ..KeyTestResult::default()
        },
        None => failed(Some(code), KeyTestErrorKind::UnexpectedResponse, None),
    }
}

/// 没拿到回应时算哪一类；本机的问题（建不出 HTTP 客户端）不算测试结果，原样报错
fn transport_failure(error: RelayError) -> Result<KeyTestResult, RelayError> {
    let kind = match error.kind {
        RelayErrorKind::Timeout => KeyTestErrorKind::Timeout,
        RelayErrorKind::Network => KeyTestErrorKind::Network,
        RelayErrorKind::UnexpectedResponse => KeyTestErrorKind::UnexpectedResponse,
        _ => return Err(error),
    };
    Ok(failed(None, kind, None))
}

fn elapsed_ms(started: Instant) -> u64 {
    u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX)
}

impl GatewayClient {
    async fn fetch_models_from_origin(
        &self,
        origin: &str,
        key: &str,
    ) -> Result<(StatusCode, Vec<u8>, u64), (RelayError, u64)> {
        let started = Instant::now();
        let url = format!("{origin}{MODELS_PATH}");
        let send_with = |client: &reqwest::Client| {
            client
                .get(&url)
                .timeout(PROBE_TIMEOUT)
                .header(header::USER_AGENT, USER_AGENT)
                .header(header::ACCEPT, "application/json")
                .header(header::ACCEPT_ENCODING, "gzip, br")
                .bearer_auth(key)
                .send()
        };
        let response = if self.has_live_dead_proxy_mark() {
            let direct = crate::proxy::http_client::direct_no_redirect_client_for_fallback()
                .map_err(|e| {
                    (
                        RelayError::with_reason(
                            RelayErrorKind::Local,
                            "HTTP_CLIENT_INIT_FAILED",
                            e,
                        ),
                        elapsed_ms(started),
                    )
                })?;
            send_with(&direct).await.map_err(|e| {
                if e.is_connect() {
                    self.clear_dead_proxy();
                }
                (transport_error(e), elapsed_ms(started))
            })?
        } else {
            let http = crate::proxy::http_client::no_redirect_for_url(&url).map_err(|e| {
                (
                    RelayError::with_reason(RelayErrorKind::Local, "HTTP_CLIENT_INIT_FAILED", e),
                    elapsed_ms(started),
                )
            })?;
            match send_with(&http).await {
                Ok(resp) => resp,
                Err(err)
                    if crate::proxy::http_client::should_fallback_to_direct_on_proxy_error(
                        &url, &err,
                    ) =>
                {
                    self.mark_dead_proxy();
                    log::warn!(
                        "[KeyTest] Local proxy connection refused for {}, falling back to direct connection",
                        crate::url_for_log(&url)
                    );
                    let direct =
                        crate::proxy::http_client::direct_no_redirect_client_for_fallback()
                            .map_err(|e| {
                                (
                                    RelayError::with_reason(
                                        RelayErrorKind::Local,
                                        "HTTP_CLIENT_INIT_FAILED",
                                        e,
                                    ),
                                    elapsed_ms(started),
                                )
                            })?;
                    send_with(&direct)
                        .await
                        .map_err(|e| (transport_error(e), elapsed_ms(started)))?
                }
                Err(err) => return Err((transport_error(err), elapsed_ms(started))),
            }
        };
        let status = response.status();
        let encoding = response
            .headers()
            .get(header::CONTENT_ENCODING)
            .and_then(|value| value.to_str().ok())
            .map(|value| value.trim().to_ascii_lowercase());
        let raw = read_limited(response, MAX_PROBE_BYTES)
            .await
            .map_err(|e| (e, elapsed_ms(started)))?;
        let body = decompress_if_needed(encoding.as_deref(), raw, MAX_PROBE_BYTES)
            .map_err(|e| (e, elapsed_ms(started)))?;
        Ok((status, body, elapsed_ms(started)))
    }

    /// 拿一把 Key 要一次模型列表，回状态码、（解压后的）回应体与单域独立耗时（支持多域回退、死代理记忆与粘性提交）
    async fn fetch_models(
        &self,
        key: &str,
    ) -> Result<(StatusCode, Vec<u8>, u64), (RelayError, u64)> {
        let (start_epoch, active_idx, indices) = self.candidate_origin_indices_and_epoch();
        let mut last_err = None;
        for idx in indices {
            let Some(origin) = self.origin_at(idx) else {
                continue;
            };
            match self.fetch_models_from_origin(origin, key).await {
                Ok((status, body, latency_ms)) => {
                    if idx != active_idx && GatewayClient::is_sticky_http_status(status) {
                        self.commit_sticky_route(start_epoch, idx);
                    }
                    return Ok((status, body, latency_ms));
                }
                Err((err, latency_ms))
                    if matches!(err.kind, RelayErrorKind::Network | RelayErrorKind::Timeout) =>
                {
                    last_err = Some((err, latency_ms));
                }
                Err(err) => return Err(err),
            }
        }
        Err(last_err.unwrap_or_else(|| {
            (
                RelayError::new(RelayErrorKind::Network, "key probe failed"),
                0,
            )
        }))
    }

    /// 用一把 Key 探一次网关。Key 不通、网络不通都是 `ok: false` 的结果，不是错误。
    pub(super) async fn probe_key(&self, key: &str) -> Result<KeyTestResult, RelayError> {
        let (result, latency_ms) = match self.fetch_models(key).await {
            Ok((status, body, latency_ms)) => (judge(status, &body, key), latency_ms),
            Err((error, latency_ms)) => (transport_failure(error)?, latency_ms),
        };
        Ok(KeyTestResult {
            latency_ms,
            ..result
        })
    }
}

impl RelayAccount {
    /// 测一把 Key（按 ID）。这把 Key 查不到、登录失效时报错；Key 本身不通是 `ok: false`。
    pub async fn test_key(&self, id: i64) -> Result<KeyTestResult, RelayError> {
        check_key_id(id)?;
        let key: RelayApiKey = self.authed(ApiRequest::get(format!("/keys/{id}"))).await?;
        check_bearer(&key.key)?;
        self.client.probe_key(&key.key).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const KEY: &str = "sk-test-0123456789abcdef";

    fn judged(status: u16, body: Value) -> KeyTestResult {
        judge(
            StatusCode::from_u16(status).unwrap(),
            body.to_string().as_bytes(),
            KEY,
        )
    }

    #[test]
    fn a_model_list_means_the_key_works() {
        let result = judged(
            200,
            json!({"object": "list", "data": [{"id": "a"}, {"id": "b"}]}),
        );
        assert!(result.ok);
        assert_eq!(result.status, Some(200));
        assert_eq!(result.model_count, Some(2));
        assert_eq!(result.error_kind, None);
        // 空列表也是通的（分组里暂时没有模型）
        assert_eq!(judged(200, json!({"data": []})).model_count, Some(0));
    }

    #[test]
    fn gateway_refusals_are_classified_with_their_reason() {
        let auth_error = |code: &str| json!({"code": code, "message": "m", "error": {"type": "t", "message": "m", "code": code}});
        let cases = [
            (401, "INVALID_API_KEY", KeyTestErrorKind::Unauthorized),
            (401, "API_KEY_DISABLED", KeyTestErrorKind::Unauthorized),
            (403, "API_KEY_EXPIRED", KeyTestErrorKind::Forbidden),
            (403, "INSUFFICIENT_BALANCE", KeyTestErrorKind::Forbidden),
            (
                429,
                "API_KEY_QUOTA_EXHAUSTED",
                KeyTestErrorKind::RateLimited,
            ),
            (503, "API_KEY_AUTH_OVERLOADED", KeyTestErrorKind::Server),
        ];
        for (status, code, kind) in cases {
            let result = judged(status, auth_error(code));
            assert!(!result.ok, "{code}");
            assert_eq!(result.status, Some(status), "{code}");
            assert_eq!(result.error_kind, Some(kind), "{code}");
            assert_eq!(result.reason.as_deref(), Some(code));
            assert_eq!(result.model_count, None, "{code}");
        }
        // OpenAI 格式的错误只有 error.code
        let quota = judged(
            429,
            json!({"error": {"message": "m", "type": "insufficient_quota", "code": "insufficient_quota"}}),
        );
        assert_eq!(quota.reason.as_deref(), Some("insufficient_quota"));
        // Google 格式的 error.code 是数字，不当原因码
        let google = judged(
            403,
            json!({"error": {"code": 403, "message": "m", "status": "X"}}),
        );
        assert_eq!(google.error_kind, Some(KeyTestErrorKind::Forbidden));
        assert_eq!(google.reason, None);
    }

    #[test]
    fn unreadable_answers_are_unexpected() {
        let html = judge(StatusCode::OK, b"<html>", KEY);
        assert_eq!(html.error_kind, Some(KeyTestErrorKind::UnexpectedResponse));
        assert_eq!(html.status, Some(200));
        let no_list = judged(200, json!({"object": "list"}));
        assert_eq!(
            no_list.error_kind,
            Some(KeyTestErrorKind::UnexpectedResponse)
        );
        let teapot = judged(418, json!({}));
        assert_eq!(
            teapot.error_kind,
            Some(KeyTestErrorKind::UnexpectedResponse)
        );
        let bad_gateway = judge(StatusCode::BAD_GATEWAY, b"<html>Bad Gateway</html>", KEY);
        assert_eq!(bad_gateway.error_kind, Some(KeyTestErrorKind::Server));
        assert_eq!(bad_gateway.reason, None);
    }

    #[test]
    fn the_key_never_leaves_in_a_reason() {
        // 就算回应把 Key 当原因码回显（全是字母数字的自定义 Key 长得像原因码），也不带出去
        let custom = "MY_CUSTOM_KEY_0123456789";
        let echoed = json!({"code": custom, "error": {"code": format!("X_{custom}")}});
        let result = judge(
            StatusCode::UNAUTHORIZED,
            echoed.to_string().as_bytes(),
            custom,
        );
        assert_eq!(result.reason, None);
        assert_eq!(result.error_kind, Some(KeyTestErrorKind::Unauthorized));
        let printed = format!("{result:?}");
        assert!(!printed.contains(custom));
        // 带空格、太长的也不算原因码
        let noisy = judged(401, json!({"code": "has space"}));
        assert_eq!(noisy.reason, None);
        let long = judged(401, json!({"code": "A".repeat(MAX_REASON_LEN + 1)}));
        assert_eq!(long.reason, None);
    }

    #[test]
    fn transport_failures_become_results_but_local_errors_do_not() {
        let timeout = transport_failure(RelayError::new(RelayErrorKind::Timeout, "t")).unwrap();
        assert_eq!(timeout.error_kind, Some(KeyTestErrorKind::Timeout));
        assert_eq!(timeout.status, None);
        let network = transport_failure(RelayError::new(RelayErrorKind::Network, "n")).unwrap();
        assert_eq!(network.error_kind, Some(KeyTestErrorKind::Network));
        let too_large =
            transport_failure(RelayError::new(RelayErrorKind::UnexpectedResponse, "big")).unwrap();
        assert_eq!(
            too_large.error_kind,
            Some(KeyTestErrorKind::UnexpectedResponse)
        );
        let local = transport_failure(RelayError::new(RelayErrorKind::Local, "l")).unwrap_err();
        assert_eq!(local.kind, RelayErrorKind::Local);
    }

    #[test]
    fn keys_that_cannot_go_in_a_header_are_refused() {
        assert!(check_bearer(KEY).is_ok());
        for bad in ["", "sk with space", "sk-line\nbreak", "sk-密钥"] {
            let error = check_bearer(bad).unwrap_err();
            assert_eq!(error.kind, RelayErrorKind::UnexpectedResponse);
            assert!(!error.message.contains("sk"), "{error}");
        }
    }

    #[tokio::test]
    async fn probe_key_times_each_origin_independently_and_commits_sticky_route() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        // Origin 0 accepts TCP, stalls 220ms, then resets/drops without responding (network error)
        let slow_broken = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let broken_port = slow_broken.local_addr().unwrap().port();
        let broken_task = tokio::spawn(async move {
            if let Ok((mut stream, _)) = slow_broken.accept().await {
                let mut buf = [0u8; 512];
                let _ = stream.read(&mut buf).await;
                tokio::time::sleep(Duration::from_millis(220)).await;
                drop(stream);
            }
        });

        // Origin 1 responds immediately with a valid /v1/models list
        let healthy = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let healthy_port = healthy.local_addr().unwrap().port();
        let healthy_task = tokio::spawn(async move {
            if let Ok((mut stream, _)) = healthy.accept().await {
                let mut buf = [0u8; 1024];
                let _ = stream.read(&mut buf).await;
                let body = r#"{"object":"list","data":[{"id":"m1"},{"id":"m2"}]}"#;
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                let _ = stream.write_all(resp.as_bytes()).await;
            }
        });

        let client = GatewayClient::new_with_fallback(
            &format!("http://127.0.0.1:{broken_port}"),
            &format!("http://127.0.0.1:{healthy_port}"),
        )
        .unwrap();

        let result = client.probe_key(KEY).await.unwrap();
        assert!(result.ok);
        assert_eq!(result.status, Some(200));
        assert_eq!(result.model_count, Some(2));
        assert!(
            result.latency_ms < 180,
            "per-origin latency must not include prior failed origin's 220ms stall, got {}ms",
            result.latency_ms
        );
        assert_eq!(
            client.effective_origin(),
            format!("http://127.0.0.1:{healthy_port}"),
            "successful fallback probe must commit sticky route"
        );

        broken_task.abort();
        healthy_task.abort();
    }
}
