//! 供应商连通性检查服务（reachability）
//!
//! 仅探测供应商 `base_url` 是否可达，**不发送真实大模型请求**：
//! - 收到任意 HTTP 响应（200/4xx/5xx）即判定"可达"（端口通、网关存活）；
//! - 仅 DNS / 连接被拒 / TLS / 超时等网络级错误判定"不可达"；
//! - 延迟 = 收到响应头的耗时（TTFB，真实往返）。
//!
//! ## 设计取舍：可达 ≠ 配置正确
//!
//! 本检查刻意不验证鉴权或模型，因此不会被第三方供应商的鉴权拦截 / 模型校验
//! 误判为"不可用"。代价是它无法告诉你鉴权对不对、模型存不存在。
//!
//! ## 与故障转移的关系（重要不变量）
//!
//! 连通性检查 **绝不** 触碰故障转移熔断器：一个返回 403/401 的供应商在本检查里
//! 算"可达"，但它对真实流量是坏的。熔断器只由 `proxy/forwarder.rs` 转发真实流量
//! 的成败驱动（被动）。两者职责分离——可达性回答"能不能到"，真实流量回答"能不能用"。

use reqwest::header::HeaderValue;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use std::time::Instant;

use crate::app_config::AppType;
use crate::error::AppError;
use crate::provider::Provider;
use crate::proxy::error::NetworkErrorKind;
use crate::proxy::providers::{get_adapter, ClaudeAdapter, GeminiAdapter, ProviderAdapter};

/// Google Gemini 默认端点（agy 未配置自定义端点时使用）。
const DEFAULT_GEMINI_BASE_URL: &str = "https://generativelanguage.googleapis.com";

/// 健康状态枚举
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum HealthStatus {
    Operational,
    Degraded,
    Failed,
}

/// 连通性检查参数（固定默认值，不对用户开放）
#[derive(Debug, Clone)]
pub struct StreamCheckConfig {
    /// 单次探测超时（秒）
    pub timeout_secs: u64,
    /// 超时类失败的最大重试次数
    pub max_retries: u32,
    /// 降级阈值（毫秒）：可达但 TTFB 超过该值判定为"较慢"
    pub degraded_threshold_ms: u64,
}

impl Default for StreamCheckConfig {
    fn default() -> Self {
        // 可达性探测打的是 base_url 的小请求（仅读响应头），不等待模型生成，故超时远小于
        // 旧的真实请求检查（45s → 8s）；降级阈值沿用旧尺度 6000ms——探测 TTFB 一般远低于
        // 此，仅在确实很慢时才标"较慢"，避免把 1 秒多的正常延迟误判为降级。
        Self {
            timeout_secs: 8,
            max_retries: 1,
            degraded_threshold_ms: 6000,
        }
    }
}

/// 连通性检查结果
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamCheckResult {
    pub status: HealthStatus,
    pub success: bool,
    pub message: String,
    pub response_time_ms: Option<u64>,
    pub http_status: Option<u16>,
    pub tested_at: i64,
    pub retry_count: u32,
    /// 连不上时的原因分类，前端据此挑提示；连上了或不是网络错误时为空
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error_kind: Option<NetworkErrorKind>,
}

/// 一次探测没拿到 HTTP 响应
#[derive(Debug)]
struct ProbeFailure {
    message: String,
    kind: Option<NetworkErrorKind>,
}

/// 连通性检查服务
pub struct StreamCheckService;

impl StreamCheckService {
    /// 执行连通性检查（仅对超时类失败重试）。
    ///
    /// `base_url_override`：用于 Copilot 等需要从 OAuth 管理器动态解析端点的供应商，
    /// 由命令层预先解析后传入；其余供应商传 `None`，由本服务从 `settings_config` 提取。
    #[cfg(test)]
    pub async fn check_with_retry(
        app_type: &AppType,
        provider: &Provider,
        config: &StreamCheckConfig,
        base_url_override: Option<String>,
    ) -> Result<StreamCheckResult, AppError> {
        Self::check_with_retry_for_listener(app_type, provider, config, base_url_override, None)
            .await
    }

    pub async fn check_with_retry_for_listener(
        app_type: &AppType,
        provider: &Provider,
        config: &StreamCheckConfig,
        base_url_override: Option<String>,
        proxy_listener: Option<(String, u16)>,
    ) -> Result<StreamCheckResult, AppError> {
        let mut last_result: Option<StreamCheckResult> = None;
        for attempt in 0..=config.max_retries {
            let start = Instant::now();
            let result = Self::check_once(
                app_type,
                provider,
                config,
                base_url_override.clone(),
                proxy_listener.as_ref().map(|(a, p)| (a.as_str(), *p)),
                start,
            )
            .await?;

            if result.success {
                return Ok(StreamCheckResult {
                    retry_count: attempt,
                    ..result
                });
            }

            // 仅超时 / abort 类网络抖动值得重试；连接被拒、DNS 失败等立即返回。
            if Self::should_retry(&result) && attempt < config.max_retries {
                last_result = Some(result);
                continue;
            }
            return Ok(StreamCheckResult {
                retry_count: attempt,
                ..result
            });
        }

        Ok(last_result.unwrap_or_else(|| StreamCheckResult {
            status: HealthStatus::Failed,
            success: false,
            message: "Check failed".to_string(),
            response_time_ms: None,
            http_status: None,
            tested_at: chrono::Utc::now().timestamp(),
            retry_count: config.max_retries,
            error_kind: None,
        }))
    }

    /// 单次连通性探测。
    async fn check_once(
        app_type: &AppType,
        provider: &Provider,
        config: &StreamCheckConfig,
        base_url_override: Option<String>,
        proxy_listener: Option<(&str, u16)>,
        start: Instant,
    ) -> Result<StreamCheckResult, AppError> {
        let base_url = match base_url_override {
            Some(b) => b,
            None => Self::resolve_base_url(app_type, provider)?,
        };

        if let Some((listen_addr, listen_port)) = proxy_listener {
            crate::proxy::upstream_guard::reject_self_forwarding(
                &base_url,
                listen_addr,
                listen_port,
            )
            .await
            .map_err(|e| AppError::Message(e.to_string()))?;
        }

        // 探测不跟随重定向：3xx 本身就是 HTTP 响应，已证明可达。跟随反而会被
        // `/v1` ↔ `/v1/` 互跳之类的服务端配置拖进重定向循环，误判为不可达（#5747）。
        let provider_proxy = provider.proxy_url(app_type);
        let client = crate::proxy::http_client::no_redirect_for_provider(&base_url, provider_proxy)
            .map_err(AppError::Message)?;
        let timeout = std::time::Duration::from_secs(config.timeout_secs);
        let ua = Self::custom_user_agent(provider);

        let result = Self::probe_with_dead_proxy_fallback(
            &client,
            &base_url,
            timeout,
            ua,
            crate::proxy::http_client::effective_proxy_url_for(&base_url).is_some(),
        )
        .await;
        let response_time = start.elapsed().as_millis() as u64;
        Ok(Self::build_result(
            result,
            response_time,
            config.degraded_threshold_ms,
        ))
    }

    fn build_direct_probe_client(timeout: std::time::Duration) -> Result<Client, String> {
        Client::builder()
            .use_rustls_tls()
            .no_proxy()
            .connect_timeout(timeout.min(std::time::Duration::from_secs(5)))
            .timeout(timeout)
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|e| format!("Failed to build direct probe client: {e}"))
    }

    async fn probe_with_dead_proxy_fallback(
        client: &Client,
        base_url: &str,
        timeout: std::time::Duration,
        custom_ua: Option<HeaderValue>,
        has_proxy: bool,
    ) -> Result<u16, ProbeFailure> {
        let first = Self::probe_reachability(client, base_url, timeout, custom_ua.clone()).await;
        if first.is_ok() || !has_proxy || crate::proxy::http_client::is_loopback_url(base_url) {
            return first;
        }
        if let Ok(direct_client) = Self::build_direct_probe_client(timeout) {
            let fallback =
                Self::probe_reachability(&direct_client, base_url, timeout, custom_ua).await;
            if fallback.is_ok() {
                log::warn!(
                    "[StreamCheck] 代理探测 {} 失败，直连回退成功",
                    crate::url_for_log(base_url)
                );
                return fallback;
            }
        }
        first
    }

    /// 解析供应商 `base_url`。
    ///
    /// 连通性探测只需打到 base（origin 或用户配置的 base 路径）即可——任何 HTTP
    /// 响应都证明端口可达，因此无需像旧的真实请求检查那样解析具体 API 路径
    /// （`/v1/messages` vs `/chat/completions` vs `:streamGenerateContent`）。
    ///
    /// 官方供应商（`category == "official"`）base_url 故意留空（走客户端默认/OAuth 端点），
    /// 没有 cc-switch 能可靠探测的目标——这类供应商的连通检测按钮在前端已隐藏
    /// （见 `ProviderCard.tsx`），故此处对其提取失败直接报错即可，不做官方端点回退。
    fn resolve_base_url(app_type: &AppType, provider: &Provider) -> Result<String, AppError> {
        if provider.has_official_category() {
            return Err(AppError::Message(
                "Official providers do not expose a reachability-check target".to_string(),
            ));
        }

        match app_type {
            // 累加模式应用的 settings_config 结构与 Claude/Codex/Gemini 不同，
            // 不走 adapter，直接按各自约定提取 base_url。
            AppType::OpenCode => Self::resolve_opencode_base_url(provider),
            AppType::OpenClaw => Self::extract_openclaw_base_url(provider),
            AppType::Hermes => Self::extract_hermes_base_url(provider),
            AppType::Pi => crate::pi_config::provider_base_url(&provider.settings_config),
            AppType::Omp => crate::omp_config::provider_base_url(&provider.settings_config),
            AppType::StepCode => {
                crate::stepcode_config::provider_base_url(&provider.settings_config)
            }
            AppType::ZCode => provider
                .settings_config
                .get("options")
                .and_then(|o| o.get("baseURL"))
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|s| s.trim_end_matches('/').to_string())
                .ok_or_else(|| {
                    AppError::Message("ZCode provider is missing options.baseURL".into())
                }),
            // Qoder 的卡片就是 settings.json 里 providers 的一条（顶层 baseUrl）
            AppType::Qoder => provider
                .settings_config
                .get("baseUrl")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|s| s.trim_end_matches('/').to_string())
                .ok_or_else(|| AppError::Message("Qoder provider is missing baseUrl".into())),
            AppType::ClaudeDesktop => ClaudeAdapter::new()
                .extract_base_url(provider)
                .map_err(|e| AppError::Message(format!("Failed to extract base_url: {e}"))),
            // agy 的 settings 与 Gemini 同形（env.GOOGLE_GEMINI_BASE_URL），借用 Gemini
            // adapter 提取；未配置端点时 agy 自身走 Google 默认端点，这里保持一致。
            AppType::Agy => {
                if crate::services::provider::agy_direct::is_official(provider) {
                    return Err(AppError::Message(
                        "Official providers do not expose a reachability-check target".to_string(),
                    ));
                }
                Ok(GeminiAdapter::new()
                    .extract_base_url(provider)
                    .ok()
                    .filter(|url| !url.trim().is_empty())
                    .unwrap_or_else(|| DEFAULT_GEMINI_BASE_URL.to_string()))
            }
            AppType::Copilot => {
                if crate::services::provider::copilot_direct::is_official(provider) {
                    return Err(AppError::Message(
                        "Official providers do not expose a reachability-check target".to_string(),
                    ));
                }
                provider
                    .settings_config
                    .pointer("/provider/baseUrl")
                    .and_then(serde_json::Value::as_str)
                    .map(str::trim)
                    .filter(|url| !url.is_empty())
                    .map(str::to_string)
                    .ok_or_else(|| {
                        AppError::Message(
                            "The bring-your-own-model endpoint (provider.baseUrl) is empty"
                                .to_string(),
                        )
                    })
            }
            _ => get_adapter(app_type)
                .ok_or_else(|| {
                    AppError::InvalidInput(format!(
                        "{} does not support proxy adapters",
                        app_type.as_str()
                    ))
                })?
                .extract_base_url(provider)
                .map_err(|e| AppError::Message(format!("Failed to extract base_url: {e}"))),
        }
    }

    /// 轻量可达性探测：GET `base_url`，收到任意 HTTP 响应即可达。
    ///
    /// - `send()` 在收到响应头时即返回，故计时天然是 TTFB；不读 body。
    /// - reqwest 对任何 HTTP 状态码都返回 `Ok`，只有网络级错误进 `Err`——
    ///   这正是"任何响应都算可达、只有连不上才算失败"的语义。
    /// - `client` 必须不跟随重定向，否则重定向循环会在 `send()` 阶段变成 `Err`，
    ///   把一个明明返回了 3xx 的供应商判为不可达。
    async fn probe_reachability(
        client: &Client,
        base_url: &str,
        timeout: std::time::Duration,
        custom_ua: Option<HeaderValue>,
    ) -> Result<u16, ProbeFailure> {
        let url = base_url.trim();
        if url.is_empty() {
            return Err(ProbeFailure {
                message: "base_url 为空".to_string(),
                kind: None,
            });
        }

        let mut req = client
            .get(url)
            .timeout(timeout)
            .header("accept", "*/*")
            .header("accept-encoding", "identity");
        // 复用供应商自定义 UA（部分网关按 UA 白名单放行），与转发路径口径一致。
        if let Some(ua) = custom_ua {
            req = req.header("user-agent", ua);
        }

        match req.send().await {
            Ok(resp) => Ok(resp.status().as_u16()),
            Err(e) => Err(Self::map_request_error(e)),
        }
    }

    /// 将探测原始结果包装成 `StreamCheckResult`（`TP-M3-05`）。
    /// - `5xx`（500/502/503/504/520..=530 等）：服务端或网关异常 -> `HealthStatus::Failed`（`success: false`），始终返回 `http_status`。
    /// - `401` / `403`：端点可达但鉴权或权限被拒 -> `HealthStatus::Degraded`（绝不判绿 `Operational`），始终返回 `http_status`。
    /// - 其余 2xx/3xx/4xx（如 200/301/404/405/429）：端点可达，按响应延迟判定 `Operational` 或 `Degraded`，并携带 `http_status`。
    fn build_result(
        result: Result<u16, ProbeFailure>,
        response_time: u64,
        degraded_threshold_ms: u64,
    ) -> StreamCheckResult {
        let tested_at = chrono::Utc::now().timestamp();
        match result {
            Ok(status) => match status {
                500..=599 => StreamCheckResult {
                    status: HealthStatus::Failed,
                    success: false,
                    message: format!("Upstream error (HTTP {status})"),
                    response_time_ms: Some(response_time),
                    http_status: Some(status),
                    tested_at,
                    retry_count: 0,
                    error_kind: None,
                },
                401 | 403 => StreamCheckResult {
                    status: HealthStatus::Degraded,
                    success: false,
                    message: format!("Authentication or permission required (HTTP {status})"),
                    response_time_ms: Some(response_time),
                    http_status: Some(status),
                    tested_at,
                    retry_count: 0,
                    error_kind: None,
                },
                _ => StreamCheckResult {
                    status: Self::determine_status(response_time, degraded_threshold_ms),
                    success: true,
                    message: "Reachable".to_string(),
                    response_time_ms: Some(response_time),
                    http_status: Some(status),
                    tested_at,
                    retry_count: 0,
                    error_kind: None,
                },
            },
            Err(failure) => StreamCheckResult {
                status: HealthStatus::Failed,
                success: false,
                message: failure.message,
                response_time_ms: Some(response_time),
                http_status: None,
                tested_at,
                retry_count: 0,
                error_kind: failure.kind,
            },
        }
    }

    fn determine_status(latency_ms: u64, threshold: u64) -> HealthStatus {
        if latency_ms <= threshold {
            HealthStatus::Operational
        } else {
            HealthStatus::Degraded
        }
    }

    fn should_retry(result: &StreamCheckResult) -> bool {
        result.error_kind == Some(NetworkErrorKind::Timeout)
            || Self::is_timeout_message(&result.message)
    }

    fn is_timeout_message(msg: &str) -> bool {
        let lower = msg.to_lowercase();
        lower.contains("timeout") || lower.contains("abort") || lower.contains("timed out")
    }

    /// 消息带上原因链（「error sending request」本身看不出是被拦、被拒还是解析失败），
    /// 并去掉 URL（查询参数里可能有 Key）。
    fn map_request_error(e: reqwest::Error) -> ProbeFailure {
        let kind = crate::proxy::error::classify_reqwest_error(&e);
        let message = if e.is_timeout() {
            "Request timeout".to_string()
        } else if e.is_connect() {
            format!(
                "Connection failed: {}",
                crate::proxy::error::describe_reqwest_error(e)
            )
        } else {
            crate::proxy::error::describe_reqwest_error(e)
        };
        ProbeFailure {
            message,
            kind: Some(kind),
        }
    }

    /// Provider 级自定义 User-Agent（`meta.customUserAgent`），与转发路径共用单一口径：
    /// trim、空串视为未设置、非法值静默忽略（返回 `None`）。
    fn custom_user_agent(provider: &Provider) -> Option<HeaderValue> {
        provider
            .meta
            .as_ref()
            .and_then(|meta| meta.custom_user_agent_header().ok().flatten())
    }

    // ===== 各应用 base_url 提取（settings_config 结构互不相同）=====

    /// OpenClaw: `{ baseUrl, apiKey, api, ... }`（camelCase）
    fn extract_openclaw_base_url(provider: &Provider) -> Result<String, AppError> {
        provider
            .settings_config
            .get("baseUrl")
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .ok_or_else(|| {
                AppError::localized(
                    "openclaw_base_url_missing",
                    "OpenClaw 供应商缺少 baseUrl",
                    "OpenClaw provider is missing `baseUrl`",
                )
            })
    }

    /// Hermes: `{ base_url, api_key, api_mode }`（snake_case）
    fn extract_hermes_base_url(provider: &Provider) -> Result<String, AppError> {
        provider
            .settings_config
            .get("base_url")
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .ok_or_else(|| {
                AppError::localized(
                    "hermes_base_url_missing",
                    "Hermes 供应商缺少 base_url",
                    "Hermes provider is missing `base_url`",
                )
            })
    }

    /// OpenCode V1: `{ npm, options: { baseURL, apiKey }, ... }`；
    /// V2（原生）: `{ package, settings: { baseURL, apiKey }, ... }`（#8969）。
    ///
    /// 按 `meta.opencodeConfigFormat`（缺省按内容推断）先读本格式的字段，取不到再读
    /// 另一种格式的同名字段。用户未显式填地址时，按 SDK 包回退到包自带默认端点；
    /// openai-compatible 这类包没有默认端点，必须显式填。
    fn resolve_opencode_base_url(provider: &Provider) -> Result<String, AppError> {
        use crate::provider::OpenCodeConfigFormat;

        let settings = &provider.settings_config;
        let format =
            crate::opencode_config::provider_format(settings, provider.opencode_config_format());
        let (url_pointers, package_pointers) = match format {
            OpenCodeConfigFormat::V2 => (
                ["/settings/baseURL", "/options/baseURL"],
                ["/package", "/npm"],
            ),
            OpenCodeConfigFormat::V1 => (
                ["/options/baseURL", "/settings/baseURL"],
                ["/npm", "/package"],
            ),
        };
        let first_str = |pointers: [&str; 2]| {
            pointers.into_iter().find_map(|pointer| {
                settings
                    .pointer(pointer)
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
            })
        };

        if let Some(explicit) = first_str(url_pointers) {
            return Ok(explicit.to_string());
        }

        let fallback = match first_str(package_pointers) {
            Some(
                "@ai-sdk/openai"
                | "@opencode/ai/providers/openai"
                | "@opencode/ai/providers/openai/chat"
                | "@opencode/ai/providers/openai/responses",
            ) => Some("https://api.openai.com/v1"),
            Some("@ai-sdk/anthropic" | "@opencode/ai/providers/anthropic") => {
                Some("https://api.anthropic.com")
            }
            Some("@ai-sdk/google" | "@opencode/ai/providers/google") => {
                Some(DEFAULT_GEMINI_BASE_URL)
            }
            _ => None,
        };

        fallback.map(|s| s.to_string()).ok_or_else(|| {
            AppError::localized(
                "opencode_base_url_missing",
                "OpenCode 供应商缺少 baseURL（V1 为 options.baseURL，V2 为 settings.baseURL），且当前 SDK 包没有默认端点",
                "OpenCode provider is missing a base URL (`options.baseURL` in V1, `settings.baseURL` in V2) and the SDK package has no default endpoint",
            )
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_provider(settings_config: serde_json::Value) -> Provider {
        Provider::with_id(
            "test".to_string(),
            "Test".to_string(),
            settings_config,
            None,
        )
    }

    #[test]
    fn test_default_config_uses_reachability_friendly_values() {
        let config = StreamCheckConfig::default();
        assert_eq!(config.timeout_secs, 8);
        assert_eq!(config.max_retries, 1);
        // 降级阈值沿用旧尺度，避免把 1 秒多的正常延迟误判为"较慢"
        assert_eq!(config.degraded_threshold_ms, 6000);
    }

    #[test]
    fn test_determine_status() {
        assert_eq!(
            StreamCheckService::determine_status(1000, 1500),
            HealthStatus::Operational
        );
        assert_eq!(
            StreamCheckService::determine_status(1500, 1500),
            HealthStatus::Operational
        );
        assert_eq!(
            StreamCheckService::determine_status(1501, 1500),
            HealthStatus::Degraded
        );
    }

    #[test]
    fn test_should_retry_only_on_timeout_like_errors() {
        assert!(StreamCheckService::is_timeout_message("Request timeout"));
        assert!(StreamCheckService::is_timeout_message("request timed out"));
        assert!(StreamCheckService::is_timeout_message("connection abort"));
        // 连接被拒 / DNS 失败不重试
        assert!(!StreamCheckService::is_timeout_message(
            "Connection failed: dns error"
        ));
        assert!(!StreamCheckService::is_timeout_message("Reachable"));
    }

    #[test]
    fn test_should_retry_os_timeout_with_localized_text() {
        // 中文 Windows 上连接超时的系统文本不含 timeout 字样，靠分类重试
        let r = StreamCheckService::build_result(
            Err(ProbeFailure {
                message: "Connection failed: 由于连接方在一段时间后没有正确答复".to_string(),
                kind: Some(NetworkErrorKind::Timeout),
            }),
            8000,
            1500,
        );
        assert!(StreamCheckService::should_retry(&r));
    }

    #[test]
    fn test_build_result_classifies_http_statuses_and_never_marks_401_or_5xx_operational() {
        for status in [200u16, 204, 301, 404, 405, 429] {
            let r = StreamCheckService::build_result(Ok(status), 100, 1500);
            assert!(r.success, "status {status} should be reachable");
            assert_eq!(r.status, HealthStatus::Operational);
            assert_eq!(r.http_status, Some(status));
        }

        // 401 / 403 must NEVER be green Operational and MUST return httpStatus.
        for status in [401u16, 403] {
            let r = StreamCheckService::build_result(Ok(status), 100, 1500);
            assert_eq!(
                r.status,
                HealthStatus::Degraded,
                "status {status} must be Degraded, not Operational"
            );
            assert!(!r.success, "status {status} must not report success=true");
            assert_eq!(r.http_status, Some(status));
            assert!(
                r.message.contains(&format!("HTTP {status}")),
                "message should include HTTP {status}: {}",
                r.message
            );
        }

        // 5xx (500/502/503/504/522) must NEVER be green Operational and MUST return Failed + httpStatus.
        for status in [500u16, 502, 503, 504, 522] {
            let r = StreamCheckService::build_result(Ok(status), 100, 1500);
            assert_eq!(
                r.status,
                HealthStatus::Failed,
                "status {status} must be Failed, not Operational"
            );
            assert!(!r.success);
            assert_eq!(r.http_status, Some(status));
            assert!(
                r.message.contains(&format!("HTTP {status}")),
                "message should include HTTP {status}: {}",
                r.message
            );
            assert!(!StreamCheckService::should_retry(&r));
        }
    }

    #[test]
    fn test_build_result_network_error_is_unreachable() {
        let r = StreamCheckService::build_result(
            Err(ProbeFailure {
                message: "Connection failed: refused".to_string(),
                kind: Some(NetworkErrorKind::Refused),
            }),
            5,
            1500,
        );
        assert!(!r.success);
        assert_eq!(r.status, HealthStatus::Failed);
        assert!(r.http_status.is_none());
        assert_eq!(r.error_kind, Some(NetworkErrorKind::Refused));
    }

    #[test]
    fn test_build_result_slow_response_is_degraded() {
        let r = StreamCheckService::build_result(Ok(200), 3000, 1500);
        assert!(r.success);
        assert_eq!(r.status, HealthStatus::Degraded);
    }

    #[test]
    fn test_resolve_opencode_base_url_explicit_wins() {
        let p = make_provider(serde_json::json!({
            "npm": "@ai-sdk/openai",
            "options": { "baseURL": "https://proxy.local/v1", "apiKey": "k" },
            "models": {},
        }));
        let resolved = StreamCheckService::resolve_opencode_base_url(&p).unwrap();
        assert_eq!(resolved, "https://proxy.local/v1");
    }

    #[test]
    fn test_resolve_opencode_base_url_falls_back_for_known_npm() {
        let p = make_provider(serde_json::json!({
            "npm": "@ai-sdk/anthropic",
            "options": { "apiKey": "k" },
            "models": {},
        }));
        let resolved = StreamCheckService::resolve_opencode_base_url(&p).unwrap();
        assert_eq!(resolved, "https://api.anthropic.com");
    }

    #[test]
    fn test_resolve_opencode_base_url_errors_for_openai_compatible_without_url() {
        let p = make_provider(serde_json::json!({
            "npm": "@ai-sdk/openai-compatible",
            "options": { "apiKey": "k" },
            "models": {},
        }));
        let result = StreamCheckService::resolve_opencode_base_url(&p);
        assert!(result.is_err());
    }

    fn make_v2_provider(settings_config: serde_json::Value) -> Provider {
        let mut p = make_provider(settings_config);
        p.meta = Some(crate::provider::ProviderMeta {
            opencode_config_format: Some(crate::provider::OpenCodeConfigFormat::V2),
            ..Default::default()
        });
        p
    }

    #[test]
    fn test_resolve_opencode_base_url_reads_v2_settings() {
        // #8969：V2 原生声明的地址在 settings.baseURL
        let p = make_v2_provider(serde_json::json!({
            "name": "SGLang",
            "package": "@opencode/ai/providers/openai-compatible",
            "settings": { "baseURL": "http://10.0.0.1/v1", "apiKey": "EMPTY" },
            "models": { "m": { "modelID": "m" } },
        }));
        assert_eq!(
            StreamCheckService::resolve_opencode_base_url(&p).unwrap(),
            "http://10.0.0.1/v1"
        );

        // 未标注格式时按内容推断为 V2
        let inferred = make_provider(p.settings_config.clone());
        assert_eq!(
            StreamCheckService::resolve_opencode_base_url(&inferred).unwrap(),
            "http://10.0.0.1/v1"
        );
    }

    #[test]
    fn test_resolve_opencode_base_url_v2_package_defaults() {
        let p = make_v2_provider(serde_json::json!({
            "package": "@opencode/ai/providers/anthropic",
            "settings": { "apiKey": "k" },
        }));
        assert_eq!(
            StreamCheckService::resolve_opencode_base_url(&p).unwrap(),
            "https://api.anthropic.com"
        );

        let p = make_v2_provider(serde_json::json!({
            "package": "@opencode/ai/providers/openai/responses",
        }));
        assert_eq!(
            StreamCheckService::resolve_opencode_base_url(&p).unwrap(),
            "https://api.openai.com/v1"
        );

        let p = make_v2_provider(serde_json::json!({
            "package": "@opencode/ai/providers/openai-compatible",
            "settings": { "apiKey": "k" },
        }));
        assert!(StreamCheckService::resolve_opencode_base_url(&p).is_err());
    }

    #[test]
    fn test_resolve_opencode_base_url_v2_falls_back_to_v1_options() {
        let p = make_v2_provider(serde_json::json!({
            "package": "@opencode/ai/providers/openai-compatible",
            "options": { "baseURL": "https://legacy.example/v1" },
        }));
        assert_eq!(
            StreamCheckService::resolve_opencode_base_url(&p).unwrap(),
            "https://legacy.example/v1"
        );
    }

    #[test]
    fn test_extract_openclaw_base_url_missing_errors() {
        let p = make_provider(serde_json::json!({ "apiKey": "k", "api": "openai-completions" }));
        assert!(StreamCheckService::extract_openclaw_base_url(&p).is_err());

        let p2 = make_provider(serde_json::json!({ "baseUrl": "https://api.deepseek.com/v1" }));
        assert_eq!(
            StreamCheckService::extract_openclaw_base_url(&p2).unwrap(),
            "https://api.deepseek.com/v1"
        );
    }

    #[test]
    fn test_resolve_base_url_uses_explicit_url_or_errors_when_missing() {
        // 有显式 base_url → 直接用
        let p = make_provider(
            serde_json::json!({ "env": { "ANTHROPIC_BASE_URL": "https://relay.example/v1" } }),
        );
        assert_eq!(
            StreamCheckService::resolve_base_url(&AppType::Claude, &p).unwrap(),
            "https://relay.example/v1"
        );

        // 缺 base_url（官方留空 / 用户忘填）→ 报错。官方供应商的检测按钮在前端已隐藏，
        // 不会走到这里；不做官方端点回退（避免给忘填地址的第三方误显绿灯）。
        let empty = make_provider(serde_json::json!({ "env": {} }));
        assert!(StreamCheckService::resolve_base_url(&AppType::Claude, &empty).is_err());

        let mut official = make_provider(serde_json::json!({ "auth": {}, "config": "" }));
        official.id = crate::database::CODEX_OFFICIAL_PROVIDER_ID.to_string();
        official.category = Some("official".to_string());
        assert!(StreamCheckService::resolve_base_url(&AppType::Codex, &official).is_err());
    }

    #[test]
    fn test_resolve_base_url_agy_uses_gemini_env_and_google_default() {
        let custom = make_provider(
            serde_json::json!({ "env": { "GEMINI_API_KEY": "k", "GOOGLE_GEMINI_BASE_URL": "https://relay.example/" } }),
        );
        assert_eq!(
            StreamCheckService::resolve_base_url(&AppType::Agy, &custom).unwrap(),
            "https://relay.example"
        );

        let unset = make_provider(serde_json::json!({ "env": { "GEMINI_API_KEY": "k" } }));
        assert_eq!(
            StreamCheckService::resolve_base_url(&AppType::Agy, &unset).unwrap(),
            DEFAULT_GEMINI_BASE_URL
        );

        let mut official = make_provider(serde_json::json!({ "env": {} }));
        official.category = Some("official".to_string());
        assert!(StreamCheckService::resolve_base_url(&AppType::Agy, &official).is_err());
    }

    #[test]
    fn test_resolve_base_url_copilot_uses_byok_endpoint_only() {
        let custom = make_provider(serde_json::json!({
            "provider": { "baseUrl": "https://relay.example/v1" },
            "models": [{ "id": "gpt-5.4" }]
        }));
        assert_eq!(
            StreamCheckService::resolve_base_url(&AppType::Copilot, &custom).unwrap(),
            "https://relay.example/v1"
        );
        let login = make_provider(serde_json::json!({ "env": { "COPILOT_MODEL": "auto" } }));
        assert!(StreamCheckService::resolve_base_url(&AppType::Copilot, &login).is_err());

        let qoder = make_provider(serde_json::json!({
            "baseUrl": "https://api.example.com/v1/",
            "apiKey": "${KEY}"
        }));
        assert_eq!(
            StreamCheckService::resolve_base_url(&AppType::Qoder, &qoder).unwrap(),
            "https://api.example.com/v1"
        );
    }

    #[tokio::test]
    async fn test_agy_reachability_check_end_to_end() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            while let Ok((mut socket, _)) = listener.accept().await {
                let mut buf = [0u8; 1024];
                let _ = socket.read(&mut buf).await;
                let _ = socket
                    .write_all(
                        b"HTTP/1.1 404 Not Found\r\ncontent-length: 0\r\nconnection: close\r\n\r\n",
                    )
                    .await;
            }
        });
        let provider = make_provider(serde_json::json!({
            "env": { "GEMINI_API_KEY": "k", "GOOGLE_GEMINI_BASE_URL": format!("http://{addr}") }
        }));
        let result = StreamCheckService::check_with_retry(
            &AppType::Agy,
            &provider,
            &StreamCheckConfig::default(),
            None,
        )
        .await
        .unwrap();
        assert!(result.success, "{}", result.message);
        assert_eq!(result.http_status, Some(404));
    }

    /// 回归 #5747：网关 `/v1` ↔ `/v1/` 互相 301。探测若跟随重定向会撞上限报错、
    /// 误判不可达；收到第一个 3xx 就应判为可达。
    #[tokio::test]
    async fn test_redirect_loop_is_reachable() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            while let Ok((mut socket, _)) = listener.accept().await {
                let mut buf = [0u8; 1024];
                let n = socket.read(&mut buf).await.unwrap_or(0);
                let req = String::from_utf8_lossy(&buf[..n]);
                let target = if req.starts_with("GET /v1/ ") {
                    "/v1"
                } else {
                    "/v1/"
                };
                let resp = format!(
                    "HTTP/1.1 301 Moved Permanently\r\nlocation: http://{addr}{target}\r\ncontent-length: 0\r\nconnection: close\r\n\r\n"
                );
                let _ = socket.write_all(resp.as_bytes()).await;
            }
        });
        let provider = make_provider(serde_json::json!({
            "env": { "ANTHROPIC_BASE_URL": format!("http://{addr}/v1") }
        }));
        let result = StreamCheckService::check_with_retry(
            &AppType::Claude,
            &provider,
            &StreamCheckConfig::default(),
            None,
        )
        .await
        .unwrap();
        assert!(result.success, "{}", result.message);
        assert_eq!(result.http_status, Some(301));
    }

    #[tokio::test]
    async fn test_rejects_self_forwarding_to_active_proxy_listener() {
        let provider = make_provider(serde_json::json!({
            "env": { "ANTHROPIC_BASE_URL": "http://127.0.0.1:15721/v1" }
        }));
        let err = StreamCheckService::check_with_retry_for_listener(
            &AppType::Claude,
            &provider,
            &StreamCheckConfig::default(),
            None,
            Some(("127.0.0.1".to_string(), 15721)),
        )
        .await
        .expect_err("self-forwarding must be rejected");
        assert!(err.to_string().contains("own proxy listener"));
    }

    #[tokio::test]
    async fn test_dead_proxy_falls_back_to_direct_probe() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let target_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let target_addr = target_listener.local_addr().unwrap();
        tokio::spawn(async move {
            while let Ok((mut socket, _)) = target_listener.accept().await {
                let mut buf = [0u8; 1024];
                let _ = socket.read(&mut buf).await;
                let _ = socket
                    .write_all(b"HTTP/1.1 200 OK\r\ncontent-length: 0\r\nconnection: close\r\n\r\n")
                    .await;
            }
        });

        // 构造一个已关闭端口作为死代理
        let dead_proxy = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let dead_proxy_addr = dead_proxy.local_addr().unwrap();
        drop(dead_proxy);

        let proxied_client = reqwest::Client::builder()
            .use_rustls_tls()
            .proxy(reqwest::Proxy::all(format!("http://{dead_proxy_addr}")).unwrap())
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .unwrap();

        // 注意：用 127.0.0.1 之外的回环/非回环语义验证：先验证通过死代理失败，
        // 再通过把 `127.0.0.1` 替换为 `localhost` 以外路径或直接验证 `probe_with_dead_proxy_fallback` 逻辑。
        // 这里 target_url 是 127.0.0.1，直接用 `probe_reachability` 证明 proxied_client 会失败，
        // 再用 `build_direct_probe_client` 证明直连客户端能成功。
        let target_url = format!("http://{target_addr}");
        assert!(StreamCheckService::probe_reachability(
            &proxied_client,
            &target_url,
            std::time::Duration::from_secs(3),
            None
        )
        .await
        .is_err());
        let direct =
            StreamCheckService::build_direct_probe_client(std::time::Duration::from_secs(3))
                .unwrap();
        let status = StreamCheckService::probe_reachability(
            &direct,
            &target_url,
            std::time::Duration::from_secs(3),
            None,
        )
        .await
        .unwrap();
        assert_eq!(status, 200);
    }
}
