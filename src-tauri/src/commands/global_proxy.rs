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
        persist_and_apply_global_proxy(&state.db, stored.as_deref())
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

fn persist_and_apply_global_proxy(db: &Database, stored: Option<&str>) -> Result<(), String> {
    persist_and_apply_global_proxy_with(db, stored, http_client::apply_proxy)
}

fn persist_and_apply_global_proxy_with(
    db: &Database,
    stored: Option<&str>,
    apply_fn: impl FnOnce(Option<&str>) -> Result<(), String>,
) -> Result<(), String> {
    let _update = PROXY_UPDATE
        .lock()
        .map_err(|_| "Failed to lock global proxy update".to_string())?;
    let prev = db.get_global_proxy_url().map_err(|e| e.to_string())?;
    db.set_global_proxy_url(stored).map_err(|e| e.to_string())?;
    if let Err(err) = apply_fn(stored) {
        if let Err(rollback_err) = db.set_global_proxy_url(prev.as_deref()) {
            log::error!(
                "[GlobalProxy] Failed to roll back global proxy URL after apply_proxy error: {rollback_err}"
            );
        }
        return Err(err);
    }
    Ok(())
}

/// 启动阶段在 `PROXY_UPDATE` 锁保护下从数据库初始化全局 HTTP 客户端。
///
/// 将「读取 DB 代理配置 → `http_client::init` → 无效配置清库 → 直连回退」整个过程
/// 纳入 `PROXY_UPDATE` 临界区，确保后台启动任务永远不会与并发 `set_global_proxy_url`
/// 竞态、用启动前快照覆盖新代理，或在失败回退时误清用户刚保存的有效代理。
pub fn init_global_proxy_from_db(db: &Database) {
    init_global_proxy_from_db_with_hook(db, || {});
}

fn init_global_proxy_from_db_with_hook(db: &Database, before_init: impl FnOnce()) {
    let _update = PROXY_UPDATE.lock().unwrap_or_else(|e| e.into_inner());
    before_init();
    let proxy_url = db.get_global_proxy_url().ok().flatten();
    if http_client::is_initialized_for(proxy_url.as_deref()) {
        return;
    }
    if let Err(e) = http_client::init(proxy_url.as_deref()) {
        log::error!("[GlobalProxy] [GP-005] Failed to initialize with saved config: {e}");

        // 清除无效的代理配置（仍持有 PROXY_UPDATE，避免误清并发写入的有效代理）
        if proxy_url.is_some() {
            log::warn!("[GlobalProxy] [GP-006] Clearing invalid proxy config from database");
            if let Err(clear_err) = db.set_global_proxy_url(None) {
                log::error!("[GlobalProxy] [GP-007] Failed to clear invalid config: {clear_err}");
            }
        }

        // 使用直连模式重新初始化
        if let Err(fallback_err) = http_client::init(None) {
            log::error!(
                "[GlobalProxy] [GP-008] Failed to initialize direct connection: {fallback_err}"
            );
        }
    }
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

/// 代理探测目标：优先包含全部 5 个中转站镜像域名（含 `luchikeyai.com` 与 `app.luchikey.org`），
/// 再附公共端点，全部并发发起、首个成功即返回。
const PROXY_TEST_TARGETS: &[&str] = &[
    crate::edition::HOME_URL,
    crate::edition::HOME_CC_URL,
    crate::edition::HOME_ORG_URL,
    crate::edition::HOME_CN_URL,
    crate::edition::HOME_FALLBACK_URL,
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

    // 构建带代理的临时客户端（复用 http_client 的 socks5h 远程 DNS 语义，同时禁用自动重定向避免凭据跨跳）
    let client = http_client::build_client_from(
        reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(PROXY_TEST_TIMEOUT_SECS))
            .connect_timeout(Duration::from_secs(PROXY_TEST_TIMEOUT_SECS)),
        Some(trimmed),
    )?;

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
        for home_url in crate::edition::HOME_URLS {
            assert!(
                PROXY_TEST_TARGETS.contains(home_url),
                "PROXY_TEST_TARGETS missing LuchiKey mirror {home_url}"
            );
        }
        assert!(PROXY_TEST_TARGETS.contains(&"https://luchikeyai.com"));
        assert!(PROXY_TEST_TARGETS.contains(&"https://app.luchikey.org"));
    }

    #[tokio::test]
    async fn test_proxy_url_uses_shared_scheme_validation() {
        let error = super::test_proxy_url("ftp://user:secret@127.0.0.1:7897".to_string())
            .await
            .expect_err("unsupported scheme should be rejected");
        assert!(error.contains("Invalid proxy scheme"), "{error}");
        assert!(
            !error.contains("secret"),
            "credentials should be masked: {error}"
        );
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

    #[test]
    #[serial_test::serial]
    fn startup_init_holds_proxy_update_lock_and_never_wipes_concurrent_set_global_proxy() {
        let _lock = lock_proxy_env();
        let previous = get_current_proxy_url();
        let db = Arc::new(Database::memory().expect("memory db"));

        // Scenario 1: Startup holds PROXY_UPDATE while processing an invalid saved proxy URL;
        // a concurrent set_global_proxy_url must wait until invalid-URL DB-clear + direct fallback
        // finishes, then persist and apply the new valid URL without being wiped.
        db.set_global_proxy_url(Some("://invalid-proxy"))
            .expect("seed invalid proxy");
        apply_proxy(None).expect("start direct");

        let entered_lock = Arc::new(std::sync::Barrier::new(2));
        let entered_for_startup = Arc::clone(&entered_lock);
        let db_for_startup = Arc::clone(&db);
        let startup_handle = std::thread::spawn(move || {
            init_global_proxy_from_db_with_hook(&db_for_startup, || {
                entered_for_startup.wait();
                // Hold PROXY_UPDATE briefly so the concurrent writer definitely contends on it.
                std::thread::sleep(Duration::from_millis(50));
            });
        });

        entered_lock.wait();
        let db_for_writer = Arc::clone(&db);
        let writer_handle = std::thread::spawn(move || {
            persist_and_apply_global_proxy(&db_for_writer, Some("http://127.0.0.1:17890"))
        });

        startup_handle.join().expect("startup thread");
        writer_handle
            .join()
            .expect("writer thread")
            .expect("concurrent set_global_proxy must succeed");

        assert_eq!(
            db.get_global_proxy_url().expect("read db").as_deref(),
            Some("http://127.0.0.1:17890"),
            "startup invalid-URL clear must never wipe concurrent set_global_proxy_url"
        );
        assert_eq!(
            get_current_proxy_url().as_deref(),
            Some("http://127.0.0.1:17890"),
            "runtime proxy must match persisted DB proxy after startup + concurrent update"
        );

        // Scenario 2: Writer wins PROXY_UPDATE before startup begins; startup re-reads DB under
        // lock and observes the new valid proxy rather than clobbering or clearing it.
        let db2 = Arc::new(Database::memory().expect("memory db 2"));
        db2.set_global_proxy_url(Some("://stale-invalid"))
            .expect("seed stale invalid");
        persist_and_apply_global_proxy(&db2, Some("http://127.0.0.1:17891"))
            .expect("writer updates before startup");
        init_global_proxy_from_db(&db2);
        assert_eq!(
            db2.get_global_proxy_url().expect("read db2").as_deref(),
            Some("http://127.0.0.1:17891")
        );
        assert_eq!(
            get_current_proxy_url().as_deref(),
            Some("http://127.0.0.1:17891")
        );

        apply_proxy(previous.as_deref()).expect("restore proxy");
    }

    #[test]
    #[serial_test::serial]
    fn persist_and_apply_rolls_back_db_when_apply_proxy_fails() {
        let db = Database::memory().expect("memory db");
        db.set_global_proxy_url(Some("http://127.0.0.1:7890"))
            .expect("seed previous proxy");

        let err = persist_and_apply_global_proxy_with(&db, Some("http://127.0.0.1:8888"), |_| {
            Err("simulated runtime client rebuild failure".to_string())
        })
        .expect_err("apply failure must surface");
        assert!(err.contains("simulated runtime client rebuild failure"));
        assert_eq!(
            db.get_global_proxy_url().expect("read db").as_deref(),
            Some("http://127.0.0.1:7890"),
            "DB must be rolled back to previous proxy on apply_proxy failure"
        );
    }
}
