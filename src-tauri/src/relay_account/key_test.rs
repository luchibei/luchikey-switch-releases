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
    decompress_if_needed, is_corrupt_compressed_error, read_limited,
    resolve_direct_no_redirect_client_async, resolve_no_redirect_client_async, transport_error,
    ApiRequest, GatewayClient, USER_AGENT,
};
use super::error::{RelayError, RelayErrorKind};
use super::types::{KeyTestErrorKind, KeyTestResult, RelayApiKey};
use super::RelayAccount;

/// 网关站点下的模型列表（不在 `/api/v1` 下面，用 Key 认证）
const MODELS_PATH: &str = "/v1/models";
const PROBE_TIMEOUT: Duration = Duration::from_secs(15);
/// 单域建连 + TLS + 首包响应头等待上限（避免黑洞镜像拖满 15s）
const PROBE_HEADER_TIMEOUT: Duration = Duration::from_secs(10);
/// 模型列表很小（几百个模型也就几十 KB）
const MAX_PROBE_BYTES: usize = 4 * 1024 * 1024;
/// 原因码最长多少字（和 `client.rs` 里取网关原因码的规则一样）
const MAX_REASON_LEN: usize = 64;
/// 返回给前端的发现模型列表上限（避免超大响应撑爆 IPC 载荷）
const MAX_DISCOVERED_MODELS: usize = 200;
/// 单个模型 ID 最长字节数（与网关 `api_key_allowed_models.go` 200 UTF-8 字节上限一致）
const MAX_DISCOVERED_MODEL_BYTES: usize = 200;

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

/// OpenAI 格式的模型列表（`{object: "list", data: [...]}`）：返回过滤去重后的有效模型总数以及安全裁剪后的模型 ID 列表。
fn extract_models(body: Option<&Value>, key: &str) -> Option<(usize, Vec<String>)> {
    let list = body?.get("data")?.as_array()?;
    let mut seen = std::collections::HashSet::with_capacity(list.len().min(MAX_DISCOVERED_MODELS));
    let mut models = Vec::with_capacity(list.len().min(MAX_DISCOVERED_MODELS));
    let mut valid_count = 0usize;
    for item in list {
        let Some(id) = item.get("id").and_then(Value::as_str).map(str::trim) else {
            continue;
        };
        if id.is_empty()
            || id.len() > MAX_DISCOVERED_MODEL_BYTES
            || id.chars().any(|c| c.is_control() || c.is_whitespace())
            || (!key.is_empty() && id.contains(key))
        {
            continue;
        }
        if seen.insert(id.to_ascii_lowercase()) {
            valid_count += 1;
            if models.len() < MAX_DISCOVERED_MODELS {
                models.push(id.to_string());
            }
        }
    }
    Some((valid_count, models))
}

/// 错误回应里的原因码（`reason`、`code` 或 `error.code`）。只留像代码的短串，并且绝不把 Key 带出去。
fn reason_code(body: Option<&Value>, key: &str) -> Option<String> {
    let body = body?;
    let nested = body.get("error").and_then(|error| error.get("code"));
    [body.get("reason"), body.get("code"), nested]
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

fn failure_kind(status: u16, reason: Option<&str>) -> KeyTestErrorKind {
    match status {
        401 => KeyTestErrorKind::Unauthorized,
        402 => KeyTestErrorKind::PaymentRequired,
        403 => KeyTestErrorKind::Forbidden,
        429 => KeyTestErrorKind::RateLimited,
        499 => KeyTestErrorKind::ClientCancelled,
        _ if reason == Some("CLIENT_CLOSED_REQUEST") => KeyTestErrorKind::ClientCancelled,
        500..=599 => KeyTestErrorKind::Server,
        _ => KeyTestErrorKind::UnexpectedResponse,
    }
}

/// 网关回了什么 → 测试结果（不含耗时）
fn judge(status: StatusCode, body: &[u8], key: &str) -> KeyTestResult {
    let parsed: Option<Value> = serde_json::from_slice(body).ok();
    let code = status.as_u16();
    if !status.is_success() {
        let reason = reason_code(parsed.as_ref(), key);
        let kind = failure_kind(code, reason.as_deref());
        return failed(Some(code), kind, reason);
    }
    match extract_models(parsed.as_ref(), key) {
        Some((count, models)) => KeyTestResult {
            ok: true,
            status: Some(code),
            model_count: Some(count),
            models: Some(models),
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

enum ProbeOriginOutcome {
    /// 真实网关应答（有效 JSON、4xx 或带 `x-client-request-id` 的网关 5xx）。
    Answered {
        status: StatusCode,
        body: Vec<u8>,
        latency_ms: u64,
    },
    /// 边缘 502/503/504/520..=526/530（无网关响应头）、3xx 跳转或 HTML 劫持页：应继续尝试其余镜像。
    FailoverHttp {
        status: StatusCode,
        body: Vec<u8>,
        latency_ms: u64,
    },
    /// 传输/超时错误：应继续尝试其余镜像。
    TransportErr(RelayError, u64),
    /// 本机错误（如 HTTP 客户端初始化失败）：直接返回，不轮换。
    LocalErr(RelayError, u64),
}

fn is_failover_models_http(
    status: StatusCode,
    is_gateway_answer: bool,
    content_type: Option<&str>,
    body: &[u8],
) -> bool {
    if status.is_redirection() {
        return true;
    }
    if !is_gateway_answer && crate::proxy::forwarder::is_luchikey_failover_http_status(status) {
        return true;
    }
    if status.is_success() {
        let is_html_ct = content_type.is_some_and(|ct| {
            ct.split(';').next().is_some_and(|mime| {
                let m = mime.trim();
                m.eq_ignore_ascii_case("text/html")
                    || m.eq_ignore_ascii_case("application/xhtml+xml")
            })
        });
        let looks_like_html_body = body.trim_ascii_start().first() == Some(&b'<')
            && serde_json::from_slice::<Value>(body).is_err();
        if is_html_ct || looks_like_html_body {
            return true;
        }
    }
    false
}

impl GatewayClient {
    async fn fetch_models_from_origin(&self, origin: &str, key: &str) -> ProbeOriginOutcome {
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
        let send_fut = async {
            if self.has_live_dead_proxy_mark() {
                let direct = resolve_direct_no_redirect_client_async()
                    .await
                    .map_err(|e| {
                        (
                            RelayError::with_reason(
                                RelayErrorKind::Local,
                                "HTTP_CLIENT_INIT_FAILED",
                                e,
                            ),
                            false,
                        )
                    })?;
                send_with(&direct).await.map_err(|e| {
                    if e.is_connect() {
                        self.clear_dead_proxy();
                    }
                    (transport_error(e), true)
                })
            } else {
                let http = resolve_no_redirect_client_async(&url).await.map_err(|e| {
                    (
                        RelayError::with_reason(
                            RelayErrorKind::Local,
                            "HTTP_CLIENT_INIT_FAILED",
                            e,
                        ),
                        false,
                    )
                })?;
                match send_with(&http).await {
                    Ok(resp) => Ok(resp),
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
                            resolve_direct_no_redirect_client_async()
                                .await
                                .map_err(|e| {
                                    (
                                        RelayError::with_reason(
                                            RelayErrorKind::Local,
                                            "HTTP_CLIENT_INIT_FAILED",
                                            e,
                                        ),
                                        false,
                                    )
                                })?;
                        send_with(&direct)
                            .await
                            .map_err(|e| (transport_error(e), true))
                    }
                    Err(err) => Err((transport_error(err), true)),
                }
            }
        };

        let response = match tokio::time::timeout(PROBE_HEADER_TIMEOUT, send_fut).await {
            Ok(Ok(resp)) => resp,
            Ok(Err((err, true))) => {
                return ProbeOriginOutcome::TransportErr(err, elapsed_ms(started))
            }
            Ok(Err((err, false))) => return ProbeOriginOutcome::LocalErr(err, elapsed_ms(started)),
            Err(_) => {
                return ProbeOriginOutcome::TransportErr(
                    RelayError::new(
                        RelayErrorKind::Timeout,
                        "key probe timed out waiting for headers",
                    ),
                    elapsed_ms(started),
                );
            }
        };

        let status = response.status();
        let is_gateway_answer =
            crate::proxy::forwarder::is_luchikey_gateway_answer(response.headers());
        let content_type = response
            .headers()
            .get(header::CONTENT_TYPE)
            .and_then(|value| value.to_str().ok())
            .map(|value| value.trim().to_string());
        let encoding = response
            .headers()
            .get(header::CONTENT_ENCODING)
            .and_then(|value| value.to_str().ok())
            .map(|value| value.trim().to_ascii_lowercase());
        let raw = match read_limited(response, MAX_PROBE_BYTES).await {
            Ok(raw) => raw,
            Err(e) => {
                let latency_ms = elapsed_ms(started);
                return if matches!(e.kind, RelayErrorKind::Network | RelayErrorKind::Timeout) {
                    ProbeOriginOutcome::TransportErr(e, latency_ms)
                } else {
                    ProbeOriginOutcome::LocalErr(e, latency_ms)
                };
            }
        };
        let body = match decompress_if_needed(encoding.as_deref(), raw, MAX_PROBE_BYTES) {
            Ok(body) => body,
            Err(e) => {
                let latency_ms = elapsed_ms(started);
                return if is_corrupt_compressed_error(&e) {
                    ProbeOriginOutcome::TransportErr(e, latency_ms)
                } else {
                    ProbeOriginOutcome::LocalErr(e, latency_ms)
                };
            }
        };
        let latency_ms = elapsed_ms(started);
        if is_failover_models_http(status, is_gateway_answer, content_type.as_deref(), &body) {
            ProbeOriginOutcome::FailoverHttp {
                status,
                body,
                latency_ms,
            }
        } else {
            ProbeOriginOutcome::Answered {
                status,
                body,
                latency_ms,
            }
        }
    }

    /// 拿一把 Key 要一次模型列表，回状态码、（解压后的）回应体与单域独立耗时（支持 2.5s 阶梯对冲、边缘 5xx/劫持轮换与粘性提交）
    async fn fetch_models(
        &self,
        key: &str,
    ) -> Result<(StatusCode, Vec<u8>, u64), (RelayError, u64)> {
        use futures::stream::{FuturesUnordered, StreamExt};

        let (start_epoch, active_idx, indices) = self.candidate_origin_indices_and_epoch();
        if indices.is_empty() {
            return Err((
                RelayError::new(RelayErrorKind::Network, "key probe failed"),
                0,
            ));
        }

        let stagger = self.hedge_stagger_delay();
        let mut inflight = FuturesUnordered::new();
        let mut next_pos = 0usize;
        let mut first_failover_http: Option<(StatusCode, Vec<u8>, u64)> = None;
        let mut first_transport_err: Option<(RelayError, u64)> = None;

        let make_attempt = |idx: usize| {
            let origin = self.origin_at(idx).unwrap_or_default();
            async move {
                let outcome = self.fetch_models_from_origin(origin, key).await;
                (idx, outcome)
            }
        };

        inflight.push(make_attempt(indices[next_pos]));
        next_pos += 1;
        let hedge_timer = tokio::time::sleep(stagger);
        tokio::pin!(hedge_timer);

        while !inflight.is_empty() || next_pos < indices.len() {
            let has_more = next_pos < indices.len();
            if inflight.is_empty() && has_more {
                inflight.push(make_attempt(indices[next_pos]));
                next_pos += 1;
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
                        inflight.push(make_attempt(indices[next_pos]));
                        next_pos += 1;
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
                ProbeOriginOutcome::Answered {
                    status,
                    body,
                    latency_ms,
                } => {
                    if idx != active_idx && GatewayClient::is_sticky_http_status(status) {
                        self.commit_sticky_route(start_epoch, idx);
                    }
                    return Ok((status, body, latency_ms));
                }
                ProbeOriginOutcome::LocalErr(err, latency_ms) => {
                    return Err((err, latency_ms));
                }
                ProbeOriginOutcome::FailoverHttp {
                    status,
                    body,
                    latency_ms,
                } => {
                    self.sync_failed_origin_to_health(idx);
                    if first_failover_http.is_none() {
                        first_failover_http = Some((status, body, latency_ms));
                    }
                }
                ProbeOriginOutcome::TransportErr(err, latency_ms) => {
                    self.sync_failed_origin_to_health(idx);
                    if first_transport_err.is_none() {
                        first_transport_err = Some((err, latency_ms));
                    }
                }
            }
        }

        if let Some(fallback_http) = first_failover_http {
            return Ok(fallback_http);
        }
        Err(first_transport_err.unwrap_or_else(|| {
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
            json!({"object": "list", "data": [{"id": "a"}, {"id": "b"}, {"id": "A"}]}),
        );
        assert!(result.ok);
        assert_eq!(result.status, Some(200));
        assert_eq!(result.model_count, Some(2));
        assert_eq!(result.models, Some(vec!["a".to_string(), "b".to_string()]));
        assert_eq!(result.error_kind, None);
        // 空列表也是通的（分组里暂时没有模型）
        let empty = judged(200, json!({"data": []}));
        assert_eq!(empty.model_count, Some(0));
        assert_eq!(empty.models, Some(vec![]));
    }

    #[test]
    fn discovered_models_are_bounded_sanitized_and_never_echo_key() {
        let mut data: Vec<Value> = (0..220)
            .map(|i| json!({"id": format!("model-{i:03}")}))
            .collect();
        data.insert(0, json!({"id": ""}));
        data.insert(1, json!({"id": "bad model with space"}));
        data.insert(2, json!({"id": "bad\nctrl"}));
        data.insert(3, json!({"id": "x".repeat(MAX_DISCOVERED_MODEL_BYTES + 1)}));
        data.insert(4, json!({"id": format!("prefix-{KEY}-suffix")}));
        data.push(json!({"id": "MODEL-000"}));
        let result = judged(200, json!({"object": "list", "data": data}));
        assert!(result.ok);
        assert_eq!(result.model_count, Some(220));
        let models = result.models.expect("models returned");
        assert_eq!(models.len(), MAX_DISCOVERED_MODELS);
        assert_eq!(models[0], "model-000");
        assert_eq!(models[MAX_DISCOVERED_MODELS - 1], "model-199");
        assert!(!models.iter().any(|m| m.contains(KEY)));

        let only_invalid = judged(
            200,
            json!({"object": "list", "data": [{"id": ""}, {"id": "   "}]}),
        );
        assert!(only_invalid.ok);
        assert_eq!(only_invalid.model_count, Some(0));
        assert_eq!(only_invalid.models, Some(vec![]));
    }

    #[test]
    fn gateway_refusals_are_classified_with_their_reason() {
        let auth_error = |code: &str| json!({"code": code, "message": "m", "error": {"type": "t", "message": "m", "code": code}});
        let cases = [
            (401, "INVALID_API_KEY", KeyTestErrorKind::Unauthorized),
            (401, "API_KEY_DISABLED", KeyTestErrorKind::Unauthorized),
            (401, "USER_NOT_FOUND", KeyTestErrorKind::Unauthorized),
            (
                402,
                "INSUFFICIENT_BALANCE",
                KeyTestErrorKind::PaymentRequired,
            ),
            (403, "API_KEY_EXPIRED", KeyTestErrorKind::Forbidden),
            (403, "INSUFFICIENT_BALANCE", KeyTestErrorKind::Forbidden),
            (403, "GROUP_DISABLED", KeyTestErrorKind::Forbidden),
            (403, "GROUP_DELETED", KeyTestErrorKind::Forbidden),
            (
                403,
                "NO_ELIGIBLE_API_KEY_GROUP",
                KeyTestErrorKind::Forbidden,
            ),
            (
                429,
                "API_KEY_QUOTA_EXHAUSTED",
                KeyTestErrorKind::RateLimited,
            ),
            (
                499,
                "CLIENT_CLOSED_REQUEST",
                KeyTestErrorKind::ClientCancelled,
            ),
            (503, "API_KEY_AUTH_OVERLOADED", KeyTestErrorKind::Server),
            (503, "MODEL_LISTING_UNAVAILABLE", KeyTestErrorKind::Server),
        ];
        for (status, code, kind) in cases {
            let result = judged(status, auth_error(code));
            assert!(!result.ok, "{code}");
            assert_eq!(result.status, Some(status), "{code}");
            assert_eq!(result.error_kind, Some(kind), "{code}");
            assert_eq!(result.reason.as_deref(), Some(code));
            assert_eq!(result.model_count, None, "{code}");
            assert_eq!(result.models, None, "{code}");
        }
        // Handler `response.ErrorFrom` 格式（数字 code + 字符串 reason，如 MODEL_LISTING_UNAVAILABLE）
        let handler_unavailable = judged(
            503,
            json!({"code": 503, "message": "unavailable", "reason": "MODEL_LISTING_UNAVAILABLE"}),
        );
        assert_eq!(
            handler_unavailable.error_kind,
            Some(KeyTestErrorKind::Server)
        );
        assert_eq!(
            handler_unavailable.reason.as_deref(),
            Some("MODEL_LISTING_UNAVAILABLE")
        );
        let payment_402 = judged(402, json!({"message": "payment required"}));
        assert_eq!(payment_402.status, Some(402));
        assert_eq!(
            payment_402.error_kind,
            Some(KeyTestErrorKind::PaymentRequired)
        );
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

    #[tokio::test]
    async fn probe_key_rotates_on_edge_502_and_hedges_blackholed_primary() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        // Case 1: Primary returns edge 502 without X-Client-Request-Id -> rotates to backup
        let edge_502 = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let edge_port = edge_502.local_addr().unwrap().port();
        let edge_task = tokio::spawn(async move {
            while let Ok((mut stream, _)) = edge_502.accept().await {
                tokio::spawn(async move {
                    let mut buf = [0u8; 512];
                    let _ = stream.read(&mut buf).await;
                    let resp = "HTTP/1.1 502 Bad Gateway\r\nContent-Type: text/html\r\nContent-Length: 11\r\nConnection: close\r\n\r\nBad Gateway";
                    let _ = stream.write_all(resp.as_bytes()).await;
                });
            }
        });

        let healthy = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let healthy_port = healthy.local_addr().unwrap().port();
        let healthy_task = tokio::spawn(async move {
            while let Ok((mut stream, _)) = healthy.accept().await {
                tokio::spawn(async move {
                    let mut buf = [0u8; 1024];
                    let _ = stream.read(&mut buf).await;
                    let body = r#"{"object":"list","data":[{"id":"m1"}]}"#;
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
            &format!("http://127.0.0.1:{edge_port}"),
            &format!("http://127.0.0.1:{healthy_port}"),
        )
        .unwrap()
        .with_hedge_delay_for_test(Duration::from_secs(5));
        let res = client.probe_key(KEY).await.unwrap();
        assert!(res.ok);
        assert_eq!(res.model_count, Some(1));

        // Case 2: Blackholed primary -> staggered hedging rescues via backup quickly
        let blackhole = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let bh_port = blackhole.local_addr().unwrap().port();
        let bh_task = tokio::spawn(async move {
            while let Ok((stream, _)) = blackhole.accept().await {
                tokio::spawn(async move {
                    let _keep = stream;
                    tokio::time::sleep(Duration::from_secs(30)).await;
                });
            }
        });
        let client_hedged = GatewayClient::new_with_fallback(
            &format!("http://127.0.0.1:{bh_port}"),
            &format!("http://127.0.0.1:{healthy_port}"),
        )
        .unwrap()
        .with_hedge_delay_for_test(Duration::from_millis(80));
        let started = Instant::now();
        let hedged_res = client_hedged.probe_key(KEY).await.unwrap();
        assert!(hedged_res.ok);
        assert!(started.elapsed() < Duration::from_secs(2));

        edge_task.abort();
        healthy_task.abort();
        bh_task.abort();
    }

    #[tokio::test]
    async fn probe_key_rotates_on_corrupt_gzip_stream_from_primary() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let corrupt = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let corrupt_port = corrupt.local_addr().unwrap().port();
        let corrupt_task = tokio::spawn(async move {
            while let Ok((mut stream, _)) = corrupt.accept().await {
                tokio::spawn(async move {
                    let mut buf = [0u8; 512];
                    let _ = stream.read(&mut buf).await;
                    let garbage = b"not-valid-gzip-bytes";
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Encoding: gzip\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        garbage.len()
                    );
                    let _ = stream.write_all(resp.as_bytes()).await;
                    let _ = stream.write_all(garbage).await;
                });
            }
        });

        let healthy = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let healthy_port = healthy.local_addr().unwrap().port();
        let healthy_task = tokio::spawn(async move {
            while let Ok((mut stream, _)) = healthy.accept().await {
                tokio::spawn(async move {
                    let mut buf = [0u8; 1024];
                    let _ = stream.read(&mut buf).await;
                    let body = r#"{"object":"list","data":[{"id":"gpt-5"}]}"#;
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
            &format!("http://127.0.0.1:{corrupt_port}"),
            &format!("http://127.0.0.1:{healthy_port}"),
        )
        .unwrap()
        .with_hedge_delay_for_test(Duration::from_secs(5));
        let res = client.probe_key(KEY).await.unwrap();
        assert!(res.ok);
        assert_eq!(res.model_count, Some(1));
        assert_eq!(
            client.effective_origin(),
            format!("http://127.0.0.1:{healthy_port}")
        );

        corrupt_task.abort();
        healthy_task.abort();
    }
}
