//! 全局出站代理相关命令
//!
//! 提供获取、设置和测试全局代理的 Tauri 命令。

use super::run_db_task;
use crate::database::Database;
use crate::proxy::http_client;
use crate::store::AppState;
use futures::stream::{FuturesUnordered, StreamExt};
use serde::Serialize;
use std::future::Future;
use std::net::{Ipv4Addr, SocketAddrV4, TcpStream};
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// 写库和应用代理要按同一顺序完成，避免运行态与数据库记录不一致。
static PROXY_UPDATE: Mutex<()> = Mutex::new(());

/// Inspect the selected outbound route without persisting or changing it.
#[tauri::command]
pub async fn diagnose_ip(url: String) -> Result<crate::services::ip_diagnostics::IpReport, String> {
    crate::services::ip_diagnostics::diagnose(&url).await
}

/// 获取全局代理 URL
///
/// 返回当前配置的代理 URL，null 表示直连。
#[tauri::command]
pub async fn get_global_proxy_url(
    state: tauri::State<'_, AppState>,
) -> Result<Option<String>, String> {
    let result = run_db_task(&state, |state| state.db.get_global_proxy_url()).await?;
    log::debug!(
        "[GlobalProxy] [GP-010] Read from database: {}",
        result
            .as_ref()
            .map(|u| http_client::mask_url(u))
            .unwrap_or_else(|| "None".to_string())
    );
    Ok(result)
}

/// 设置全局代理 URL
///
/// - 传入非空字符串：启用代理
/// - 传入空字符串：清除代理（直连）
///
/// 执行顺序：先验证 → 写 DB → 再应用
/// 这样确保 DB 写失败时不会出现运行态与持久化不一致的问题
#[tauri::command]
pub async fn set_global_proxy_url(
    state: tauri::State<'_, AppState>,
    url: String,
) -> Result<(), String> {
    // 调试：显示接收到的 URL 信息（不包含敏感内容）
    let has_auth = url.contains('@') && (url.starts_with("http://") || url.starts_with("socks"));
    log::debug!(
        "[GlobalProxy] [GP-011] Received URL: length={}, has_auth={}",
        url.len(),
        has_auth
    );

    let url_opt = if url.trim().is_empty() {
        None
    } else {
        Some(url.as_str())
    };

    // 1. 先验证代理配置是否有效（不应用）
    http_client::validate_proxy(url_opt)?;

    let stored = url_opt.map(str::to_owned);
    run_db_task(&state, move |state| {
        let _update = PROXY_UPDATE
            .lock()
            .map_err(|_| "Failed to lock global proxy update".to_string())?;
        state
            .db
            .set_global_proxy_url(stored.as_deref())
            .map_err(|e| e.to_string())?;
        http_client::apply_proxy(stored.as_deref())
    })
    .await?;

    log::info!(
        "[GlobalProxy] [GP-009] Configuration updated: {}",
        url_opt
            .map(http_client::mask_url)
            .unwrap_or_else(|| "direct connection".to_string())
    );

    Ok(())
}

/// 按数据库里的全局代理重建运行态
///
/// WebDAV / S3 下载、SQL 导入、备份恢复会整表替换 settings，运行态的代理要跟着新库走：
/// 新库没配代理就切回直连。新库里的代理无效时同样切回直连（重启后启动流程也是直连），
/// 错误交给调用方作为导入后的警告。
pub(crate) fn reload_global_proxy_from_db(db: &Database) -> Result<(), String> {
    let _update = PROXY_UPDATE
        .lock()
        .map_err(|_| "Failed to lock global proxy update".to_string())?;
    let stored = db.get_global_proxy_url().map_err(|e| e.to_string())?;
    if let Err(error) = http_client::apply_proxy(stored.as_deref()) {
        let _ = http_client::apply_proxy(None);
        return Err(error);
    }
    Ok(())
}

/// 代理测试结果
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyTestResult {
    /// 是否连接成功
    pub success: bool,
    /// 延迟（毫秒）
    pub latency_ms: u64,
    /// 错误信息（日志与兜底用）
    pub error: Option<String>,
    /// 结构化错误码（供前端映射为双语提示）
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_code: Option<String>,
}

const PROXY_TEST_TIMEOUT_SECS: u64 = 10;

/// 代理探测目标：优先包含中转站域名，再附公共端点，全部并发发起、首个成功即返回。
const PROXY_TEST_TARGETS: &[&str] = &[
    "https://sub2api.luchi.cc",
    "https://sub2api.luchikey.cn",
    "https://sub2api.luchikey.com",
    "https://api.anthropic.com",
    "https://httpbin.org/get",
    "https://www.google.com",
];

fn probe_error_priority(code: &str) -> u8 {
    match code {
        "auth" => 5,
        "tls" => 4,
        "dns" => 3,
        "connect" => 2,
        "timeout" => 1,
        _ => 0,
    }
}

fn classify_proxy_error_text(msg: &str) -> &'static str {
    let lower = msg.to_ascii_lowercase();
    if lower.contains("407")
        || lower.contains("proxy authentication")
        || lower.contains("proxy auth")
        || lower.contains("authentication required")
    {
        return "auth";
    }
    if lower.contains("tls")
        || lower.contains("ssl")
        || lower.contains("certificate")
        || lower.contains("handshake")
    {
        return "tls";
    }
    if lower.contains("dns")
        || lower.contains("failed to lookup")
        || lower.contains("name or service not known")
        || lower.contains("no such host")
        || lower.contains("resolve")
    {
        return "dns";
    }
    if lower.contains("timed out") || lower.contains("timeout") {
        return "timeout";
    }
    if lower.contains("connection refused")
        || lower.contains("connection reset")
        || lower.contains("unreachable")
        || lower.contains("connect")
    {
        return "connect";
    }
    "all_failed"
}

fn classify_proxy_reqwest_error(err: &reqwest::Error, clean_msg: &str) -> &'static str {
    let by_text = classify_proxy_error_text(clean_msg);
    if by_text != "all_failed" {
        return by_text;
    }
    if err.is_timeout() {
        return "timeout";
    }
    if err.is_connect() {
        return "connect";
    }
    "all_failed"
}

async fn probe_first_success<F, Fut>(
    targets: &[&'static str],
    probe: F,
) -> Result<&'static str, (String, &'static str)>
where
    F: Fn(&'static str) -> Fut,
    Fut: Future<Output = Result<(), (String, &'static str)>>,
{
    let mut inflight = FuturesUnordered::new();
    for &target in targets {
        let fut = probe(target);
        inflight.push(async move { (target, fut.await) });
    }

    let mut best_error: Option<(String, &'static str)> = None;
    while let Some((target, outcome)) = inflight.next().await {
        match outcome {
            Ok(()) => return Ok(target),
            Err((msg, code)) => {
                let replace = match &best_error {
                    None => true,
                    Some((_, current_code)) => {
                        probe_error_priority(code) > probe_error_priority(current_code)
                    }
                };
                if replace {
                    best_error = Some((msg, code));
                }
            }
        }
    }

    Err(best_error.unwrap_or_else(|| ("All test targets failed".to_string(), "all_failed")))
}

/// 测试代理连接
///
/// 通过指定的代理 URL **并发**向多个目标发送探测请求，任一成功立即返回（并取消其余请求），
/// 避免串行等待 30+ 秒。
#[tauri::command]
pub async fn test_proxy_url(url: String) -> Result<ProxyTestResult, String> {
    let trimmed = url.trim();
    if trimmed.is_empty() {
        return Err("Proxy URL is empty".to_string());
    }
    http_client::validate_proxy(Some(trimmed))?;

    let start = Instant::now();

    // 构建带代理的临时客户端（禁用自动重定向，避免泄漏代理凭据或跨跳）
    let proxy = reqwest::Proxy::all(trimmed).map_err(|_| "Invalid proxy URL".to_string())?;

    let client = reqwest::Client::builder()
        .proxy(proxy)
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(PROXY_TEST_TIMEOUT_SECS))
        .connect_timeout(Duration::from_secs(PROXY_TEST_TIMEOUT_SECS))
        .build()
        .map_err(|e| {
            format!(
                "Failed to build client: {}",
                crate::error_for_log(&e.to_string())
            )
        })?;

    let outcome = probe_first_success(PROXY_TEST_TARGETS, |test_url| {
        let client = client.clone();
        async move {
            match client.head(test_url).send().await {
                Ok(resp) => {
                    if resp.status() == reqwest::StatusCode::PROXY_AUTHENTICATION_REQUIRED {
                        let msg = format!("HTTP {}", resp.status());
                        log::debug!("[GlobalProxy] Test to {test_url} requires proxy auth");
                        return Err((msg, "auth"));
                    }
                    log::debug!(
                        "[GlobalProxy] Test target reachable: {test_url} -> {}",
                        resp.status()
                    );
                    Ok(())
                }
                Err(e) => {
                    let e = e.without_url();
                    let clean = e.to_string();
                    let code = classify_proxy_reqwest_error(&e, &clean);
                    log::debug!("[GlobalProxy] Test to {test_url} failed ({code}): {clean}");
                    Err((clean, code))
                }
            }
        }
    })
    .await;

    let latency = start.elapsed().as_millis() as u64;
    match outcome {
        Ok(hit_url) => {
            log::debug!(
                "[GlobalProxy] Test successful: {} -> {} ({}ms)",
                http_client::mask_url(trimmed),
                hit_url,
                latency
            );
            Ok(ProxyTestResult {
                success: true,
                latency_ms: latency,
                error: None,
                error_code: None,
            })
        }
        Err((error_msg, error_code)) => {
            log::debug!(
                "[GlobalProxy] Test failed ({error_code}): {} -> {} ({}ms)",
                http_client::mask_url(trimmed),
                error_msg,
                latency
            );
            Ok(ProxyTestResult {
                success: false,
                latency_ms: latency,
                error: Some(error_msg),
                error_code: Some(error_code.to_string()),
            })
        }
    }
}

/// 出站代理状态信息
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpstreamProxyStatus {
    /// 是否启用代理
    pub enabled: bool,
    /// 代理 URL
    pub proxy_url: Option<String>,
}

/// 检测到的代理信息
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DetectedProxy {
    /// 代理 URL
    pub url: String,
    /// 代理类型 (http/socks5)
    pub proxy_type: String,
    /// 端口
    pub port: u16,
}

/// 常见代理端口配置
/// 格式：(端口, 主要类型, 是否同时支持 http 和 socks5)
/// 对于 mixed 端口，会同时返回两种协议供用户选择
const PROXY_PORTS: &[(u16, &str, bool)] = &[
    (7890, "http", true),     // Clash (mixed mode)
    (7891, "socks5", false),  // Clash SOCKS only
    (1080, "socks5", false),  // 通用 SOCKS5
    (8080, "http", false),    // 通用 HTTP
    (8888, "http", false),    // Charles/Fiddler
    (3128, "http", false),    // Squid
    (10808, "socks5", false), // V2Ray SOCKS
    (10809, "http", false),   // V2Ray HTTP
];

/// 扫描本地代理
///
/// 检测常见端口是否有代理服务在运行。
/// 使用异步任务避免阻塞 UI 线程。
#[tauri::command]
pub async fn scan_local_proxies() -> Vec<DetectedProxy> {
    // 使用 spawn_blocking 避免阻塞主线程
    tokio::task::spawn_blocking(|| {
        let mut found = Vec::new();

        for &(port, primary_type, is_mixed) in PROXY_PORTS {
            let addr = SocketAddrV4::new(Ipv4Addr::LOCALHOST, port);
            if TcpStream::connect_timeout(&addr.into(), Duration::from_millis(100)).is_ok() {
                // 添加主要类型
                found.push(DetectedProxy {
                    url: format!("{primary_type}://127.0.0.1:{port}"),
                    proxy_type: primary_type.to_string(),
                    port,
                });
                // 对于 mixed 端口，同时添加另一种协议
                if is_mixed {
                    let alt_type = if primary_type == "http" {
                        "socks5"
                    } else {
                        "http"
                    };
                    found.push(DetectedProxy {
                        url: format!("{alt_type}://127.0.0.1:{port}"),
                        proxy_type: alt_type.to_string(),
                        port,
                    });
                }
            }
        }

        found
    })
    .await
    .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database::Database;
    use crate::proxy::http_client::{apply_proxy, get_current_proxy_url, lock_proxy_env};
    use std::sync::Arc;
    use tokio::sync::{Barrier, Notify};

    #[tokio::test]
    async fn probe_first_success_short_circuits_without_waiting_for_slow_targets() {
        let never = Arc::new(Notify::new());
        let targets = ["https://slow-1", "https://fast", "https://slow-2"];
        let res = tokio::time::timeout(
            Duration::from_secs(1),
            probe_first_success(&targets, |target| {
                let never = Arc::clone(&never);
                async move {
                    if target == "https://fast" {
                        Ok(())
                    } else {
                        never.notified().await;
                        Err(("timed out".to_string(), "timeout"))
                    }
                }
            }),
        )
        .await
        .expect("probe must short-circuit immediately on first success");
        assert_eq!(res, Ok("https://fast"));
    }

    #[tokio::test]
    async fn probe_first_success_runs_all_targets_concurrently() {
        let barrier = Arc::new(Barrier::new(3));
        let targets = ["https://a", "https://b", "https://c"];
        let res = tokio::time::timeout(
            Duration::from_secs(1),
            probe_first_success(&targets, |target| {
                let barrier = Arc::clone(&barrier);
                async move {
                    // 只有 3 个探测真正并发启动才能通过 Barrier
                    barrier.wait().await;
                    match target {
                        "https://a" => Err(("timed out".to_string(), "timeout")),
                        "https://b" => {
                            Err(("407 Proxy Authentication Required".to_string(), "auth"))
                        }
                        _ => Err(("connection refused".to_string(), "connect")),
                    }
                }
            }),
        )
        .await
        .expect("all targets must be probed concurrently");
        assert_eq!(
            res,
            Err(("407 Proxy Authentication Required".to_string(), "auth"))
        );
    }

    #[test]
    fn classify_proxy_error_text_maps_known_failure_classes() {
        assert_eq!(
            classify_proxy_error_text("HTTP 407 Proxy Authentication Required"),
            "auth"
        );
        assert_eq!(
            classify_proxy_error_text("invalid peer certificate: UnknownIssuer"),
            "tls"
        );
        assert_eq!(
            classify_proxy_error_text("dns error: failed to lookup address information"),
            "dns"
        );
        assert_eq!(classify_proxy_error_text("operation timed out"), "timeout");
        assert_eq!(
            classify_proxy_error_text("tcp connect error: connection refused"),
            "connect"
        );
        assert_eq!(
            classify_proxy_error_text("something completely unknown"),
            "all_failed"
        );
        assert!(PROXY_TEST_TARGETS.contains(&"https://sub2api.luchi.cc"));
        assert!(PROXY_TEST_TARGETS.contains(&"https://sub2api.luchikey.cn"));
        assert!(PROXY_TEST_TARGETS.contains(&"https://sub2api.luchikey.com"));
    }

    #[test]
    #[serial_test::serial]
    fn reload_follows_the_database_proxy_including_clearing_it() {
        let _lock = lock_proxy_env();
        let previous = get_current_proxy_url();
        let db = Database::memory().expect("memory db");

        apply_proxy(None).expect("start direct");
        db.set_global_proxy_url(Some("http://127.0.0.1:7890"))
            .expect("store proxy");
        reload_global_proxy_from_db(&db).expect("reload proxy");
        assert_eq!(
            get_current_proxy_url().as_deref(),
            Some("http://127.0.0.1:7890")
        );

        db.set_global_proxy_url(None).expect("clear proxy");
        reload_global_proxy_from_db(&db).expect("reload direct");
        assert_eq!(get_current_proxy_url(), None);

        apply_proxy(Some("http://127.0.0.1:7890")).expect("apply old proxy");
        db.set_global_proxy_url(Some("://bad-proxy"))
            .expect("store invalid proxy");
        assert!(reload_global_proxy_from_db(&db).is_err());
        assert_eq!(get_current_proxy_url(), None);

        apply_proxy(previous.as_deref()).expect("restore proxy");
    }
}
