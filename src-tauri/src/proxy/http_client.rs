//! 全局 HTTP 客户端模块
//!
//! 提供支持全局代理配置的 HTTP 客户端。
//! 所有需要发送 HTTP 请求的模块都应使用此模块提供的客户端。

use hyper_util::client::proxy::matcher::Matcher;
use reqwest::Client;
use std::collections::HashMap;
use std::env;
use std::net::IpAddr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock, RwLock};
use std::time::{Duration, Instant};

const SYSTEM_PROXY_SNAPSHOT_TTL: Duration = Duration::from_secs(5);
const NO_REDIRECT_BY_PROXY_MAX_ENTRIES: usize = 8;
const PREWARM_TIMEOUT: Duration = Duration::from_secs(3);
const PREWARM_COOLDOWN: Duration = Duration::from_secs(15);
const PREWARM_MAX_ORIGINS: usize = 16;
const MIRROR_RACE_STAGGER: Duration = Duration::from_millis(100);
const MIRROR_RACE_TIMEOUT: Duration = Duration::from_secs(3);
const MIRROR_RACE_COOLDOWN: Duration = Duration::from_secs(15);
const FAILOVER_MIRROR_RACE_COOLDOWN: Duration = Duration::from_secs(4);
const NETWORK_CHANGE_REFRESH_COOLDOWN: Duration = Duration::from_millis(500);
const TLS_SESSION_CACHE_CAPACITY: usize = 512;

static MIRROR_RACE_STATE: OnceLock<Mutex<HashMap<String, Instant>>> = OnceLock::new();
static FAILOVER_MIRROR_RACE_STATE: OnceLock<Mutex<HashMap<String, Instant>>> = OnceLock::new();
static NETWORK_EPOCH: OnceLock<tokio::sync::watch::Sender<u64>> = OnceLock::new();

#[derive(Default)]
struct NetworkRefreshState {
    last_run: Option<Instant>,
    scheduled: bool,
    pending: bool,
    pending_app: Option<tauri::AppHandle>,
}

static NETWORK_REFRESH_STATE: Mutex<NetworkRefreshState> = Mutex::new(NetworkRefreshState {
    last_run: None,
    scheduled: false,
    pending: false,
    pending_app: None,
});

fn mirror_race_state() -> &'static Mutex<HashMap<String, Instant>> {
    MIRROR_RACE_STATE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn failover_mirror_race_state() -> &'static Mutex<HashMap<String, Instant>> {
    FAILOVER_MIRROR_RACE_STATE.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Clear all mirror health-race cooldown entries (prewarm + WS/HTTP failover) so a
/// fresh proxy or network switch immediately allows racing without waiting out old cooldowns.
pub(crate) fn clear_mirror_race_state() {
    if let Ok(mut guard) = mirror_race_state().lock() {
        guard.clear();
    }
    if let Ok(mut guard) = failover_mirror_race_state().lock() {
        guard.clear();
    }
}

fn network_epoch_sender() -> &'static tokio::sync::watch::Sender<u64> {
    NETWORK_EPOCH.get_or_init(|| {
        let (tx, _rx) = tokio::sync::watch::channel(0u64);
        tx
    })
}

/// Subscribe to process-wide network/proxy/wake epoch changes so long-lived WebSocket
/// tunnels can immediately close idle sockets or probe in-flight turns.
pub(crate) fn subscribe_network_epoch() -> tokio::sync::watch::Receiver<u64> {
    network_epoch_sender().subscribe()
}

pub(crate) fn bump_network_epoch() -> u64 {
    let tx = network_epoch_sender();
    let mut next = 0u64;
    tx.send_modify(|epoch| {
        *epoch = epoch.wrapping_add(1);
        next = *epoch;
    });
    next
}

fn clear_direct_no_redirect_client() {
    if let Ok(mut state) = PROXY_STATE.write() {
        state.direct_no_redirect = None;
    }
}

fn execute_network_change_refresh_sync(app_handle: Option<tauri::AppHandle>) {
    // Reset domain health, relay-account fallback, mirror-race cooldowns, and cached direct
    // client BEFORE rebuilding pools & re-prewarming so re-prewarm starts from a clean slate.
    super::forwarder::reset_luchikey_domain_health();
    if let Some(ref app) = app_handle {
        use tauri::Manager;
        if let Some(state) = app.try_state::<crate::commands::RelayAccountState>() {
            state.reset_fallback();
        }
    }
    clear_mirror_race_state();
    clear_direct_no_redirect_client();
    clear_provider_client_caches();

    refresh_system_proxy();

    if let Some(ref app) = app_handle {
        use tauri::{Emitter, Manager};
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.emit("luchikey://system-resumed", ());
        } else {
            let _ = app.emit("luchikey://system-resumed", ());
        }
    }
}

/// Debounced network/wake self-healing entrypoint shared across Windows (`WM_POWERBROADCAST` +
/// `NotifyIpInterfaceChange`), macOS (`NSWorkspaceDidWakeNotification` + wake watchdog), and
/// Linux (wake watchdog).
///
/// Non-blocking: executes immediately on the async runtime when idle and coalesces bursts
/// within [`NETWORK_CHANGE_REFRESH_COOLDOWN`] into at most one trailing refresh.
pub(crate) fn trigger_network_change_refresh(app_handle: Option<tauri::AppHandle>) {
    let should_spawn = {
        let mut state = NETWORK_REFRESH_STATE
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        state.pending = true;
        if app_handle.is_some() {
            state.pending_app = app_handle;
        }
        if state.scheduled {
            false
        } else {
            state.scheduled = true;
            true
        }
    };
    if !should_spawn {
        return;
    }

    let runner = async move {
        loop {
            let wait = {
                let state = NETWORK_REFRESH_STATE
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner);
                state
                    .last_run
                    .map(|last| NETWORK_CHANGE_REFRESH_COOLDOWN.saturating_sub(last.elapsed()))
                    .unwrap_or(Duration::ZERO)
            };
            if !wait.is_zero() {
                tokio::time::sleep(wait).await;
            }
            let app = {
                let mut state = NETWORK_REFRESH_STATE
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner);
                if !std::mem::take(&mut state.pending) {
                    state.scheduled = false;
                    return;
                }
                state.last_run = Some(Instant::now());
                state.pending_app.take()
            };
            let _ = tokio::task::spawn_blocking(move || {
                execute_network_change_refresh_sync(app);
            })
            .await;
        }
    };

    if let Ok(handle) = tokio::runtime::Handle::try_current() {
        handle.spawn(runner);
    } else {
        tauri::async_runtime::spawn(runner);
    }
}

/// Process-wide TLS 1.3 session-resumption cache shared across HTTP/2 pooled clients,
/// hyper raw clients, and WebSocket connectors so cold WS dials resume H2 TLS tickets.
pub(crate) fn shared_tls_session_store() -> Arc<rustls::client::ClientSessionMemoryCache> {
    static STORE: OnceLock<Arc<rustls::client::ClientSessionMemoryCache>> = OnceLock::new();
    Arc::clone(STORE.get_or_init(|| {
        Arc::new(rustls::client::ClientSessionMemoryCache::new(
            TLS_SESSION_CACHE_CAPACITY,
        ))
    }))
}

/// Pure wake-from-sleep detector comparing wall-clock elapsed time against monotonic
/// elapsed time. Returns `true` when the system clock jumped ahead of monotonic time
/// by at least `threshold` (indicating suspend/resume on macOS/Linux).
#[allow(dead_code)]
pub(crate) fn detect_wake_jump(
    wall_elapsed: Option<Duration>,
    mono_elapsed: Duration,
    threshold: Duration,
) -> bool {
    let Some(wall) = wall_elapsed else {
        return false;
    };
    wall.saturating_sub(mono_elapsed) >= threshold
}

/// Lightweight cross-platform wake/resume and proxy-change fallback watchdog for macOS & Linux
/// (Windows uses `WM_POWERBROADCAST` + `NotifyIpInterfaceChange` in `tray_compat.rs`).
#[cfg(not(windows))]
pub(crate) fn spawn_wake_refresh_watchdog(app_handle: tauri::AppHandle) {
    #[cfg(target_os = "macos")]
    const POLL_INTERVAL: Duration = Duration::from_secs(8);
    #[cfg(not(target_os = "macos"))]
    const POLL_INTERVAL: Duration = Duration::from_secs(5);
    const WAKE_JUMP_THRESHOLD: Duration = Duration::from_secs(15);

    tauri::async_runtime::spawn(async move {
        let mut last_wall = std::time::SystemTime::now();
        let mut last_mono = Instant::now();
        loop {
            tokio::time::sleep(POLL_INTERVAL).await;
            let now_wall = std::time::SystemTime::now();
            let now_mono = Instant::now();
            let wall_elapsed = now_wall.duration_since(last_wall).ok();
            let mono_elapsed = now_mono.saturating_duration_since(last_mono);
            last_wall = now_wall;
            last_mono = now_mono;
            let woke = detect_wake_jump(wall_elapsed, mono_elapsed, WAKE_JUMP_THRESHOLD);
            if woke {
                log::info!(
                    "[HttpClient] Detected system resume (wall={}ms mono={}ms); triggering debounced refresh",
                    wall_elapsed.map(|d| d.as_millis()).unwrap_or(0),
                    mono_elapsed.as_millis()
                );
                trigger_network_change_refresh(Some(app_handle.clone()));
            }

            // Linux only reads immutable process env vars for system proxy, so skip
            // periodic `spawn_blocking` proxy polling there. On macOS, `NSWorkspaceDidWakeNotification`
            // handles instant wake; poll SCDynamicStore every 8s and update `SYSTEM_SNAPSHOT_CACHE`
            // in-place (never setting it to `None`) so hot requests stay on the warm fast path.
            #[cfg(target_os = "macos")]
            if !woke {
                let following_system_proxy = PROXY_STATE
                    .read()
                    .map(|s| s.proxy_url.is_none() && s.client.is_some())
                    .unwrap_or(false);
                if following_system_proxy {
                    let changed =
                        tokio::task::spawn_blocking(refresh_if_system_proxy_changed_in_place)
                            .await
                            .unwrap_or(false);
                    if changed {
                        reprewarm_remembered_luchikey_origins();
                    }
                }
            }
        }
    });
}

/// Runs a staggered read-only `HEAD /health` Happy-Eyeballs race across LuchiKey
/// mirror domains (optionally excluding `exclude_domain`). When `commit_winner` is `true`,
/// commits the fastest healthy winner to `health`; pass `false` for cold WebSocket races so
/// only a real 101 handshake commits the winning mirror without advancing `epoch` prematurely.
/// Cancels remaining in-flight probes immediately once a winner responds. Strictly read-only (zero billing).
#[allow(clippy::too_many_arguments)]
pub(crate) async fn race_luchikey_mirrors_health_excluding_with<F, Fut>(
    health: &super::forwarder::LuchiKeyDomainHealth,
    family_key: &str,
    configured_idx: usize,
    exclude_domain: Option<usize>,
    commit_winner: bool,
    stagger: Duration,
    attempt_timeout: Duration,
    probe: F,
) -> Option<usize>
where
    F: Fn(String, usize, Duration) -> Fut + Send + Sync + Clone + 'static,
    Fut: std::future::Future<Output = bool> + Send + 'static,
{
    let plan = health.plan_order_at(family_key, configured_idx, Instant::now());
    let targets: Vec<usize> = plan
        .order
        .iter()
        .copied()
        .filter(|idx| Some(*idx) != exclude_domain)
        .collect();
    if targets.is_empty() {
        return None;
    }
    if targets.len() == 1 && exclude_domain.is_none() {
        return targets.first().copied();
    }
    let mut set = tokio::task::JoinSet::new();
    for (pos, domain_idx) in targets.into_iter().enumerate() {
        let host =
            super::request_compression::luchikey_gateway_host_for_domain(family_key, domain_idx);
        let delay = stagger.saturating_mul(pos as u32);
        let probe = probe.clone();
        set.spawn(async move {
            if !delay.is_zero() {
                tokio::time::sleep(delay).await;
            }
            let ok =
                tokio::time::timeout(attempt_timeout, probe(host, domain_idx, attempt_timeout))
                    .await
                    .unwrap_or(false);
            (domain_idx, ok)
        });
    }

    while let Some(res) = set.join_next().await {
        if let Ok((winner_idx, true)) = res {
            set.abort_all();
            if commit_winner {
                health.commit_healthy_at(
                    family_key,
                    configured_idx,
                    plan.start_epoch,
                    winner_idx,
                    Instant::now(),
                );
            }
            return Some(winner_idx);
        }
    }
    None
}

/// Runs a staggered read-only `HEAD /health` Happy-Eyeballs race across all 5 LuchiKey
/// mirror domains and commits the fastest healthy winner to `health`. Cancels remaining
/// in-flight probes immediately once a winner responds. Strictly read-only (zero billing).
#[cfg(test)]
pub(crate) async fn race_luchikey_mirrors_health_with<F, Fut>(
    health: &super::forwarder::LuchiKeyDomainHealth,
    family_key: &str,
    configured_idx: usize,
    stagger: Duration,
    attempt_timeout: Duration,
    probe: F,
) -> Option<usize>
where
    F: Fn(String, usize, Duration) -> Fut + Send + Sync + Clone + 'static,
    Fut: std::future::Future<Output = bool> + Send + 'static,
{
    race_luchikey_mirrors_health_excluding_with(
        health,
        family_key,
        configured_idx,
        None,
        true,
        stagger,
        attempt_timeout,
        probe,
    )
    .await
}

fn try_claim_race_slot_in(
    state: &Mutex<HashMap<String, Instant>>,
    key: &str,
    cooldown: Duration,
    force: bool,
) -> bool {
    let now = Instant::now();
    let mut guard = state
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    if !force {
        if let Some(last) = guard.get(key) {
            if now.saturating_duration_since(*last) < cooldown {
                return false;
            }
        }
    }
    if !guard.contains_key(key) && guard.len() >= PREWARM_MAX_ORIGINS {
        guard.clear();
    }
    guard.insert(key.to_string(), now);
    true
}

fn try_claim_mirror_race_slot(family_key: &str, force: bool) -> bool {
    try_claim_race_slot_in(mirror_race_state(), family_key, MIRROR_RACE_COOLDOWN, force)
}

fn try_claim_failover_mirror_race_slot(slot_key: &str) -> bool {
    try_claim_race_slot_in(
        failover_mirror_race_state(),
        slot_key,
        FAILOVER_MIRROR_RACE_COOLDOWN,
        false,
    )
}

async fn run_mirror_head_race(
    family: &str,
    configured_idx: usize,
    exclude_domain: Option<usize>,
    commit_winner: bool,
    max_timeout: Duration,
) -> Option<usize> {
    let attempt_timeout = MIRROR_RACE_TIMEOUT.min(max_timeout);
    if attempt_timeout.is_zero() {
        return None;
    }
    let winner = race_luchikey_mirrors_health_excluding_with(
        super::forwarder::global_luchikey_domain_health(),
        family,
        configured_idx,
        exclude_domain,
        commit_winner,
        MIRROR_RACE_STAGGER,
        attempt_timeout,
        |host, _idx, timeout| async move {
            let target = format!("https://{host}/health");
            let Ok((_, Some(client))) = forwarder_route_for_url_with_connect_async(
                &target,
                UploadPool::Regular,
                true,
                |_| true,
            )
            .await
            else {
                return false;
            };
            match client.head(&target).timeout(timeout).send().await {
                Ok(resp) => super::forwarder::is_luchikey_sticky_healthy_response(
                    resp.status(),
                    resp.headers(),
                ),
                Err(_) => false,
            }
        },
    )
    .await;
    if let Some(domain_idx) = winner {
        let winner_host =
            super::request_compression::luchikey_gateway_host_for_domain(family, domain_idx);
        log::debug!("[HttpClient] Mirror health race winner: {winner_host}");
        // Keep `forwarder_fast_large_upload` warm on the winning mirror (matches `send.rs` `use_fast_connect = true`).
        let winner_url = format!("https://{winner_host}/health");
        if let Ok(handle) = tokio::runtime::Handle::try_current() {
            handle.spawn(async move {
                prewarm_pool(&winner_url, UploadPool::Large, true).await;
            });
        }
    }
    winner
}

/// Awaited read-only `HEAD /health` race excluding a just-failed mirror domain (used by
/// cold WebSocket handshakes with `commit_winner = false` and HTTP Attempt 0 failover with
/// `commit_winner = true`). Uses an independent 4s debounce (`FAILOVER_MIRROR_RACE_COOLDOWN`)
/// separate from background prewarm's 15s cooldown.
pub(crate) async fn race_luchikey_mirrors_health_excluding_await(
    family_key: &str,
    configured_idx: usize,
    exclude_domain: usize,
    commit_winner: bool,
    max_timeout: Duration,
) -> Option<usize> {
    let slot_key = if commit_winner {
        format!("http:{family_key}")
    } else {
        format!("ws:{family_key}")
    };
    if max_timeout.is_zero() || !try_claim_failover_mirror_race_slot(&slot_key) {
        return None;
    }
    run_mirror_head_race(
        family_key,
        configured_idx,
        Some(exclude_domain),
        commit_winner,
        max_timeout,
    )
    .await
}

/// Fire-and-forget staggered `HEAD /health` race across all 5 LuchiKey domains to pick the
/// fastest healthy mirror without waiting on serial connect timeouts. Immediately warms the
/// winner's `UploadPool::Large` (`fast_connect = true`) pool to match `send.rs`.
#[allow(dead_code)]
pub(crate) fn race_luchikey_mirrors_health(family_key: &str, configured_idx: usize) -> bool {
    race_luchikey_mirrors_health_inner(family_key, configured_idx, false)
}

fn race_luchikey_mirrors_health_inner(
    family_key: &str,
    configured_idx: usize,
    force: bool,
) -> bool {
    let Ok(handle) = tokio::runtime::Handle::try_current() else {
        return false;
    };
    if !try_claim_mirror_race_slot(family_key, force) {
        return false;
    }
    let family = family_key.to_string();
    handle.spawn(async move {
        let _ =
            run_mirror_head_race(&family, configured_idx, None, true, MIRROR_RACE_TIMEOUT).await;
    });
    true
}

fn should_use_fast_connect_for_prewarm(url: &str) -> bool {
    url::Url::parse(url)
        .ok()
        .and_then(|u| u.host_str().map(str::to_string))
        .is_some_and(|host| super::request_compression::is_luchikey_gateway_host(&host))
}

struct PrewarmState {
    origins: HashMap<String, Option<Instant>>,
}

static PREWARM_STATE: OnceLock<Mutex<PrewarmState>> = OnceLock::new();

fn prewarm_state() -> &'static Mutex<PrewarmState> {
    PREWARM_STATE.get_or_init(|| {
        Mutex::new(PrewarmState {
            origins: HashMap::new(),
        })
    })
}

fn reset_prewarm_cooldowns() {
    if let Ok(mut guard) = prewarm_state().lock() {
        for ts in guard.origins.values_mut() {
            *ts = None;
        }
    }
}

/// Normalize a LuchiKey gateway base URL into a read-only `https://<host>/health`
/// pre-warming endpoint. Returns `None` for non-HTTPS or non-LuchiKey hosts.
pub(crate) fn luchikey_prewarm_health_url(base_url: &str) -> Option<String> {
    let parsed = url::Url::parse(base_url.trim()).ok()?;
    if !parsed.scheme().eq_ignore_ascii_case("https") {
        return None;
    }
    let host = parsed.host_str()?;
    if !super::request_compression::is_luchikey_gateway_host(host) {
        return None;
    }
    let normalized_host = super::forwarder::global_luchikey_domain_health()
        .preferred_host_for_host(host)
        .unwrap_or_else(|| host.trim_end_matches('.').to_ascii_lowercase());
    match parsed.port() {
        Some(port) if port != 443 => Some(format!("https://{normalized_host}:{port}/health")),
        _ => Some(format!("https://{normalized_host}/health")),
    }
}

/// Fire-and-forget TLS + HTTP/2 connection pre-warming for an active LuchiKey
/// upstream origin using `HEAD /health` on the forwarder's pooled client.
/// Never blocks the caller and never hits paid inference endpoints.
pub(crate) fn prewarm_luchikey_origin_url(base_url: &str) -> bool {
    let Some(health_url) = luchikey_prewarm_health_url(base_url) else {
        return false;
    };
    prewarm_health_url(&health_url, false)
}

/// Like [`prewarm_luchikey_origin_url`], bypassing the 15s cooldown (used on manual mirror
/// switches so the freshly chosen mirror warms up immediately).
pub(crate) fn prewarm_luchikey_origin_url_force(base_url: &str) -> bool {
    let Some(health_url) = luchikey_prewarm_health_url(base_url) else {
        return false;
    };
    prewarm_health_url(&health_url, true)
}

/// Evict stale idle pooled connections from previous LuchiKey mirrors and asynchronously
/// warm up the newly selected mirror origin (`M3-12`).
pub(crate) fn refresh_pools_for_luchikey_mirror_switch(
    old_host: Option<&str>,
    new_origin: Option<&str>,
) -> usize {
    let new_host = new_origin
        .and_then(|raw| url::Url::parse(raw.trim()).ok())
        .and_then(|parsed| parsed.host_str().map(str::to_string));

    let pool = super::upstream_pool::UpstreamPool::global();
    let mut evicted = 0usize;
    if let Some(prev) = old_host {
        if new_host
            .as_deref()
            .is_none_or(|next| !prev.eq_ignore_ascii_case(next))
        {
            evicted = evicted.saturating_add(pool.evict_host(prev));
        }
    }
    evicted = evicted.saturating_add(pool.evict_luchikey_hosts_except(new_host.as_deref()));

    if let Some(origin) = new_origin {
        prewarm_luchikey_origin_url_force(origin);
    }
    evicted
}

fn prewarm_health_url(health_url: &str, force: bool) -> bool {
    let Ok(handle) = tokio::runtime::Handle::try_current() else {
        return false;
    };
    let now = Instant::now();
    {
        let mut guard = prewarm_state()
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if !force {
            if let Some(Some(last)) = guard.origins.get(health_url) {
                if now.saturating_duration_since(*last) < PREWARM_COOLDOWN {
                    return false;
                }
            }
        }
        if !guard.origins.contains_key(health_url) && guard.origins.len() >= PREWARM_MAX_ORIGINS {
            if let Some(oldest_key) = guard
                .origins
                .iter()
                .min_by_key(|(_, ts)| *ts)
                .map(|(k, _)| k.clone())
            {
                guard.origins.remove(&oldest_key);
            }
        }
        guard.origins.insert(health_url.to_string(), Some(now));
    }

    // For standard LuchiKey gateway origins (when NOT user-pinned to a specific mirror),
    // let the staggered HEAD /health race pick the fastest healthy mirror and warm both
    // `Regular` and `Large` `fast_connect = true` pools (matching `send.rs` `use_fast_connect = true`).
    // User-pinned mirrors stay on the single pinned domain via `prewarm_pool` below.
    if let Some((family_key, configured_idx)) = url::Url::parse(health_url)
        .ok()
        .filter(|u| u.port().is_none_or(|p| p == 443))
        .and_then(|u| {
            u.host_str()
                .and_then(super::request_compression::luchikey_gateway_family_and_domain)
        })
    {
        if !super::forwarder::global_luchikey_domain_health().is_pinned_for_family(&family_key) {
            return race_luchikey_mirrors_health_inner(&family_key, configured_idx, force);
        }
    }

    let fast_connect = should_use_fast_connect_for_prewarm(health_url);
    let target = health_url.to_string();
    handle.spawn(async move {
        // Loopback upstreams share one direct client, so there is only one pool to warm.
        let large = (!is_loopback_url(&target)).then_some(UploadPool::Large);
        let warm_ups = std::iter::once(UploadPool::Regular)
            .chain(large)
            .map(|pool| prewarm_pool(&target, pool, fast_connect));
        futures::future::join_all(warm_ups).await;
    });
    true
}

async fn prewarm_pool(target: &str, pool: UploadPool, fast_connect: bool) {
    let Ok((_, Some(client))) =
        forwarder_route_for_url_with_connect_async(target, pool, fast_connect, |_| true).await
    else {
        return;
    };
    match client.head(target).timeout(PREWARM_TIMEOUT).send().await {
        Ok(resp) => {
            log::debug!(
                "[HttpClient] Pre-warmed upstream connection: {} ({pool:?}, HTTP {}, {:?})",
                mask_url(target),
                resp.status().as_u16(),
                resp.version()
            );
        }
        Err(err) => {
            log::debug!(
                "[HttpClient] Pre-warm skipped for {} ({pool:?}): {}",
                mask_url(target),
                err
            );
        }
    }
}

fn resolved_reprewarm_luchikey_origins(
    remembered: impl IntoIterator<Item = String>,
) -> Vec<String> {
    let mut seen = std::collections::HashSet::new();
    remembered
        .into_iter()
        .filter_map(|url| luchikey_prewarm_health_url(&url))
        .filter(|preferred| seen.insert(preferred.clone()))
        .collect()
}

fn reprewarm_remembered_luchikey_origins() {
    let remembered: Vec<String> = {
        let Ok(mut guard) = prewarm_state().lock() else {
            return;
        };
        for ts in guard.origins.values_mut() {
            *ts = None;
        }
        guard.origins.keys().cloned().collect()
    };
    let origins = resolved_reprewarm_luchikey_origins(remembered);
    if let Ok(mut guard) = prewarm_state().lock() {
        guard
            .origins
            .retain(|url, _| luchikey_prewarm_health_url(url).is_none());
        for url in &origins {
            guard.origins.entry(url.clone()).or_insert(None);
        }
    }
    for health_url in origins {
        prewarm_health_url(&health_url, true);
    }
}

/// 全局代理 URL、主客户端和辅助客户端缓存共享同一把锁。
struct ProxyHttpState {
    proxy_url: Option<String>,
    system_snapshot: Option<SystemProxySnapshot>,
    client: Option<Client>,
    forwarder_no_redirect: Option<Client>,
    forwarder_large_upload: Option<Client>,
    forwarder_fast_no_redirect: Option<Client>,
    forwarder_fast_large_upload: Option<Client>,
    direct_no_redirect: Option<Client>,
    generation: u64,
    no_redirect: Option<Client>,
    no_redirect_by_proxy: Option<HashMap<Option<String>, Client>>,
    https_only: Option<Client>,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
struct MacOsSystemProxySnapshot {
    http_proxy: Option<String>,
    https_proxy: Option<String>,
    socks_proxy: Option<String>,
    pac_url: Option<String>,
    exceptions: Vec<String>,
    exclude_simple_hostnames: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct SystemProxySnapshot {
    env_http: Option<String>,
    env_https: Option<String>,
    env_all: Option<String>,
    env_no_proxy: Option<String>,
    win_proxy_enable: Option<u32>,
    win_proxy_server: Option<String>,
    win_proxy_override: Option<String>,
    macos_proxy: Option<MacOsSystemProxySnapshot>,
}

static SYSTEM_SNAPSHOT_CACHE: RwLock<Option<(Instant, SystemProxySnapshot)>> = RwLock::new(None);
static SYSTEM_PROXY_REFRESH_INFLIGHT: AtomicBool = AtomicBool::new(false);

struct SystemProxyRefreshGuard;

impl Drop for SystemProxyRefreshGuard {
    fn drop(&mut self) {
        SYSTEM_PROXY_REFRESH_INFLIGHT.store(false, Ordering::Release);
    }
}

fn trigger_background_system_proxy_refresh(handle: &tokio::runtime::Handle) {
    if SYSTEM_PROXY_REFRESH_INFLIGHT
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_err()
    {
        return;
    }
    handle.spawn_blocking(|| {
        let _guard = SystemProxyRefreshGuard;
        let _ = refresh_if_system_proxy_changed();
    });
}

/// Non-blocking hot-path wrapper around [`refresh_if_system_proxy_changed`]:
/// when warm and running inside Tokio, stale TTL refreshes are offloaded to a single
/// deduplicated `spawn_blocking` task so Tokio workers never block on OS proxy queries
/// or rustls client rebuilds. Cold start / post-invalidation / non-Tokio callers run sync.
fn refresh_or_schedule_system_proxy_check() {
    let has_client = {
        let Ok(state) = PROXY_STATE.read() else {
            return;
        };
        if state.proxy_url.is_some() {
            return;
        }
        state.client.is_some()
    };

    if let Ok(cache) = SYSTEM_SNAPSHOT_CACHE.read() {
        if let Some((captured_at, _)) = *cache {
            if captured_at.elapsed() < SYSTEM_PROXY_SNAPSHOT_TTL {
                if has_client {
                    return;
                }
            } else if has_client {
                if let Ok(handle) = tokio::runtime::Handle::try_current() {
                    trigger_background_system_proxy_refresh(&handle);
                    return;
                }
            }
        }
    }

    let _ = refresh_if_system_proxy_changed();
}

impl SystemProxySnapshot {
    #[cfg(any(target_os = "windows", target_os = "macos"))]
    fn capture_cached_nonblocking() -> Self {
        if let Ok(cache) = SYSTEM_SNAPSHOT_CACHE.read() {
            if let Some((captured_at, ref snap)) = *cache {
                if captured_at.elapsed() < SYSTEM_PROXY_SNAPSHOT_TTL {
                    return snap.clone();
                }
                if let Ok(handle) = tokio::runtime::Handle::try_current() {
                    trigger_background_system_proxy_refresh(&handle);
                    return snap.clone();
                }
            }
        }
        Self::capture_cached()
    }

    fn capture_cached() -> Self {
        if let Ok(cache) = SYSTEM_SNAPSHOT_CACHE.read() {
            if let Some((captured_at, ref snap)) = *cache {
                if captured_at.elapsed() < SYSTEM_PROXY_SNAPSHOT_TTL {
                    return snap.clone();
                }
            }
        }
        let fresh = Self::capture();
        if let Ok(mut cache) = SYSTEM_SNAPSHOT_CACHE.write() {
            *cache = Some((Instant::now(), fresh.clone()));
        }
        fresh
    }

    /// Force-captures a fresh system proxy snapshot outside the cache lock and replaces
    /// `SYSTEM_SNAPSHOT_CACHE` in-place (never clearing it to `None`), so concurrent hot-path
    /// lookups in [`forwarder_route_for_url_with_connect_async`] remain on the warm fast path.
    #[cfg(any(target_os = "macos", test))]
    fn capture_fresh_in_place() -> Self {
        let fresh = Self::capture();
        if let Ok(mut cache) = SYSTEM_SNAPSHOT_CACHE.write() {
            *cache = Some((Instant::now(), fresh.clone()));
        }
        fresh
    }

    fn capture() -> Self {
        let env_non_empty = |k: &str| {
            env::var(k)
                .ok()
                .map(|v| v.trim().to_string())
                .filter(|v| !v.is_empty())
        };
        #[cfg(windows)]
        let (win_proxy_enable, win_proxy_server, win_proxy_override) = {
            use winreg::enums::HKEY_CURRENT_USER;
            use winreg::RegKey;
            if let Ok(key) = RegKey::predef(HKEY_CURRENT_USER)
                .open_subkey("Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings")
            {
                let enable: Option<u32> = key.get_value("ProxyEnable").ok();
                let server: Option<String> = key.get_value("ProxyServer").ok();
                let override_list: Option<String> = key.get_value("ProxyOverride").ok();
                (enable, server, override_list)
            } else {
                (None, None, None)
            }
        };
        #[cfg(not(windows))]
        let (win_proxy_enable, win_proxy_server, win_proxy_override) = (None, None, None);

        #[cfg(target_os = "macos")]
        let macos_proxy = macos_proxy::capture_macos_system_proxy();
        #[cfg(not(target_os = "macos"))]
        let macos_proxy = None;

        Self {
            env_http: env_non_empty("HTTP_PROXY").or_else(|| env_non_empty("http_proxy")),
            env_https: env_non_empty("HTTPS_PROXY").or_else(|| env_non_empty("https_proxy")),
            env_all: env_non_empty("ALL_PROXY").or_else(|| env_non_empty("all_proxy")),
            env_no_proxy: env_non_empty("NO_PROXY").or_else(|| env_non_empty("no_proxy")),
            win_proxy_enable,
            win_proxy_server,
            win_proxy_override,
            macos_proxy,
        }
    }
}

static PROXY_STATE: RwLock<ProxyHttpState> = RwLock::new(ProxyHttpState {
    proxy_url: None,
    system_snapshot: None,
    client: None,
    forwarder_no_redirect: None,
    forwarder_large_upload: None,
    forwarder_fast_no_redirect: None,
    forwarder_fast_large_upload: None,
    direct_no_redirect: None,
    generation: 0,
    no_redirect: None,
    no_redirect_by_proxy: None,
    https_only: None,
});

/// 串行化 `apply_proxy` / `init` 的客户端构建与状态替换，避免并发调用时慢构建反向覆盖新配置。
static APPLY_PROXY_LOCK: Mutex<()> = Mutex::new(());

pub(crate) fn invalidate_system_proxy_cache() {
    if let Ok(mut cache) = SYSTEM_SNAPSHOT_CACHE.write() {
        *cache = None;
    }
}

/// 代理环境变量，大小写两套
const PROXY_ENV_KEYS: [&str; 6] = [
    "HTTP_PROXY",
    "http_proxy",
    "HTTPS_PROXY",
    "https_proxy",
    "ALL_PROXY",
    "all_proxy",
];

/// 不走任何代理的客户端：上游是本机地址（Ollama、LM Studio 等）时使用
static DIRECT_CLIENT: OnceLock<Client> = OnceLock::new();

/// CC Switch 代理服务器当前监听的端口
static CC_SWITCH_PROXY_PORT: OnceLock<RwLock<u16>> = OnceLock::new();

/// 当前活跃的 CC Switch 代理监听地址与端口（用于防止内部请求回打自身代理）
static ACTIVE_PROXY_LISTENERS: OnceLock<RwLock<Vec<(String, u16)>>> = OnceLock::new();

/// 活跃代理监听器的 RAII 注册句柄，释放时自动反注册
pub(crate) struct ActiveProxyListenerGuard {
    address: String,
    port: u16,
}

impl Drop for ActiveProxyListenerGuard {
    fn drop(&mut self) {
        if let Some(lock) = ACTIVE_PROXY_LISTENERS.get() {
            if let Ok(mut list) = lock.write() {
                if let Some(pos) = list
                    .iter()
                    .position(|(addr, port)| addr == &self.address && *port == self.port)
                {
                    list.swap_remove(pos);
                }
            }
        }
    }
}

/// 注册当前正在监听的 CC Switch 代理地址与端口
pub(crate) fn register_active_proxy_listener(
    address: impl Into<String>,
    port: u16,
) -> ActiveProxyListenerGuard {
    let address = address.into();
    let lock = ACTIVE_PROXY_LISTENERS.get_or_init(|| RwLock::new(Vec::new()));
    if let Ok(mut list) = lock.write() {
        list.push((address.clone(), port));
    }
    ActiveProxyListenerGuard { address, port }
}

/// 获取当前活跃的 CC Switch 代理监听地址列表
pub(crate) fn active_proxy_listeners() -> Vec<(String, u16)> {
    ACTIVE_PROXY_LISTENERS
        .get()
        .and_then(|lock| lock.read().ok())
        .map(|list| list.clone())
        .unwrap_or_default()
}

/// 设置 CC Switch 代理服务器的监听端口
///
/// 应在代理服务器启动时调用，以便系统代理检测能正确识别自己的端口
pub fn set_proxy_port(port: u16) {
    if let Some(lock) = CC_SWITCH_PROXY_PORT.get() {
        if let Ok(mut current_port) = lock.write() {
            *current_port = port;
            log::debug!("[GlobalProxy] Updated LuchiKey proxy port to {port}");
        }
    } else {
        let _ = CC_SWITCH_PROXY_PORT.set(RwLock::new(port));
        log::debug!("[GlobalProxy] Initialized LuchiKey proxy port to {port}");
    }
}

/// 获取 CC Switch 代理服务器的监听端口
pub(crate) fn get_proxy_port() -> u16 {
    CC_SWITCH_PROXY_PORT
        .get()
        .and_then(|lock| lock.read().ok())
        .map(|port| *port)
        .unwrap_or(15721) // 默认端口作为回退
}

/// 初始化全局 HTTP 客户端
///
/// 应在应用启动时调用一次。
///
/// # Arguments
/// * `proxy_url` - 代理 URL，如 `http://127.0.0.1:7890` 或 `socks5://127.0.0.1:1080`
///   传入 None 或空字符串表示跟随系统代理（强制直连请使用 `direct_client()`）
pub fn init(proxy_url: Option<&str>) -> Result<(), String> {
    apply_proxy(proxy_url)
}

/// 验证代理配置（不应用）
///
/// 只验证代理 URL 是否有效，不实际更新全局客户端。
/// 用于在持久化之前验证配置的有效性。
///
/// # Arguments
/// * `proxy_url` - 代理 URL，None 或空字符串表示跟随系统代理
///
/// # Returns
/// 验证成功返回 Ok(())，失败返回错误信息
pub fn validate_proxy(proxy_url: Option<&str>) -> Result<(), String> {
    let effective_url = proxy_url.filter(|s| !s.trim().is_empty());
    // 只调用 build_client 来验证，但不应用
    build_client(effective_url)?;
    Ok(())
}

/// 检查全局 HTTP 客户端是否已针对目标代理配置完成初始化。
///
/// 供启动初始化在持有 `PROXY_UPDATE` 后判定并发 `set_global_proxy_url` 是否已抢先应用相同配置，
/// 避免重复构建客户端或覆盖新配置。
pub(crate) fn is_initialized_for(proxy_url: Option<&str>) -> bool {
    let effective_url = proxy_url.filter(|s| !s.trim().is_empty());
    PROXY_STATE
        .read()
        .map(|state| state.client.is_some() && state.proxy_url.as_deref() == effective_url)
        .unwrap_or(false)
}

/// 应用代理配置（假设已验证）
///
/// 直接应用代理配置到全局客户端，不做额外验证。
/// 应在 validate_proxy 成功后调用。
///
/// # Arguments
/// * `proxy_url` - 代理 URL，None 或空字符串表示跟随系统代理
pub fn apply_proxy(proxy_url: Option<&str>) -> Result<(), String> {
    let _apply_guard = APPLY_PROXY_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    invalidate_system_proxy_cache();
    let effective_url = proxy_url.filter(|s| !s.trim().is_empty());
    let snapshot = if effective_url.is_none() {
        Some(SystemProxySnapshot::capture_cached())
    } else {
        None
    };
    let client = build_client(effective_url)?;
    let forwarder_no_redirect = build_no_redirect_client(effective_url)?;
    let mut state = PROXY_STATE.write().map_err(|e| {
        log::error!("[GlobalProxy] [GP-001] Failed to acquire write lock: {e}");
        "Failed to update proxy: lock poisoned".to_string()
    })?;
    let next = ProxyHttpState {
        proxy_url: effective_url.map(str::to_owned),
        system_snapshot: snapshot,
        client: Some(client),
        forwarder_no_redirect: Some(forwarder_no_redirect),
        forwarder_large_upload: None,
        forwarder_fast_no_redirect: None,
        forwarder_fast_large_upload: None,
        direct_no_redirect: None,
        generation: state.generation.wrapping_add(1),
        no_redirect: None,
        no_redirect_by_proxy: None,
        https_only: None,
    };
    let previous = std::mem::replace(&mut *state, next);
    drop(state);
    drop(previous);

    super::hyper_client::clear_raw_pool();
    clear_provider_client_caches();
    reset_prewarm_cooldowns();
    clear_mirror_race_state();
    super::ws::clear_ws_filtered_network();
    crate::app_update::clear_last_check_hit_origin();
    bump_network_epoch();

    log::info!(
        "[GlobalProxy] Applied: {}",
        effective_url
            .map(mask_url)
            .unwrap_or_else(|| "direct connection".to_string())
    );

    Ok(())
}

/// 当未配置显式全局代理（跟随系统代理）时，对比轻量系统代理快照；若有变化则重建全局客户端。
/// 返回 `true` 表示确实发生了重建。
pub fn refresh_if_system_proxy_changed() -> bool {
    refresh_if_system_proxy_changed_with_capture(SystemProxySnapshot::capture_cached)
}

/// 强制采集最新系统代理快照并原地原子覆盖 `SYSTEM_SNAPSHOT_CACHE`（不先置 `None`），
/// 再与 `PROXY_STATE` 对比，避免后台轮询把并发热请求踢回冷路径。
#[cfg(any(target_os = "macos", test))]
fn refresh_if_system_proxy_changed_in_place() -> bool {
    refresh_if_system_proxy_changed_with_capture(SystemProxySnapshot::capture_fresh_in_place)
}

fn refresh_if_system_proxy_changed_with_capture(capture: fn() -> SystemProxySnapshot) -> bool {
    let (cached_snapshot, has_client) = {
        let Ok(state) = PROXY_STATE.read() else {
            return false;
        };
        if state.proxy_url.is_some() {
            return false;
        }
        (state.system_snapshot.clone(), state.client.is_some())
    };
    // 锁外读取系统代理快照，避免在 PROXY_STATE 读锁期间打开注册表 / SCDynamicStore
    let current_snapshot = capture();
    if cached_snapshot.as_ref() == Some(&current_snapshot) && has_client {
        return false;
    }

    let Ok(client) = build_client(None) else {
        return false;
    };
    let forwarder_no_redirect = build_no_redirect_client(None).ok();
    let Ok(mut state) = PROXY_STATE.write() else {
        return false;
    };
    if state.proxy_url.is_some() {
        return false;
    }
    if state.system_snapshot.as_ref() == Some(&current_snapshot) && state.client.is_some() {
        return false;
    }
    let next = ProxyHttpState {
        proxy_url: None,
        system_snapshot: Some(current_snapshot),
        client: Some(client),
        forwarder_no_redirect,
        forwarder_large_upload: None,
        forwarder_fast_no_redirect: None,
        forwarder_fast_large_upload: None,
        direct_no_redirect: None,
        generation: state.generation.wrapping_add(1),
        no_redirect: None,
        no_redirect_by_proxy: None,
        https_only: None,
    };
    let previous = std::mem::replace(&mut *state, next);
    drop(state);
    drop(previous);
    super::hyper_client::clear_raw_pool();
    clear_provider_client_caches();
    reset_prewarm_cooldowns();
    clear_mirror_race_state();
    super::forwarder::reset_luchikey_domain_health();
    super::ws::clear_ws_filtered_network();
    crate::app_update::clear_last_check_hit_origin();
    bump_network_epoch();
    log::info!("[GlobalProxy] System proxy changed, rebuilt HTTP client");
    true
}

/// 强制刷新代理客户端（例如系统休眠唤醒后）。
/// 无论跟随系统代理还是配置了显式全局代理，均重建 `reqwest` 连接池、清空 raw 池与直连无重定向缓存、
/// 重置共享域名健康表、推进网络代际并重新预热 LuchiKey 活跃源站。
#[allow(dead_code)]
pub fn refresh_system_proxy() {
    invalidate_system_proxy_cache();
    let explicit_proxy = PROXY_STATE.read().ok().and_then(|s| s.proxy_url.clone());
    let rebuilt = if let Some(proxy_url) = explicit_proxy {
        apply_proxy(Some(&proxy_url)).is_ok()
    } else if refresh_if_system_proxy_changed() {
        true
    } else {
        apply_proxy(None).is_ok()
    };
    if !rebuilt {
        clear_direct_no_redirect_client();
        super::hyper_client::clear_raw_pool();
        clear_provider_client_caches();
        bump_network_epoch();
    }
    clear_mirror_race_state();
    super::forwarder::reset_luchikey_domain_health();
    super::ws::clear_ws_filtered_network();
    crate::app_update::clear_last_check_hit_origin();
    reprewarm_remembered_luchikey_origins();
}

/// 转发器专用的不跟随重定向客户端，与主全局客户端共享代理快照代际（防止跨主机 302 泄漏 API Key，
/// 同时与 `system_proxy_no_redirect_candidate` 协同完成系统代理退出后的无感自愈）。
///
/// `pool` 决定用哪个连接池，见 [`UploadPool`]。
#[cfg(test)]
pub(crate) fn forwarder_no_redirect_for_url(url: &str, pool: UploadPool) -> Result<Client, String> {
    forwarder_no_redirect_for_url_with_connect(url, pool, false)
}

fn forwarder_no_redirect_for_url_with_connect(
    url: &str,
    pool: UploadPool,
    fast_connect: bool,
) -> Result<Client, String> {
    if is_loopback_url(url) {
        return direct_no_redirect_client();
    }
    refresh_or_schedule_system_proxy_check();
    loop {
        let (generation, proxy_url) = {
            let state = PROXY_STATE
                .read()
                .map_err(|_| "Failed to read HTTP client state: lock poisoned".to_string())?;
            let cached = match (pool, fast_connect) {
                (UploadPool::Regular, false) => state.forwarder_no_redirect.as_ref(),
                (UploadPool::Large, false) => state.forwarder_large_upload.as_ref(),
                (UploadPool::Regular, true) => state.forwarder_fast_no_redirect.as_ref(),
                (UploadPool::Large, true) => state.forwarder_fast_large_upload.as_ref(),
            };
            if let Some(client) = cached {
                return Ok(client.clone());
            }
            (state.generation, state.proxy_url.clone())
        };

        let builder = if fast_connect {
            forwarder_fast_builder(pool)
        } else {
            forwarder_builder(pool)
        };
        let client = build_client_from(builder, proxy_url.as_deref())?;
        let mut state = PROXY_STATE
            .write()
            .map_err(|_| "Failed to update HTTP client state: lock poisoned".to_string())?;
        if state.generation != generation {
            continue;
        }
        let slot = match (pool, fast_connect) {
            (UploadPool::Regular, false) => &mut state.forwarder_no_redirect,
            (UploadPool::Large, false) => &mut state.forwarder_large_upload,
            (UploadPool::Regular, true) => &mut state.forwarder_fast_no_redirect,
            (UploadPool::Large, true) => &mut state.forwarder_fast_large_upload,
        };
        return Ok(slot.get_or_insert(client).clone());
    }
}

/// Single-lookup async route resolution for the proxy forwarder:
/// resolves the effective upstream proxy URL and, when `wants_pooled_client` returns `true`,
/// returns the cached no-redirect `reqwest::Client` in one `PROXY_STATE` read lock without
/// running OS proxy probes or rustls client construction on Tokio worker threads.
/// Optionally caps TCP+TLS connect timeout at [`NO_REDIRECT_FAST_CONNECT_TIMEOUT`] (4s)
/// for non-final LuchiKey mirror attempts.
pub(crate) async fn forwarder_route_for_url_with_connect_async(
    url: &str,
    pool: UploadPool,
    fast_connect: bool,
    wants_pooled_client: impl FnOnce(Option<&str>) -> bool + Send + 'static,
) -> Result<(Option<String>, Option<Client>), String> {
    forwarder_route_for_provider_with_connect_async(
        url,
        None,
        pool,
        fast_connect,
        wants_pooled_client,
    )
    .await
}

/// Same as [`forwarder_route_for_url_with_connect_async`], enforcing per-provider proxy
/// precedence: loopback direct > global explicit proxy > provider proxy > system proxy.
/// Explicit provider proxy URL parse/build failures return `Err` and never silently fall back.
pub(crate) async fn forwarder_route_for_provider_with_connect_async(
    url: &str,
    provider_proxy_url: Option<&str>,
    pool: UploadPool,
    fast_connect: bool,
    wants_pooled_client: impl FnOnce(Option<&str>) -> bool + Send + 'static,
) -> Result<(Option<String>, Option<Client>), String> {
    if is_loopback_url(url) {
        if !wants_pooled_client(None) {
            return Ok((None, None));
        }
        if let Some(client) = PROXY_STATE
            .read()
            .ok()
            .and_then(|s| s.direct_no_redirect.clone())
        {
            return Ok((None, Some(client)));
        }
        let client = tokio::task::spawn_blocking(direct_no_redirect_client)
            .await
            .map_err(|e| format!("Failed to build direct HTTP client: {e}"))??;
        return Ok((None, Some(client)));
    }

    let normalized_provider_proxy = normalize_provider_proxy(provider_proxy_url).map(str::to_owned);

    // Warm fast path: 1 PROXY_STATE read lock (+ 1 SYSTEM_SNAPSHOT_CACHE read if following system proxy).
    let (warm, has_global_proxy) = {
        let state = PROXY_STATE
            .read()
            .map_err(|_| "Failed to read HTTP client state: lock poisoned".to_string())?;
        let cached_client = match (pool, fast_connect) {
            (UploadPool::Regular, false) => state.forwarder_no_redirect.clone(),
            (UploadPool::Large, false) => state.forwarder_large_upload.clone(),
            (UploadPool::Regular, true) => state.forwarder_fast_no_redirect.clone(),
            (UploadPool::Large, true) => state.forwarder_fast_large_upload.clone(),
        };
        if let Some(ref explicit) = state.proxy_url {
            let effective = (!proxy_points_to_loopback(explicit)).then(|| explicit.clone());
            (Some((effective, cached_client)), true)
        } else if normalized_provider_proxy.is_some() {
            (None, false)
        } else if state.client.is_some() {
            let snap_opt = SYSTEM_SNAPSHOT_CACHE.read().ok().and_then(|cache| {
                cache.as_ref().map(|(captured_at, snap)| {
                    (
                        captured_at.elapsed() >= SYSTEM_PROXY_SNAPSHOT_TTL,
                        snap.clone(),
                    )
                })
            });
            (
                snap_opt.map(|(stale, snap)| {
                    if stale {
                        if let Ok(handle) = tokio::runtime::Handle::try_current() {
                            trigger_background_system_proxy_refresh(&handle);
                        }
                    }
                    let effective = system_proxy_url_from_snapshot(url, &snap)
                        .filter(|proxy| !proxy_points_to_loopback(proxy));
                    (effective, cached_client)
                }),
                false,
            )
        } else {
            (None, false)
        }
    };

    if let Some((effective_proxy, cached_client)) = warm {
        if !wants_pooled_client(effective_proxy.as_deref()) {
            return Ok((effective_proxy, None));
        }
        if let Some(client) = cached_client {
            return Ok((effective_proxy, Some(client)));
        }
        // Proxy state is warm, only the requested pool slot (e.g. UploadPool::Large / fast) needs building.
        let url_owned = url.to_string();
        let client = tokio::task::spawn_blocking(move || {
            forwarder_no_redirect_for_url_with_connect(&url_owned, pool, fast_connect)
        })
        .await
        .map_err(|e| format!("Failed to build forwarder HTTP client: {e}"))??;
        return Ok((effective_proxy, Some(client)));
    }

    if !has_global_proxy {
        if let Some(proxy) = normalized_provider_proxy {
            let effective_proxy = Some(proxy.clone());
            if !wants_pooled_client(effective_proxy.as_deref()) {
                return Ok((effective_proxy, None));
            }
            if let Some(client) =
                lookup_cached_provider_forwarder_client(&proxy, pool, fast_connect)
            {
                return Ok((effective_proxy, Some(client)));
            }
            let client = tokio::task::spawn_blocking(move || {
                cached_provider_forwarder_client(&proxy, pool, fast_connect)
            })
            .await
            .map_err(|e| format!("Failed to build provider proxy HTTP client: {e}"))??;
            return Ok((effective_proxy, Some(client)));
        }
    }

    // Cold start or post-invalidation: offload OS proxy snapshot + rustls client construction.
    let url_owned = url.to_string();
    tokio::task::spawn_blocking(move || {
        let _ = refresh_if_system_proxy_changed();
        let effective_proxy = effective_proxy_url_for(&url_owned);
        if !wants_pooled_client(effective_proxy.as_deref()) {
            return Ok((effective_proxy, None));
        }
        let client = forwarder_no_redirect_for_url_with_connect(&url_owned, pool, fast_connect)?;
        Ok((effective_proxy, Some(client)))
    })
    .await
    .map_err(|e| format!("Failed to resolve forwarder HTTP route: {e}"))?
}

/// Async off-worker wrapper for [`system_proxy_no_redirect_candidate`].
pub(crate) async fn system_proxy_no_redirect_candidate_async(
    pool: UploadPool,
) -> Option<(Client, u64)> {
    tokio::task::spawn_blocking(move || {
        invalidate_system_proxy_cache();
        system_proxy_no_redirect_candidate(pool)
    })
    .await
    .ok()
    .flatten()
}

/// Async off-worker wrapper for [`adopt_system_proxy_no_redirect_candidate`].
pub(crate) async fn adopt_system_proxy_no_redirect_candidate_async(
    candidate: Client,
    generation: u64,
    pool: UploadPool,
) {
    let _ = tokio::task::spawn_blocking(move || {
        adopt_system_proxy_no_redirect_candidate(candidate, generation, pool);
    })
    .await;
}

/// 按当前系统代理状态新建的候选客户端，不改动全局客户端
///
/// reqwest 只在构建客户端时解析一次系统代理：系统代理在应用运行期间退出或更换端口，
/// 全局客户端不会感知，之后每个请求都往旧端口建连接、立刻被拒，直到重启应用。
/// 连接被拒的请求可以用这里的候选客户端重试一次，成功后再用
/// [`adopt_system_proxy_candidate`] 替换全局客户端。
///
/// 配置了显式代理时返回 `None`：显式代理由用户管理，新建只会得到同样的配置。
/// 返回值带新建时看到的全局代际。
#[allow(dead_code)]
pub(crate) fn system_proxy_candidate() -> Option<(Client, u64)> {
    let generation = {
        let state = PROXY_STATE.read().ok()?;
        if state.proxy_url.is_some() {
            return None;
        }
        state.generation
    };
    let client = build_client(None).ok()?;
    Some((client, generation))
}

/// 与 [`system_proxy_candidate`] 相同，但构建不跟随重定向的候选客户端供转发器重试。
pub(crate) fn system_proxy_no_redirect_candidate(pool: UploadPool) -> Option<(Client, u64)> {
    let generation = {
        let state = PROXY_STATE.read().ok()?;
        if state.proxy_url.is_some() {
            return None;
        }
        state.generation
    };
    let client = build_client_from(forwarder_builder(pool), None).ok()?;
    Some((client, generation))
}

/// 用重试成功的候选客户端替换全局客户端，辅助客户端随之失效、按需重建
///
/// 候选新建后全局代际已变（别的请求先替换了，或用户改了代理设置）就放弃：
/// 全局客户端已经更新，再替换只会白白丢掉它的连接池。
#[allow(dead_code)]
pub(crate) fn adopt_system_proxy_candidate(candidate: Client, generation: u64) {
    let snapshot = SystemProxySnapshot::capture();
    let forwarder_no_redirect = build_no_redirect_client(None).ok();
    let Ok(mut state) = PROXY_STATE.write() else {
        log::warn!("[GlobalProxy] [GP-010] Failed to adopt system-proxy client: lock poisoned");
        return;
    };
    if state.generation != generation {
        return;
    }
    state.client = Some(candidate);
    state.forwarder_no_redirect = forwarder_no_redirect;
    state.forwarder_large_upload = None;
    state.forwarder_fast_no_redirect = None;
    state.forwarder_fast_large_upload = None;
    state.direct_no_redirect = None;
    state.system_snapshot = Some(snapshot);
    state.generation = generation.wrapping_add(1);
    state.no_redirect = None;
    state.no_redirect_by_proxy = None;
    state.https_only = None;
    drop(state);
    super::hyper_client::clear_raw_pool();
    clear_provider_client_caches();
    reset_prewarm_cooldowns();
    clear_mirror_race_state();
    super::ws::clear_ws_filtered_network();
    crate::app_update::clear_last_check_hit_origin();
    bump_network_epoch();
    log::info!("[GlobalProxy] [GP-011] System proxy changed, rebuilt client for the current one");
}

/// 用转发器重试成功的不跟随重定向候选客户端同步更新转发器与全局客户端。
/// 候选只放进它所属的连接池，另一个池与 fast-connect 池清空后按需重建。
pub(crate) fn adopt_system_proxy_no_redirect_candidate(
    candidate: Client,
    generation: u64,
    pool: UploadPool,
) {
    let snapshot = SystemProxySnapshot::capture();
    let global_client = build_client(None).ok();
    let Ok(mut state) = PROXY_STATE.write() else {
        log::warn!("[GlobalProxy] [GP-010] Failed to adopt system-proxy client: lock poisoned");
        return;
    };
    if state.generation != generation {
        return;
    }
    if let Some(global) = global_client {
        state.client = Some(global);
    }
    (state.forwarder_no_redirect, state.forwarder_large_upload) = match pool {
        UploadPool::Regular => (Some(candidate), None),
        UploadPool::Large => (None, Some(candidate)),
    };
    state.forwarder_fast_no_redirect = None;
    state.forwarder_fast_large_upload = None;
    state.direct_no_redirect = None;
    state.system_snapshot = Some(snapshot);
    state.generation = generation.wrapping_add(1);
    state.no_redirect = None;
    state.no_redirect_by_proxy = None;
    state.https_only = None;
    drop(state);
    super::hyper_client::clear_raw_pool();
    clear_provider_client_caches();
    reset_prewarm_cooldowns();
    clear_mirror_race_state();
    super::ws::clear_ws_filtered_network();
    crate::app_update::clear_last_check_hit_origin();
    bump_network_epoch();
    log::info!("[GlobalProxy] [GP-011] System proxy changed, rebuilt client for the current one");
}

/// 全局客户端的代际，每次替换递增
#[cfg(test)]
pub(crate) fn generation() -> u64 {
    PROXY_STATE
        .read()
        .map(|state| state.generation)
        .unwrap_or(0)
}

fn fallback_client() -> Client {
    log::warn!("[GlobalProxy] [GP-004] Client not initialized, using fallback");
    build_client(None).unwrap_or_default()
}

/// 获取配置了代理的客户端。未设置代理时，客户端跟随系统代理。
pub fn get() -> Client {
    refresh_or_schedule_system_proxy_check();
    PROXY_STATE
        .read()
        .ok()
        .and_then(|state| state.client.clone())
        .unwrap_or_else(fallback_client)
}

/// 按目标地址取客户端：本机地址直连，其余同 [`get`]
///
/// reqwest 不会自动绕开本机地址：配了全局代理时 `Proxy::all` 对所有目标生效，
/// 跟随系统代理时也只认 `NO_PROXY` 环境变量（macOS 不读「不使用代理的主机」）。
/// 本机推理服务因此会被送进代理，代理不能代连本机时请求就失败。
pub fn get_for_url(url: &str) -> Client {
    if is_loopback_url(url) {
        direct_client()
    } else {
        get()
    }
}

/// 发往 `url` 时应使用的上游代理：本机地址返回 None（直连），否则依次采用显式全局代理、环境变量代理与系统代理。
pub fn effective_proxy_url_for(url: &str) -> Option<String> {
    if is_loopback_url(url) {
        return None;
    }
    if let Some(explicit) = upstream_proxy_for(url, get_current_proxy_url()) {
        return (!proxy_points_to_loopback(&explicit)).then_some(explicit);
    }
    refresh_or_schedule_system_proxy_check();
    system_proxy_url_for(url).filter(|proxy| !proxy_points_to_loopback(proxy))
}

/// 只看环境变量时发往 `url` 的代理，不看应用里设的全局代理和系统代理。Codex 自己连
/// WebSocket 时就是这样选路的（按它的实际行为核对过：设了 `HTTP_PROXY` 时走 CONNECT）。
pub(crate) fn env_proxy_url_for(url: &str) -> Option<String> {
    if is_loopback_url(url) {
        return None;
    }
    resolve_env_proxy_with(url, |key| {
        env::var(key).ok().filter(|value| !value.trim().is_empty())
    })
}

fn upstream_proxy_for(url: &str, current: Option<String>) -> Option<String> {
    if is_loopback_url(url) {
        None
    } else {
        current
    }
}

/// 从同一份配置读取转发所需的代理 URL 和客户端。本机地址使用直连客户端。
#[cfg(test)]
pub(crate) fn upstream_for_url(url: &str) -> (Option<String>, Client) {
    if is_loopback_url(url) {
        return (None, direct_client());
    }
    refresh_or_schedule_system_proxy_check();
    PROXY_STATE
        .read()
        .ok()
        .and_then(|state| Some((state.proxy_url.clone(), state.client.clone()?)))
        .unwrap_or_else(|| (None, fallback_client()))
}

fn no_proxy_matches(target_url: &str, no_proxy: &str) -> bool {
    let Ok(parsed) = url::Url::parse(target_url.trim()) else {
        return false;
    };
    let Some(host) = parsed.host_str().map(|h| h.to_ascii_lowercase()) else {
        return false;
    };
    let host_no_brackets = host.trim_start_matches('[').trim_end_matches(']');
    let target_port = parsed.port_or_known_default();

    for raw_rule in no_proxy.split(',') {
        let rule = raw_rule.trim().to_ascii_lowercase();
        if rule.is_empty() {
            continue;
        }
        if rule == "*" {
            return true;
        }
        let (pattern_host, pattern_port) = match rule.rsplit_once(':') {
            Some((h, p))
                if !h.is_empty() && !h.contains(']') && p.chars().all(|c| c.is_ascii_digit()) =>
            {
                (h, p.parse::<u16>().ok())
            }
            _ => (rule.as_str(), None),
        };
        if let Some(port) = pattern_port {
            if target_port != Some(port) {
                continue;
            }
        }
        let pattern = pattern_host
            .trim_start_matches('[')
            .trim_end_matches(']')
            .trim_start_matches('.');
        if host_no_brackets == pattern
            || (!pattern.is_empty() && host_no_brackets.ends_with(&format!(".{pattern}")))
        {
            return true;
        }
    }
    false
}

fn normalize_proxy_entry(raw: &str, default_scheme: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let with_scheme = if trimmed.contains("://") {
        trimmed.to_string()
    } else {
        format!("{default_scheme}://{trimmed}")
    };
    let parsed = url::Url::parse(&with_scheme).ok()?;
    if matches!(parsed.scheme(), "http" | "https" | "socks5" | "socks5h")
        && parsed.host_str().is_some_and(|h| !h.is_empty())
    {
        Some(parsed.as_str().trim_end_matches('/').to_string())
    } else {
        None
    }
}

fn resolve_env_proxy_with(
    target_url: &str,
    get_var: impl Fn(&str) -> Option<String>,
) -> Option<String> {
    let no_proxy = get_var("NO_PROXY").or_else(|| get_var("no_proxy"));
    if no_proxy
        .as_deref()
        .is_some_and(|list| no_proxy_matches(target_url, list))
    {
        return None;
    }
    let scheme = url::Url::parse(target_url.trim())
        .ok()
        .map(|u| u.scheme().to_ascii_lowercase())
        .unwrap_or_default();
    let keys: &[&str] = match scheme.as_str() {
        "https" => &["HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy"],
        "http" => &["HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"],
        _ => &[
            "ALL_PROXY",
            "all_proxy",
            "HTTPS_PROXY",
            "https_proxy",
            "HTTP_PROXY",
            "http_proxy",
        ],
    };
    for key in keys {
        if let Some(val) = get_var(key) {
            if let Some(normalized) = normalize_proxy_entry(&val, "http") {
                return Some(normalized);
            }
        }
    }
    None
}

#[cfg_attr(not(windows), allow(dead_code))]
fn windows_proxy_override_matches(target_url: &str, override_list: &str) -> bool {
    let Ok(parsed) = url::Url::parse(target_url.trim()) else {
        return false;
    };
    let Some(host) = parsed.host_str().map(|h| h.to_ascii_lowercase()) else {
        return false;
    };
    let host_clean = host.trim_start_matches('[').trim_end_matches(']');

    for entry in override_list.split(';') {
        let rule = entry.trim().to_ascii_lowercase();
        if rule.is_empty() {
            continue;
        }
        if rule == "<local>" {
            if !host_clean.contains('.') || host_is_loopback(host_clean) {
                return true;
            }
            continue;
        }
        if rule == host_clean {
            return true;
        }
        if let Some(suffix) = rule.strip_prefix('*') {
            if host_clean.ends_with(suffix) {
                return true;
            }
        } else if let Some(prefix) = rule.strip_suffix('*') {
            if host_clean.starts_with(prefix) {
                return true;
            }
        }
    }
    false
}

#[cfg_attr(not(windows), allow(dead_code))]
fn parse_windows_proxy_server(proxy_server: &str, target_scheme: &str) -> Option<String> {
    let trimmed = proxy_server.trim();
    if trimmed.is_empty() {
        return None;
    }
    if !trimmed.contains('=') {
        return normalize_proxy_entry(trimmed, "http");
    }
    let mut http_proxy = None;
    let mut https_proxy = None;
    let mut socks_proxy = None;
    for part in trimmed.split(';') {
        let Some((proto, addr)) = part.trim().split_once('=') else {
            continue;
        };
        let proto = proto.trim().to_ascii_lowercase();
        let addr = addr.trim();
        if addr.is_empty() {
            continue;
        }
        match proto.as_str() {
            "https" => https_proxy = normalize_proxy_entry(addr, "http"),
            "http" => http_proxy = normalize_proxy_entry(addr, "http"),
            "socks" => socks_proxy = normalize_proxy_entry(addr, "socks5"),
            _ => {}
        }
    }
    match target_scheme {
        "https" => https_proxy.or(http_proxy).or(socks_proxy),
        "http" => http_proxy.or(https_proxy).or(socks_proxy),
        _ => socks_proxy.or(https_proxy).or(http_proxy),
    }
}

#[cfg(windows)]
fn resolve_windows_registry_proxy_from_snapshot(
    target_url: &str,
    snapshot: &SystemProxySnapshot,
) -> Option<String> {
    if snapshot.win_proxy_enable != Some(1) {
        return None;
    }
    if let Some(ref overrides) = snapshot.win_proxy_override {
        if windows_proxy_override_matches(target_url, overrides) {
            return None;
        }
    }
    let server = snapshot.win_proxy_server.as_deref()?;
    let scheme = url::Url::parse(target_url.trim())
        .ok()
        .map(|u| u.scheme().to_ascii_lowercase())
        .unwrap_or_else(|| "https".to_string());
    parse_windows_proxy_server(server, &scheme)
}

#[cfg(windows)]
fn resolve_windows_registry_proxy(target_url: &str) -> Option<String> {
    let snapshot = SystemProxySnapshot::capture_cached_nonblocking();
    resolve_windows_registry_proxy_from_snapshot(target_url, &snapshot)
}

/// 解析 IPv4 CIDR（支持完整 `192.168.0.0/16` 及 macOS 常见的简写 `169.254/16`、`10/8`）。
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn ipv4_cidr_matches(host: &str, rule: &str) -> bool {
    let Some((net_raw, prefix_raw)) = rule.split_once('/') else {
        return false;
    };
    let Ok(prefix_len) = prefix_raw.trim().parse::<u32>() else {
        return false;
    };
    if prefix_len > 32 {
        return false;
    }
    let Ok(host_ip) = host.parse::<std::net::Ipv4Addr>() else {
        return false;
    };
    let octets: Vec<u8> = match net_raw
        .trim()
        .split('.')
        .map(|part| part.parse::<u8>())
        .collect::<Result<Vec<_>, _>>()
    {
        Ok(v) if (1..=4).contains(&v.len()) => v,
        _ => return false,
    };
    let mut padded = [0u8; 4];
    for (idx, val) in octets.into_iter().enumerate() {
        padded[idx] = val;
    }
    let net_ip = std::net::Ipv4Addr::from(padded);
    if prefix_len == 0 {
        return true;
    }
    let mask = u32::MAX << (32 - prefix_len);
    (u32::from(host_ip) & mask) == (u32::from(net_ip) & mask)
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn macos_proxy_exception_matches(
    target_url: &str,
    exceptions: &[String],
    exclude_simple_hostnames: bool,
) -> bool {
    let Ok(parsed) = url::Url::parse(target_url.trim()) else {
        return false;
    };
    let Some(host) = parsed.host_str().map(|h| h.to_ascii_lowercase()) else {
        return false;
    };
    let host_clean = host.trim_start_matches('[').trim_end_matches(']');
    if exclude_simple_hostnames && !host_clean.contains('.') {
        return true;
    }
    for raw_rule in exceptions {
        let rule = raw_rule.trim().to_ascii_lowercase();
        if rule.is_empty() {
            continue;
        }
        if rule == "<local>" {
            if !host_clean.contains('.') || host_is_loopback(host_clean) {
                return true;
            }
            continue;
        }
        if rule.contains('/') {
            if ipv4_cidr_matches(host_clean, &rule) {
                return true;
            }
            continue;
        }
        if rule == host_clean {
            return true;
        }
        if let Some(suffix) = rule.strip_prefix('*') {
            if host_clean.ends_with(suffix) {
                return true;
            }
        } else if let Some(suffix) = rule.strip_prefix('.') {
            if host_clean == suffix || host_clean.ends_with(&format!(".{suffix}")) {
                return true;
            }
        }
    }
    false
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn resolve_macos_proxy_from_snapshot(
    target_url: &str,
    snap: &MacOsSystemProxySnapshot,
) -> Option<String> {
    if macos_proxy_exception_matches(target_url, &snap.exceptions, snap.exclude_simple_hostnames) {
        return None;
    }
    let scheme = url::Url::parse(target_url.trim())
        .ok()
        .map(|u| u.scheme().to_ascii_lowercase())
        .unwrap_or_else(|| "https".to_string());
    match scheme.as_str() {
        "https" | "wss" => snap
            .https_proxy
            .clone()
            .or_else(|| snap.http_proxy.clone())
            .or_else(|| snap.socks_proxy.clone()),
        "http" | "ws" => snap
            .http_proxy
            .clone()
            .or_else(|| snap.https_proxy.clone())
            .or_else(|| snap.socks_proxy.clone()),
        _ => snap
            .socks_proxy
            .clone()
            .or_else(|| snap.https_proxy.clone())
            .or_else(|| snap.http_proxy.clone()),
    }
}

#[cfg(target_os = "macos")]
mod macos_proxy {
    use super::{normalize_proxy_entry, MacOsSystemProxySnapshot};
    use std::ffi::{c_char, c_void, CStr};

    const K_CF_STRING_ENCODING_UTF8: u32 = 0x0800_0100;
    const K_CF_NUMBER_SINT32_TYPE: isize = 3;

    #[link(name = "SystemConfiguration", kind = "framework")]
    extern "C" {
        fn SCDynamicStoreCopyProxies(store: *const c_void) -> *const c_void;
    }

    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFRelease(cf: *const c_void);
        fn CFGetTypeID(cf: *const c_void) -> usize;
        fn CFDictionaryGetValue(the_dict: *const c_void, key: *const c_void) -> *const c_void;
        fn CFStringCreateWithBytes(
            alloc: *const c_void,
            bytes: *const u8,
            num_bytes: isize,
            encoding: u32,
            is_external_representation: u8,
        ) -> *const c_void;
        fn CFStringGetTypeID() -> usize;
        fn CFStringGetLength(the_string: *const c_void) -> isize;
        fn CFStringGetMaximumSizeForEncoding(length: isize, encoding: u32) -> isize;
        fn CFStringGetCString(
            the_string: *const c_void,
            buffer: *mut c_char,
            buffer_size: isize,
            encoding: u32,
        ) -> u8;
        fn CFNumberGetTypeID() -> usize;
        fn CFNumberGetValue(number: *const c_void, the_type: isize, value_ptr: *mut c_void) -> u8;
        fn CFArrayGetTypeID() -> usize;
        fn CFArrayGetCount(the_array: *const c_void) -> isize;
        fn CFArrayGetValueAtIndex(the_array: *const c_void, idx: isize) -> *const c_void;
    }

    struct CfOwned(*const c_void);

    impl Drop for CfOwned {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe { CFRelease(self.0) };
            }
        }
    }

    fn cf_string(s: &str) -> Option<CfOwned> {
        let ptr = unsafe {
            CFStringCreateWithBytes(
                std::ptr::null(),
                s.as_ptr(),
                s.len() as isize,
                K_CF_STRING_ENCODING_UTF8,
                0,
            )
        };
        if ptr.is_null() {
            None
        } else {
            Some(CfOwned(ptr))
        }
    }

    fn cf_to_string(ptr: *const c_void) -> Option<String> {
        if ptr.is_null() || unsafe { CFGetTypeID(ptr) != CFStringGetTypeID() } {
            return None;
        }
        let len = unsafe { CFStringGetLength(ptr) };
        let max_size = unsafe { CFStringGetMaximumSizeForEncoding(len, K_CF_STRING_ENCODING_UTF8) };
        if max_size < 0 {
            return None;
        }
        let mut buf = vec![0u8; (max_size as usize) + 1];
        let ok = unsafe {
            CFStringGetCString(
                ptr,
                buf.as_mut_ptr() as *mut c_char,
                buf.len() as isize,
                K_CF_STRING_ENCODING_UTF8,
            )
        };
        if ok == 0 {
            return None;
        }
        let cstr = unsafe { CStr::from_ptr(buf.as_ptr() as *const c_char) };
        cstr.to_str().ok().map(|s| s.to_string())
    }

    fn cf_to_i32(ptr: *const c_void) -> Option<i32> {
        if ptr.is_null() || unsafe { CFGetTypeID(ptr) != CFNumberGetTypeID() } {
            return None;
        }
        let mut out: i32 = 0;
        let ok = unsafe {
            CFNumberGetValue(
                ptr,
                K_CF_NUMBER_SINT32_TYPE,
                (&mut out as *mut i32) as *mut c_void,
            )
        };
        (ok != 0).then_some(out)
    }

    fn dict_get(dict: *const c_void, key: &str) -> *const c_void {
        let Some(cf_key) = cf_string(key) else {
            return std::ptr::null();
        };
        unsafe { CFDictionaryGetValue(dict, cf_key.0) }
    }

    fn extract_proxy(
        dict: *const c_void,
        enable_key: &str,
        host_key: &str,
        port_key: &str,
        default_scheme: &str,
    ) -> Option<String> {
        let enabled = cf_to_i32(dict_get(dict, enable_key)).unwrap_or(0) != 0;
        if !enabled {
            return None;
        }
        let host = cf_to_string(dict_get(dict, host_key))?;
        let host = host.trim();
        if host.is_empty() {
            return None;
        }
        let port = cf_to_i32(dict_get(dict, port_key)).filter(|&p| p > 0 && p <= 65535);
        let addr = match port {
            Some(p) if host.contains(':') && !host.starts_with('[') => format!("[{host}]:{p}"),
            Some(p) => format!("{host}:{p}"),
            None => host.to_string(),
        };
        normalize_proxy_entry(&addr, default_scheme)
    }

    pub(super) fn capture_macos_system_proxy() -> Option<MacOsSystemProxySnapshot> {
        let dict_ptr = unsafe { SCDynamicStoreCopyProxies(std::ptr::null()) };
        if dict_ptr.is_null() {
            return None;
        }
        let _dict = CfOwned(dict_ptr);

        let http_proxy = extract_proxy(dict_ptr, "HTTPEnable", "HTTPProxy", "HTTPPort", "http");
        let https_proxy = extract_proxy(dict_ptr, "HTTPSEnable", "HTTPSProxy", "HTTPSPort", "http");
        let socks_proxy = extract_proxy(
            dict_ptr,
            "SOCKSEnable",
            "SOCKSProxy",
            "SOCKSPort",
            "socks5h",
        );
        let pac_enabled = cf_to_i32(dict_get(dict_ptr, "ProxyAutoConfigEnable")).unwrap_or(0) != 0;
        let pac_url = if pac_enabled {
            cf_to_string(dict_get(dict_ptr, "ProxyAutoConfigURLString"))
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
        } else {
            None
        };
        if http_proxy.is_none() && https_proxy.is_none() && socks_proxy.is_none() {
            if let Some(ref pac) = pac_url {
                log::debug!(
                    "[GlobalProxy] Detected macOS PAC auto-proxy ({}) without static HTTP/SOCKS proxy; configure explicit proxy in settings if relay traffic requires PAC routing",
                    crate::redact_url_for_log(pac)
                );
            }
        }

        let mut exceptions = Vec::new();
        let arr_ptr = dict_get(dict_ptr, "ExceptionsList");
        if !arr_ptr.is_null() && unsafe { CFGetTypeID(arr_ptr) == CFArrayGetTypeID() } {
            let count = unsafe { CFArrayGetCount(arr_ptr) };
            for i in 0..count {
                let item = unsafe { CFArrayGetValueAtIndex(arr_ptr, i) };
                if let Some(s) = cf_to_string(item) {
                    let trimmed = s.trim();
                    if !trimmed.is_empty() {
                        exceptions.push(trimmed.to_string());
                    }
                }
            }
        }
        let exclude_simple_hostnames =
            cf_to_i32(dict_get(dict_ptr, "ExcludeSimpleHostnames")).unwrap_or(0) != 0;

        Some(MacOsSystemProxySnapshot {
            http_proxy,
            https_proxy,
            socks_proxy,
            pac_url,
            exceptions,
            exclude_simple_hostnames,
        })
    }
}

#[cfg(target_os = "macos")]
fn resolve_macos_system_proxy(target_url: &str) -> Option<String> {
    let snapshot = SystemProxySnapshot::capture_cached_nonblocking();
    let macos = snapshot.macos_proxy.as_ref()?;
    resolve_macos_proxy_from_snapshot(target_url, macos)
}

fn system_proxy_url_from_snapshot(
    target_url: &str,
    snapshot: &SystemProxySnapshot,
) -> Option<String> {
    if let Some(env_proxy) = resolve_env_proxy_with(target_url, |k| env::var(k).ok()) {
        return Some(env_proxy);
    }
    #[cfg(windows)]
    {
        resolve_windows_registry_proxy_from_snapshot(target_url, snapshot)
    }
    #[cfg(target_os = "macos")]
    {
        snapshot
            .macos_proxy
            .as_ref()
            .and_then(|macos| resolve_macos_proxy_from_snapshot(target_url, macos))
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let _ = snapshot;
        None
    }
}

fn system_proxy_url_for(target_url: &str) -> Option<String> {
    if let Some(env_proxy) = resolve_env_proxy_with(target_url, |k| env::var(k).ok()) {
        return Some(env_proxy);
    }
    #[cfg(windows)]
    {
        resolve_windows_registry_proxy(target_url)
    }
    #[cfg(target_os = "macos")]
    {
        resolve_macos_system_proxy(target_url)
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        None
    }
}

/// 供网络自检与诊断包展示当前检测到的系统代理（优先返回静态 HTTP/SOCKS 代理，
/// 若 macOS 仅启用了 PAC 自动代理则返回 `pac:<url>` 便于排查）。
pub(crate) fn detected_system_proxy_label(target_url: &str) -> Option<String> {
    if let Some(proxy) = effective_proxy_url_for(target_url) {
        return Some(proxy);
    }
    let snapshot = SystemProxySnapshot::capture_cached();
    snapshot
        .macos_proxy
        .as_ref()
        .and_then(|m| m.pac_url.as_ref())
        .map(|pac| format!("pac:{pac}"))
}

/// 供应商级代理地址：trim 后为空视为未设置
fn normalize_provider_proxy(provider_proxy: Option<&str>) -> Option<&str> {
    provider_proxy.map(str::trim).filter(|s| !s.is_empty())
}

#[cfg(test)]
fn resolve_upstream_proxy(
    url: &str,
    global: Option<String>,
    provider_proxy: Option<&str>,
) -> Option<String> {
    if is_loopback_url(url) {
        return None;
    }
    global.or_else(|| normalize_provider_proxy(provider_proxy).map(str::to_owned))
}

/// 供应商代理只在「非本机目标且未启用全局代理」时生效；返回此时该用的代理地址
fn provider_proxy_in_effect<'a>(url: &str, provider_proxy: Option<&'a str>) -> Option<&'a str> {
    let proxy = normalize_provider_proxy(provider_proxy)?;
    if is_loopback_url(url) || get_current_proxy_url().is_some() {
        return None;
    }
    Some(proxy)
}

/// 从同一份全局快照读取转发所需的代理 URL 和客户端，并应用供应商级代理。
///
/// 优先级：本机地址直连 > 全局代理 > 供应商代理 > 无（跟随系统代理）。
pub(crate) fn upstream_for_provider(
    url: &str,
    provider_proxy: Option<&str>,
) -> Result<(Option<String>, Client), String> {
    if is_loopback_url(url) {
        return Ok((None, direct_client()));
    }
    let (global_proxy, global_client) = PROXY_STATE
        .read()
        .ok()
        .map(|state| (state.proxy_url.clone(), state.client.clone()))
        .unwrap_or((None, None));
    if let Some(proxy) = global_proxy {
        return Ok((Some(proxy), global_client.unwrap_or_else(fallback_client)));
    }
    if let Some(proxy) = normalize_provider_proxy(provider_proxy) {
        return Ok((Some(proxy.to_string()), cached_provider_client(proxy)?));
    }
    Ok((None, global_client.unwrap_or_else(fallback_client)))
}

/// 供应商级代理客户端缓存容量上限：避免测速/拉取模型试错时无限累积连接池
const MAX_CACHED_PROVIDER_CLIENTS: usize = 32;

/// 供应商代理缓存代际：在网络切换/代理刷新触发 `clear_provider_client_caches()` 时递增，
/// 防止并发在途的冷构建写回旧连接池。
static PROVIDER_CACHE_EPOCH: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// 按供应商代理缓存的客户端：同一代理地址复用连接池
static PROVIDER_CLIENTS: OnceLock<std::sync::Mutex<std::collections::HashMap<String, Client>>> =
    OnceLock::new();

/// 按供应商代理缓存的不跟随重定向客户端：同一代理地址复用连接池
static PROVIDER_NO_REDIRECT_CLIENTS: OnceLock<
    std::sync::Mutex<std::collections::HashMap<String, Client>>,
> = OnceLock::new();

#[derive(Default)]
struct ProviderForwarderSlots {
    regular: Option<Client>,
    large: Option<Client>,
    fast_regular: Option<Client>,
    fast_large: Option<Client>,
}

impl ProviderForwarderSlots {
    fn get(&self, pool: UploadPool, fast_connect: bool) -> Option<&Client> {
        match (pool, fast_connect) {
            (UploadPool::Regular, false) => self.regular.as_ref(),
            (UploadPool::Large, false) => self.large.as_ref(),
            (UploadPool::Regular, true) => self.fast_regular.as_ref(),
            (UploadPool::Large, true) => self.fast_large.as_ref(),
        }
    }

    fn slot_mut(&mut self, pool: UploadPool, fast_connect: bool) -> &mut Option<Client> {
        match (pool, fast_connect) {
            (UploadPool::Regular, false) => &mut self.regular,
            (UploadPool::Large, false) => &mut self.large,
            (UploadPool::Regular, true) => &mut self.fast_regular,
            (UploadPool::Large, true) => &mut self.fast_large,
        }
    }
}

/// 清空全部单供应商代理连接池缓存（`PROVIDER_CLIENTS` / `PROVIDER_NO_REDIRECT_CLIENTS` /
/// `PROVIDER_FORWARDER_CLIENTS`），避免切网、休眠唤醒或代理配置变化后继续复用半开死连接。
pub fn clear_provider_client_caches() {
    PROVIDER_CACHE_EPOCH.fetch_add(1, std::sync::atomic::Ordering::AcqRel);

    let dropped_clients = PROVIDER_CLIENTS.get().map(|lock| {
        let mut guard = lock
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        std::mem::take(&mut *guard)
    });
    let dropped_no_redirect = PROVIDER_NO_REDIRECT_CLIENTS.get().map(|lock| {
        let mut guard = lock
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        std::mem::take(&mut *guard)
    });
    let dropped_forwarder = PROVIDER_FORWARDER_CLIENTS.get().map(|lock| {
        let mut guard = lock
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        std::mem::take(&mut *guard)
    });
    drop(dropped_clients);
    drop(dropped_no_redirect);
    drop(dropped_forwarder);
}

/// 按目标地址和供应商代理取客户端。
///
/// 本机地址直连；启用了全局代理或供应商没配代理时同 [`get_for_url`]；
/// 否则返回走供应商代理的客户端（按代理地址缓存）。
pub fn get_for_provider(url: &str, provider_proxy: Option<&str>) -> Result<Client, String> {
    match provider_proxy_in_effect(url, provider_proxy) {
        Some(proxy) => cached_provider_client(proxy),
        None => Ok(get_for_url(url)),
    }
}

fn cached_client_in(
    cache: &OnceLock<std::sync::Mutex<std::collections::HashMap<String, Client>>>,
    proxy: &str,
    build: impl FnOnce(&str) -> Result<Client, String>,
) -> Result<Client, String> {
    let cache = cache.get_or_init(Default::default);
    if let Ok(clients) = cache.lock() {
        if let Some(client) = clients.get(proxy) {
            return Ok(client.clone());
        }
    }

    let epoch_before = PROVIDER_CACHE_EPOCH.load(std::sync::atomic::Ordering::Acquire);
    let client = build(proxy)?;
    if PROVIDER_CACHE_EPOCH.load(std::sync::atomic::Ordering::Acquire) == epoch_before {
        if let Ok(mut clients) = cache.lock() {
            if !clients.contains_key(proxy) && clients.len() >= MAX_CACHED_PROVIDER_CLIENTS {
                clients.clear();
            }
            clients.insert(proxy.to_string(), client.clone());
        }
    }
    Ok(client)
}

/// 走指定代理的客户端，按代理地址缓存
fn cached_provider_client(proxy: &str) -> Result<Client, String> {
    cached_client_in(&PROVIDER_CLIENTS, proxy, |p| build_client(Some(p)))
}

/// 走指定代理且不跟随重定向的客户端，按代理地址缓存
fn cached_no_redirect_provider_client(proxy: &str) -> Result<Client, String> {
    cached_client_in(&PROVIDER_NO_REDIRECT_CLIENTS, proxy, |p| {
        build_no_redirect_client(Some(p))
    })
}

/// 转发器专用、按供应商代理 + 连接池槽位缓存的不跟随重定向客户端（读锁热命中直返，冷构建写锁落盘）
static PROVIDER_FORWARDER_CLIENTS: OnceLock<
    RwLock<std::collections::HashMap<String, ProviderForwarderSlots>>,
> = OnceLock::new();

fn lookup_cached_provider_forwarder_client(
    proxy: &str,
    pool: UploadPool,
    fast_connect: bool,
) -> Option<Client> {
    PROVIDER_FORWARDER_CLIENTS
        .get()
        .and_then(|cache| cache.read().ok())
        .and_then(|clients| {
            clients
                .get(proxy)
                .and_then(|slot| slot.get(pool, fast_connect))
                .cloned()
        })
}

fn cached_provider_forwarder_client(
    proxy: &str,
    pool: UploadPool,
    fast_connect: bool,
) -> Result<Client, String> {
    if let Some(client) = lookup_cached_provider_forwarder_client(proxy, pool, fast_connect) {
        return Ok(client);
    }

    let epoch_before = PROVIDER_CACHE_EPOCH.load(std::sync::atomic::Ordering::Acquire);
    let builder = if fast_connect {
        forwarder_fast_builder(pool)
    } else {
        forwarder_builder(pool)
    };
    let client = build_client_from(builder, Some(proxy))?;
    if PROVIDER_CACHE_EPOCH.load(std::sync::atomic::Ordering::Acquire) == epoch_before {
        let cache = PROVIDER_FORWARDER_CLIENTS.get_or_init(Default::default);
        if let Ok(mut clients) = cache.write() {
            if !clients.contains_key(proxy) && clients.len() >= MAX_CACHED_PROVIDER_CLIENTS {
                clients.clear();
            }
            let slots = clients.entry(proxy.to_string()).or_default();
            return Ok(slots
                .slot_mut(pool, fast_connect)
                .get_or_insert(client)
                .clone());
        }
    }
    Ok(client)
}

tokio::task_local! {
    /// 当前任务所属供应商的代理地址。用量、余额和模型目录查询经过多层调用才发请求，
    /// 不逐层传参，而是在入口用 [`scope_provider_proxy`] 设好，由 [`provider_scoped`] 读取。
    static SCOPED_PROVIDER_PROXY: Option<String>;
}

/// 在 `fut` 内把供应商代理设为 `provider_proxy`（空白视为未设置）。
///
/// 只对 `fut` 所在任务生效；`fut` 里 `tokio::spawn` / `spawn_blocking` 出去的任务读不到。
pub async fn scope_provider_proxy<F: std::future::Future>(
    provider_proxy: Option<&str>,
    fut: F,
) -> F::Output {
    let proxy = normalize_provider_proxy(provider_proxy).map(str::to_owned);
    SCOPED_PROVIDER_PROXY.scope(proxy, fut).await
}

/// 按当前任务的供应商代理取客户端（用量、余额查询用）。
///
/// 启用了全局代理、或不在 [`scope_provider_proxy`] 里、或供应商没配代理时同 [`get`]；
/// 否则走供应商代理。与 [`get`] 一样不区分本机地址。
pub fn provider_scoped() -> Result<Client, String> {
    match scoped_provider_proxy() {
        Some(proxy) if get_current_proxy_url().is_none() => cached_provider_client(&proxy),
        _ => Ok(get()),
    }
}

/// 按目标地址和当前任务的供应商代理取客户端。本机直连，显式代理构建失败时返回错误。
pub fn provider_scoped_for_url(url: &str) -> Result<Client, String> {
    get_for_provider(url, scoped_provider_proxy().as_deref())
}

/// 与 [`provider_scoped_for_url`] 使用同一代理规则，但不跟随重定向。
pub(crate) fn no_redirect_provider_scoped_for_url(url: &str) -> Result<Client, String> {
    no_redirect_for_provider(url, scoped_provider_proxy().as_deref())
}

/// 当前任务的供应商代理；不在 [`scope_provider_proxy`] 里时为 None
fn scoped_provider_proxy() -> Option<String> {
    SCOPED_PROVIDER_PROXY
        .try_with(|proxy| proxy.clone())
        .ok()
        .flatten()
}

/// 不跟随重定向、考虑供应商代理的客户端：规则同 [`get_for_provider`]
pub fn no_redirect_for_provider(url: &str, provider_proxy: Option<&str>) -> Result<Client, String> {
    match provider_proxy_in_effect(url, provider_proxy) {
        Some(proxy) => cached_no_redirect_provider_client(proxy),
        None => no_redirect_for_url(url),
    }
}

fn direct_client() -> Client {
    DIRECT_CLIENT
        .get_or_init(|| {
            base_builder().no_proxy().build().unwrap_or_else(|e| {
                log::warn!("[GlobalProxy] Failed to build direct client: {e}");
                Client::new()
            })
        })
        .clone()
}

/// 地址的主机是不是本机：`localhost`、`*.localhost`、`127.0.0.0/8`、`::1`
pub fn is_loopback_url(url: &str) -> bool {
    let Ok(parsed) = url::Url::parse(url.trim()) else {
        return false;
    };
    match parsed.host() {
        Some(url::Host::Domain(domain)) => host_is_loopback(domain),
        Some(url::Host::Ipv4(ip)) => ip.is_loopback(),
        Some(url::Host::Ipv6(ip)) => {
            ip.is_loopback() || ip.to_ipv4_mapped().is_some_and(|v4| v4.is_loopback())
        }
        None => false,
    }
}

fn host_is_loopback(host: &str) -> bool {
    let host = host.trim_end_matches('.');
    if host.eq_ignore_ascii_case("localhost") || host.to_ascii_lowercase().ends_with(".localhost") {
        return true;
    }
    host.trim_start_matches('[')
        .trim_end_matches(']')
        .parse::<IpAddr>()
        .map(|ip| ip.is_loopback())
        .unwrap_or(false)
}

/// 获取当前代理 URL
///
/// 返回当前配置的代理 URL，None 表示未显式配置代理（默认跟随系统代理）。
pub fn get_current_proxy_url() -> Option<String> {
    PROXY_STATE
        .read()
        .ok()
        .and_then(|state| state.proxy_url.clone())
}

pub(crate) const POOL_MAX_IDLE_PER_HOST: usize = 32;
pub(crate) const POOL_IDLE_TIMEOUT: Duration = Duration::from_secs(90);
pub(crate) const TCP_KEEPALIVE: Duration = Duration::from_secs(15);
pub(crate) const HTTP2_INITIAL_STREAM_WINDOW_SIZE: u32 = 2 * 1024 * 1024;
pub(crate) const HTTP2_INITIAL_CONNECTION_WINDOW_SIZE: u32 = 4 * 1024 * 1024;
pub(crate) const HTTP2_KEEP_ALIVE_INTERVAL: Duration = Duration::from_secs(20);
pub(crate) const HTTP2_KEEP_ALIVE_TIMEOUT: Duration = Duration::from_secs(15);
/// Keep-alive answer window for [`UploadPool::Large`].
pub(crate) const LARGE_UPLOAD_HTTP2_KEEP_ALIVE_TIMEOUT: Duration = Duration::from_secs(90);
/// Bodies of at least this many bytes on the wire (after compression) use [`UploadPool::Large`].
pub(crate) const LARGE_UPLOAD_MIN_BYTES: usize = 512 * 1024;

/// Which forwarder connection pool carries a request.
///
/// hyper closes the whole HTTP/2 connection when a keep-alive PING goes unanswered, and while
/// we upload nothing counts as a sign of life except that answer. The PING waits behind every
/// byte already queued in the socket (and in a local TUN proxy), so on a slow uplink it cannot
/// be answered within 15 s even though the upload is moving: the request died at second 35 and
/// the client sent all of it again, with the same result. Large bodies therefore get their own
/// connections with a longer window; everything else still notices a dead connection in 35 s.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum UploadPool {
    Regular,
    Large,
}

impl UploadPool {
    pub(crate) fn for_body_len(len: usize) -> Self {
        if len >= LARGE_UPLOAD_MIN_BYTES {
            Self::Large
        } else {
            Self::Regular
        }
    }
}

/// 进程级共享根证书库（Mozilla/webpki 根证书 + 操作系统原生根证书，含用户安装的代理 CA）。
/// 通过 `OnceLock<Arc<rustls::RootCertStore>>` 全局只加载与解析一次，避免每个
/// `reqwest::Client` / `hyper` / `WebSocket` TLS 构建重复枚举系统证书库。
pub(crate) fn shared_native_root_certs() -> Arc<rustls::RootCertStore> {
    static ROOTS: OnceLock<Arc<rustls::RootCertStore>> = OnceLock::new();
    Arc::clone(ROOTS.get_or_init(|| {
        let mut root_store = rustls::RootCertStore::empty();
        // Baseline: Mozilla/webpki roots
        root_store.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
        // Native OS system roots (includes user-installed proxy/enterprise CAs)
        let native = rustls_native_certs::load_native_certs();
        let (added, unparsable) = root_store.add_parsable_certificates(native.certs);
        log::debug!(
            "[GlobalProxy] Shared TLS root store initialized: webpki + {added} native certs ({unparsable} unparsable, {} load errors)",
            native.errors.len()
        );
        Arc::new(root_store)
    }))
}

pub(crate) fn rustls_client_config_with_shared_roots() -> rustls::ClientConfig {
    let provider = rustls::crypto::CryptoProvider::get_default()
        .cloned()
        .unwrap_or_else(|| Arc::new(rustls::crypto::ring::default_provider()));
    let mut tls = rustls::ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .expect("default rustls protocol versions must be valid")
        .with_root_certificates(shared_native_root_certs())
        .with_no_client_auth();
    tls.resumption = rustls::client::Resumption::store(shared_tls_session_store());
    tls
}

fn build_rustls_client_config(http1_only: bool) -> rustls::ClientConfig {
    let mut tls = rustls_client_config_with_shared_roots();
    tls.enable_sni = true;
    tls.alpn_protocols = if http1_only {
        vec![b"http/1.1".to_vec()]
    } else {
        vec![b"h2".to_vec(), b"http/1.1".to_vec()]
    };
    tls
}

/// 两种客户端共用的参数
fn base_builder_with_tls(http1_only: bool) -> reqwest::ClientBuilder {
    Client::builder()
        // 强制使用预配置的纯 rustls-tls（共享 RootCertStore，避免重复枚举解析 OS 证书库，
        // 同时防止任意依赖重新激活 default-tls / Windows Schannel 导致丢失 ALPN 与 Session 复用）。
        .use_preconfigured_tls(build_rustls_client_config(http1_only))
        .timeout(Duration::from_secs(600))
        .connect_timeout(Duration::from_secs(30))
        .tcp_nodelay(true)
        .pool_max_idle_per_host(POOL_MAX_IDLE_PER_HOST)
        .pool_idle_timeout(Some(POOL_IDLE_TIMEOUT))
        .tcp_keepalive(TCP_KEEPALIVE)
        // 显式放大 HTTP/2 初始流/连接流控窗口（2 MiB / 4 MiB），避免冷连接在 220ms
        // 跨洋 RTT 下受默认 64 KiB 窗口制约；不可同时启用 http2_adaptive_window(true)，
        // 因为 hyper 在 adaptive_window(true) 时会把初始窗口强制覆盖回 65,535 字节。
        .http2_initial_stream_window_size(Some(HTTP2_INITIAL_STREAM_WINDOW_SIZE))
        .http2_initial_connection_window_size(Some(HTTP2_INITIAL_CONNECTION_WINDOW_SIZE))
        .http2_keep_alive_interval(Some(HTTP2_KEEP_ALIVE_INTERVAL))
        .http2_keep_alive_timeout(HTTP2_KEEP_ALIVE_TIMEOUT)
        .http2_keep_alive_while_idle(true)
        // 禁用 reqwest 自动解压：防止 reqwest 覆盖客户端原始 accept-encoding header。
        // 响应解压由 response_processor 根据 content-encoding 手动处理。
        .no_gzip()
        .no_brotli()
        .no_deflate()
        .no_zstd()
}

fn base_builder() -> reqwest::ClientBuilder {
    base_builder_with_tls(false)
}

fn base_http1_builder() -> reqwest::ClientBuilder {
    base_builder_with_tls(true).http1_only()
}

#[derive(Clone, Copy)]
enum SecondarySlot {
    NoRedirect,
    HttpsOnly,
}

const NO_REDIRECT_CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
/// Tight connect-phase timeout (TCP+TLS only) for non-final LuchiKey mirror attempts,
/// matching `WS_MULTI_DOMAIN_HANDSHAKE_BUDGET` (4s) so blackholed mirrors fail over fast
/// without aborting slow response headers after POST bytes have been sent.
const NO_REDIRECT_FAST_CONNECT_TIMEOUT: Duration = Duration::from_secs(4);

fn forwarder_builder(pool: UploadPool) -> reqwest::ClientBuilder {
    forwarder_builder_with_connect(pool, NO_REDIRECT_CONNECT_TIMEOUT)
}

fn forwarder_fast_builder(pool: UploadPool) -> reqwest::ClientBuilder {
    forwarder_builder_with_connect(pool, NO_REDIRECT_FAST_CONNECT_TIMEOUT)
}

fn forwarder_builder_with_connect(
    pool: UploadPool,
    connect_timeout: Duration,
) -> reqwest::ClientBuilder {
    let builder = base_builder()
        .connect_timeout(connect_timeout)
        .redirect(reqwest::redirect::Policy::none());
    match pool {
        UploadPool::Regular => builder,
        UploadPool::Large => {
            builder.http2_keep_alive_timeout(LARGE_UPLOAD_HTTP2_KEEP_ALIVE_TIMEOUT)
        }
    }
}

fn build_no_redirect_client(proxy_url: Option<&str>) -> Result<Client, String> {
    build_client_from(forwarder_builder(UploadPool::Regular), proxy_url)
}

fn build_https_only_client(proxy_url: Option<&str>) -> Result<Client, String> {
    build_client_from(base_builder().https_only(true), proxy_url)
}

fn get_or_init_secondary(slot: SecondarySlot) -> Result<Client, String> {
    refresh_or_schedule_system_proxy_check();
    loop {
        let (generation, proxy_url) = {
            let state = PROXY_STATE
                .read()
                .map_err(|_| "Failed to read HTTP client state: lock poisoned".to_string())?;
            let cached = match slot {
                SecondarySlot::NoRedirect => state.no_redirect.as_ref(),
                SecondarySlot::HttpsOnly => state.https_only.as_ref(),
            };
            if let Some(client) = cached {
                return Ok(client.clone());
            }
            (state.generation, state.proxy_url.clone())
        };

        let client = match slot {
            SecondarySlot::NoRedirect => build_no_redirect_client(proxy_url.as_deref())?,
            SecondarySlot::HttpsOnly => build_https_only_client(proxy_url.as_deref())?,
        };

        let mut state = PROXY_STATE
            .write()
            .map_err(|_| "Failed to update HTTP client state: lock poisoned".to_string())?;
        if state.generation != generation {
            // 构建期间代理配置已变更：丢弃旧实例并按新配置重试，避免暴露过期客户端或覆写新代际
            continue;
        }
        let target = match slot {
            SecondarySlot::NoRedirect => &mut state.no_redirect,
            SecondarySlot::HttpsOnly => &mut state.https_only,
        };
        return Ok(target.get_or_insert(client).clone());
    }
}

fn build_no_redirect_direct_client() -> Result<Client, String> {
    base_builder()
        .connect_timeout(NO_REDIRECT_CONNECT_TIMEOUT)
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| format!("Failed to build HTTP client: {e}"))
}

fn direct_no_redirect_client() -> Result<Client, String> {
    loop {
        let generation = {
            let state = PROXY_STATE
                .read()
                .map_err(|_| "Failed to read HTTP client state: lock poisoned".to_string())?;
            if let Some(client) = state.direct_no_redirect.as_ref() {
                return Ok(client.clone());
            }
            state.generation
        };
        let client = build_no_redirect_direct_client()?;
        let mut state = PROXY_STATE
            .write()
            .map_err(|_| "Failed to update HTTP client state: lock poisoned".to_string())?;
        if state.generation != generation {
            continue;
        }
        return Ok(state.direct_no_redirect.get_or_insert(client).clone());
    }
}

fn effective_system_proxy_for_cache(url: &str) -> Option<String> {
    system_proxy_url_for(url).filter(|proxy| !proxy_points_to_loopback(proxy))
}

/// 每次新建、不复用连接池且强制 HTTP/1.1 的不跟随重定向直连客户端（用量探测抗 H2/TLS 抖动与死代理回退）。
pub(crate) fn fresh_usage_http1_direct(connect_timeout: Duration) -> Result<Client, String> {
    base_http1_builder()
        .connect_timeout(connect_timeout)
        .no_proxy()
        .pool_max_idle_per_host(0)
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| format!("Failed to build HTTP client: {e}"))
}

/// 每次新建、不复用连接池且强制 HTTP/1.1 的不跟随重定向客户端（按最新代理配置，用量探测重试/对冲专用）。
pub(crate) fn fresh_usage_http1_for_url(
    url: &str,
    connect_timeout: Duration,
) -> Result<Client, String> {
    if is_loopback_url(url) {
        return fresh_usage_http1_direct(connect_timeout);
    }
    let builder = base_http1_builder()
        .connect_timeout(connect_timeout)
        .pool_max_idle_per_host(0)
        .redirect(reqwest::redirect::Policy::none());
    if let Some(explicit) = get_current_proxy_url() {
        return build_client_from(builder, Some(&explicit));
    }
    match effective_system_proxy_for_cache(url) {
        Some(sys_proxy) => build_client_from(builder, Some(&sys_proxy)),
        None => {
            #[cfg(windows)]
            {
                builder
                    .no_proxy()
                    .build()
                    .map_err(|e| format!("Failed to build HTTP client: {e}"))
            }
            #[cfg(not(windows))]
            {
                build_client_from(builder, None)
            }
        }
    }
}

/// 不跟随重定向的客户端，代理设置与全局客户端一致。带自定义凭据请求头（如 `x-dsh-auth-token`）
/// 的请求用它：reqwest 跨主机重定向时只剥掉标准认证头，自定义头会被带到新主机。
pub fn no_redirect() -> Result<Client, String> {
    get_or_init_secondary(SecondarySlot::NoRedirect)
}

/// 只走 https 的客户端（跳转到 http 直接报错），代理设置与全局客户端一致。
/// 带 `Authorization` 的请求用它：reqwest 只在换主机或换端口时去掉认证头，同主机
/// 同端口从 https 跳到 http（非默认端口时会发生）会把凭据明文发出去。
pub fn https_only() -> Result<Client, String> {
    get_or_init_secondary(SecondarySlot::HttpsOnly)
}

/// A one-off no-redirect client for an explicit proxy (`None` follows the system
/// proxy), leaving the saved global proxy untouched.
pub(crate) fn no_redirect_with_proxy(
    proxy_url: Option<&str>,
    timeout: Duration,
) -> Result<Client, String> {
    build_client_from(
        base_builder()
            .timeout(timeout)
            .connect_timeout(timeout.min(Duration::from_secs(5)))
            .redirect(reqwest::redirect::Policy::none()),
        proxy_url,
    )
}

/// 用调用方自己的参数建客户端，代理规则同 [`get_for_url`]：本机地址直连，其余走设置里的
/// 全局代理，没配时跟随系统代理。
pub(crate) fn build_for_url(builder: reqwest::ClientBuilder, url: &str) -> Result<Client, String> {
    if is_loopback_url(url) {
        return builder
            .no_proxy()
            .build()
            .map_err(|e| format!("Failed to build HTTP client: {e}"));
    }
    build_client_from(builder, get_current_proxy_url().as_deref())
}

/// 不跟随重定向、按目标地址选代理的客户端：本机地址直连，其余跟随显式代理或实时系统代理快照。
pub fn no_redirect_for_url(url: &str) -> Result<Client, String> {
    if is_loopback_url(url) {
        return direct_no_redirect_client();
    }
    refresh_or_schedule_system_proxy_check();
    loop {
        // 锁外解析系统代理，避免持 PROXY_STATE 读锁期间读环境变量/注册表
        let live_sys = effective_system_proxy_for_cache(url);
        let (generation, explicit_proxy) = {
            let state = PROXY_STATE
                .read()
                .map_err(|_| "Failed to read HTTP client state: lock poisoned".to_string())?;
            if let Some(ref explicit) = state.proxy_url {
                if let Some(client) = state.no_redirect.as_ref() {
                    return Ok(client.clone());
                }
                (state.generation, Some(explicit.clone()))
            } else {
                if let Some(client) = state
                    .no_redirect_by_proxy
                    .as_ref()
                    .and_then(|map| map.get(&live_sys))
                {
                    return Ok(client.clone());
                }
                (state.generation, None)
            }
        };

        let client = if let Some(ref explicit) = explicit_proxy {
            build_no_redirect_client(Some(explicit))?
        } else {
            match live_sys.as_deref() {
                Some(sys_proxy) => build_no_redirect_client(Some(sys_proxy))?,
                None => {
                    #[cfg(windows)]
                    {
                        build_no_redirect_direct_client()?
                    }
                    #[cfg(not(windows))]
                    {
                        build_no_redirect_client(None)?
                    }
                }
            }
        };

        let mut state = PROXY_STATE
            .write()
            .map_err(|_| "Failed to update HTTP client state: lock poisoned".to_string())?;
        if state.generation != generation {
            continue;
        }
        if explicit_proxy.is_some() {
            state.no_redirect = Some(client.clone());
        } else {
            let map = state.no_redirect_by_proxy.get_or_insert_with(HashMap::new);
            if !map.contains_key(&live_sys) && map.len() >= NO_REDIRECT_BY_PROXY_MAX_ENTRIES {
                map.clear();
            }
            map.entry(live_sys).or_insert_with(|| client.clone());
        }
        return Ok(client);
    }
}

/// 死代理回退用的不跟随重定向直连客户端。
pub(crate) fn direct_no_redirect_client_for_fallback() -> Result<Client, String> {
    direct_no_redirect_client()
}

/// 错误链中是否包含 `ConnectionRefused`。
pub(crate) fn is_connection_refused_error(err: &(dyn std::error::Error + 'static)) -> bool {
    let mut current: Option<&(dyn std::error::Error + 'static)> = Some(err);
    while let Some(e) = current {
        if let Some(io_err) = e.downcast_ref::<std::io::Error>() {
            if io_err.kind() == std::io::ErrorKind::ConnectionRefused {
                return true;
            }
        }
        current = e.source();
    }
    false
}

/// 当目标 URL 正在走本地代理（`127.0.0.1` / `localhost` / `::1`）且请求在连接阶段被拒绝时，
/// 允许受控回退到直连（例如本地代理软件已退出但系统代理尚未关闭）。
pub(crate) fn should_fallback_to_direct_on_proxy_error(
    target_url: &str,
    err: &reqwest::Error,
) -> bool {
    if !err.is_connect() || !is_connection_refused_error(err) {
        return false;
    }
    should_fallback_to_direct_for_proxy_url(effective_proxy_url_for(target_url).as_deref(), true)
}

fn should_fallback_to_direct_for_proxy_url(
    effective_proxy: Option<&str>,
    is_conn_refused: bool,
) -> bool {
    is_conn_refused && effective_proxy.is_some_and(is_loopback_url)
}

/// 按指定代理地址和超时构建一次性客户端（设置页“测试连接”使用），
/// 代理校验与 `socks5` 远程解析语义和全局客户端保持一致。
#[allow(dead_code)]
pub(crate) fn temporary_client_with_proxy(
    proxy_url: &str,
    timeout: Duration,
) -> Result<Client, String> {
    build_client_from(
        base_builder().timeout(timeout).connect_timeout(timeout),
        Some(proxy_url),
    )
}

/// 构建 HTTP 客户端
fn build_client(proxy_url: Option<&str>) -> Result<Client, String> {
    build_client_from(base_builder(), proxy_url)
}

pub(crate) fn build_client_from(
    mut builder: reqwest::ClientBuilder,
    proxy_url: Option<&str>,
) -> Result<Client, String> {
    // 有代理地址则使用代理，否则跟随系统代理
    if let Some(url) = proxy_url {
        // 先验证 URL 格式和 scheme
        let parsed = url::Url::parse(url).map_err(|e| format!("Invalid proxy URL: {e}"))?;

        let scheme = parsed.scheme();
        if !["http", "https", "socks5", "socks5h"].contains(&scheme) {
            return Err(format!(
                "Invalid proxy scheme '{}' in URL '{}'. Supported: http, https, socks5, socks5h",
                scheme,
                mask_url(url)
            ));
        }

        // socks5 语义下 reqwest 在本地解析目标域名，只把 IP 字面量交给代理；
        // http(s):// 的 CONNECT 与 socks5h:// 都把域名交给代理。同一代理端口因 scheme
        // 不同会走出两种分流结果，因此统一按远程解析发出（保存的 URL 保持原样）。
        let effective = with_remote_dns(parsed);
        let proxy = reqwest::Proxy::all(effective.as_str())
            .map_err(|e| format!("Invalid proxy URL '{}': {}", mask_url(url), e))?;
        builder = builder.proxy(proxy);
        log::debug!(
            "[GlobalProxy] Proxy configured: {}",
            mask_url(effective.as_str())
        );
    } else {
        // 未设置全局代理时，让 reqwest 自动检测系统代理（环境变量）
        // 若系统代理指向本机，禁用系统代理避免自环
        if system_proxy_points_to_loopback() {
            builder = builder.no_proxy();
            log::warn!(
                "[GlobalProxy] System proxy points to localhost, bypassing to avoid recursion"
            );
        } else {
            log::debug!("[GlobalProxy] Following system proxy (no explicit proxy configured)");
        }
    }

    builder
        .build()
        .map_err(|e| format!("Failed to build HTTP client: {e}"))
}

/// 把 `socks5://` 改写为 `socks5h://`（目标域名交给代理解析），其余 scheme 原样返回。
///
/// 只影响交给 reqwest 的地址，不改变保存的原始代理配置。
fn with_remote_dns(mut proxy: url::Url) -> url::Url {
    if proxy.scheme() == "socks5" {
        let _ = proxy.set_scheme("socks5h");
    }
    proxy
}

/// 后台启动的 CLI 访问 `target` 时该用的代理：设置里的全局代理，没配时跟随系统代理。
///
/// Claude Code、agy 只认 `HTTPS_PROXY` 这类环境变量，不读 macOS / Windows 的系统代理设置；
/// 不替它们取出来，浏览器和 CC Switch 走代理、它们却直连（#11062）。
pub(crate) fn subprocess_proxy_url(target: &'static str) -> Option<String> {
    get_current_proxy_url().or_else(|| system_proxy_url(target))
}

/// 系统设置里的代理，读法和 reqwest 跟随系统代理时相同。环境变量里已经有代理时返回
/// `None`：子进程会继承到，不去覆盖。
fn system_proxy_url(target: &'static str) -> Option<String> {
    if PROXY_ENV_KEYS
        .iter()
        .any(|key| env::var_os(key).is_some_and(|value| !value.is_empty()))
    {
        return None;
    }
    proxy_from_matcher(&Matcher::from_system(), target)
}

fn proxy_from_matcher(matcher: &Matcher, target: &'static str) -> Option<String> {
    let proxy = matcher.intercept(&http::Uri::from_static(target))?;
    let url = proxy.uri().to_string().trim_end_matches('/').to_string();
    // 指向 CC Switch 自己端口的不传，和应用内请求一样避免自环
    (!proxy_points_to_loopback(&url)).then_some(url)
}

fn system_proxy_points_to_loopback() -> bool {
    if PROXY_ENV_KEYS
        .iter()
        .filter_map(|key| env::var(key).ok())
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .any(|value| proxy_points_to_loopback(&value))
    {
        return true;
    }

    #[cfg(windows)]
    {
        use winreg::enums::HKEY_CURRENT_USER;
        use winreg::RegKey;

        if let Ok(key) = RegKey::predef(HKEY_CURRENT_USER)
            .open_subkey("Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings")
        {
            let enabled: u32 = key.get_value("ProxyEnable").unwrap_or(0);
            if enabled == 1 {
                if let Ok(server) = key.get_value::<String, _>("ProxyServer") {
                    for candidate in ["https", "http", "other"] {
                        if let Some(parsed) = parse_windows_proxy_server(&server, candidate) {
                            if proxy_points_to_loopback(&parsed) {
                                return true;
                            }
                        }
                    }
                }
            }
        }
    }

    false
}

fn proxy_points_to_loopback(value: &str) -> bool {
    // 检查是否指向 CC Switch 自己的代理端口
    // 只有指向自己的代理才需要跳过，避免递归
    fn is_cc_switch_proxy_port(port: Option<u16>) -> bool {
        let cc_switch_port = get_proxy_port();
        port == Some(cc_switch_port)
    }

    if let Ok(parsed) = url::Url::parse(value) {
        if let Some(host) = parsed.host_str() {
            // 只有当主机是 loopback 且端口是 CC Switch 的端口时才返回 true
            return host_is_loopback(host) && is_cc_switch_proxy_port(parsed.port());
        }
        return false;
    }

    let with_scheme = format!("http://{value}");
    if let Ok(parsed) = url::Url::parse(&with_scheme) {
        if let Some(host) = parsed.host_str() {
            return host_is_loopback(host) && is_cc_switch_proxy_port(parsed.port());
        }
    }

    false
}

/// 隐藏 URL 中的敏感信息（用于日志）
pub fn mask_url(url: &str) -> String {
    if let Ok(parsed) = url::Url::parse(url) {
        // 隐藏用户名和密码，保留 scheme、host 和端口
        let host = parsed.host_str().unwrap_or("?");
        match parsed.port() {
            Some(port) => format!("{}://{}:{}", parsed.scheme(), host, port),
            None => format!("{}://{}", parsed.scheme(), host),
        }
    } else {
        // 无法定位凭据边界时，连 URL 前缀也不能写入日志。
        "<invalid URL>".to_string()
    }
}

/// 代理环境变量是进程级的：改它的测试要拿这把锁，并标记 `#[serial_test::serial]`
#[cfg(test)]
pub(crate) fn lock_proxy_env() -> std::sync::MutexGuard<'static, ()> {
    static LOCK: OnceLock<std::sync::Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| std::sync::Mutex::new(()))
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// 代理相关测试的夹具
#[cfg(test)]
pub(crate) mod test_support {
    use super::{apply_proxy, get_current_proxy_url, lock_proxy_env};
    use crate::test_support::EnvVars;
    use std::sync::MutexGuard;

    const PROXY_KEYS: [&str; 6] = [
        "HTTP_PROXY",
        "http_proxy",
        "HTTPS_PROXY",
        "https_proxy",
        "ALL_PROXY",
        "all_proxy",
    ];
    const BYPASS_KEYS: [&str; 2] = ["NO_PROXY", "no_proxy"];

    /// 用环境变量模拟系统代理的来去：reqwest 优先读环境变量里的代理，其次才是系统设置
    ///
    /// Drop 时还原环境变量和全局代理配置。
    pub(crate) struct SystemProxyEnv {
        _lock: MutexGuard<'static, ()>,
        vars: Option<EnvVars>,
        previous_proxy_url: Option<String>,
    }

    impl SystemProxyEnv {
        /// 进入「没有系统代理」的状态
        pub(crate) fn enter() -> Self {
            let env = Self {
                _lock: lock_proxy_env(),
                vars: Some(
                    PROXY_KEYS
                        .iter()
                        .chain(BYPASS_KEYS.iter())
                        .fold(EnvVars::new(), |vars, key| vars.remove(key)),
                ),
                previous_proxy_url: get_current_proxy_url(),
            };
            env.set(None);
            env
        }

        /// 切换「系统代理」：`None` 表示代理已退出
        ///
        /// 没有代理时把所有地址放进 NO_PROXY：测试机上可能真开着系统代理，这样请求一定直连。
        pub(crate) fn set(&self, proxy: Option<&str>) {
            std::env::remove_var("NO_PROXY");
            match proxy {
                Some(proxy) => std::env::set_var("HTTP_PROXY", proxy),
                None => std::env::set_var("NO_PROXY", "0.0.0.0/0,::/0"),
            }
        }
    }

    impl Drop for SystemProxyEnv {
        fn drop(&mut self) {
            // 先还原环境变量再重建全局客户端，别把测试里的代理状态带出去
            drop(self.vars.take());
            let _ = apply_proxy(self.previous_proxy_url.as_deref());
        }
    }

    /// 起一个只回 200 的一次性本机 HTTP 服务（最多 4 个连接），返回它的地址
    pub(crate) fn spawn_ok_server() -> String {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            for stream in listener.incoming().take(4) {
                let Ok(mut stream) = stream else {
                    continue;
                };
                let mut buf = [0u8; 1024];
                let _ = stream.read(&mut buf);
                let _ = stream.write_all(
                    b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok",
                );
            }
        });
        format!("http://{addr}")
    }
}

#[cfg(test)]
mod tests {
    use super::test_support::spawn_ok_server;
    use super::*;
    use crate::proxy::error::{classify_reqwest_error, NetworkErrorKind};

    #[test]
    fn test_resolve_upstream_proxy_precedence() {
        let global = Some("http://127.0.0.1:7890".to_string());
        let provider = Some("socks5://10.0.0.2:1080");
        let remote = "https://api.example.com/v1/messages";

        // 全局代理优先于供应商代理
        assert_eq!(
            resolve_upstream_proxy(remote, global.clone(), provider),
            global
        );
        // 无全局代理时使用供应商代理
        assert_eq!(
            resolve_upstream_proxy(remote, None, provider),
            Some("socks5://10.0.0.2:1080".to_string())
        );
        // 空白供应商代理视为未设置
        assert_eq!(resolve_upstream_proxy(remote, None, Some("  ")), None);
        // 本机地址始终直连
        assert_eq!(
            resolve_upstream_proxy("http://localhost:11434/v1", None, provider),
            None
        );
    }

    #[tokio::test]
    async fn test_scope_provider_proxy_is_task_local() {
        assert_eq!(scoped_provider_proxy(), None);
        scope_provider_proxy(Some(" socks5://10.0.0.2:1080 "), async {
            assert_eq!(
                scoped_provider_proxy(),
                Some("socks5://10.0.0.2:1080".to_string())
            );
        })
        .await;
        scope_provider_proxy(Some("  "), async {
            assert_eq!(scoped_provider_proxy(), None);
        })
        .await;
        assert_eq!(scoped_provider_proxy(), None);
    }

    #[test]
    fn test_mask_url() {
        assert_eq!(mask_url("http://127.0.0.1:7890"), "http://127.0.0.1:7890");
        assert_eq!(
            mask_url("http://user:pass@127.0.0.1:7890"),
            "http://127.0.0.1:7890"
        );
        assert_eq!(
            mask_url("socks5://admin:secret@proxy.example.com:1080"),
            "socks5://proxy.example.com:1080"
        );
        // 无端口的 URL 不应显示 ":?"
        assert_eq!(
            mask_url("http://proxy.example.com"),
            "http://proxy.example.com"
        );
        assert_eq!(
            mask_url("https://user:pass@proxy.example.com"),
            "https://proxy.example.com"
        );
    }

    #[test]
    fn test_mask_url_hides_unparseable_input() {
        // 包括曾在截断时切到多字节字符中间的输入，以及含凭据的畸形地址。
        for bad in [
            "这是一个无效的代理地址不能解析",
            "http://alice:supersecret@bad host:7890",
            "http://user:pass@",
            "socks5://user:pass@host:bad",
        ] {
            let masked = mask_url(bad);
            assert_eq!(masked, "<invalid URL>");
            assert!(!masked.contains("alice"));
            assert!(!masked.contains("supersecret"));
        }
    }

    #[test]
    fn test_is_loopback_url() {
        for url in [
            "http://localhost:11434",
            "http://LOCALHOST",
            "http://localhost./v1",
            "http://127.0.0.1:1234/v1",
            "http://127.1.2.3",
            "http://[::1]:8000",
            "http://[::ffff:127.0.0.1]:8000",
            "http://foo.localhost",
            "https://Api.LocalHost:8443/v1",
        ] {
            assert!(is_loopback_url(url), "{url} should be loopback");
        }
        for url in [
            "http://192.168.1.10:11434",
            "http://10.0.0.2",
            "https://example.com",
            "https://localhost.evil.com",
            "https://evillocalhost",
            "http://[::2]",
            "localhost:11434",
            "",
        ] {
            assert!(!is_loopback_url(url), "{url} should not be loopback");
        }
    }

    #[test]
    fn test_resolve_upstream_proxy_skips_loopback() {
        let current = Some("http://127.0.0.1:7890".to_string());
        assert_eq!(
            resolve_upstream_proxy("http://localhost:11434/v1/messages", current.clone(), None),
            None
        );
        assert_eq!(
            resolve_upstream_proxy(
                "http://127.0.0.1:1234/v1/chat/completions",
                current.clone(),
                None
            ),
            None
        );
        assert_eq!(
            resolve_upstream_proxy("https://api.example.com/v1/messages", current.clone(), None),
            current
        );
        assert_eq!(
            resolve_upstream_proxy("https://api.example.com/v1/messages", None, None),
            None
        );
    }

    #[tokio::test]
    async fn test_loopback_target_bypasses_unreachable_proxy() {
        let url = spawn_ok_server();
        // 代理指向一个连不上的端口：经代理的客户端连本机服务也会失败（缺口本身）
        let proxied = build_client(Some("http://127.0.0.1:1")).unwrap();
        assert!(proxied
            .get(&url)
            .timeout(Duration::from_secs(5))
            .send()
            .await
            .is_err());
        // 本机地址选到的直连客户端不受代理影响
        assert!(is_loopback_url(&url));
        let (proxy_url, client) = upstream_for_url(&url);
        assert!(proxy_url.is_none());
        let resp = client
            .get(&url)
            .timeout(Duration::from_secs(5))
            .send()
            .await
            .expect("direct client should reach the local server");
        assert_eq!(resp.status().as_u16(), 200);
    }

    #[test]
    fn test_with_remote_dns_rewrites_socks5() {
        let url = url::Url::parse("socks5://127.0.0.1:1080").unwrap();
        assert_eq!(with_remote_dns(url).as_str(), "socks5h://127.0.0.1:1080");

        // 凭据等其他部分保持不变
        let url = url::Url::parse("socks5://user:pass@proxy.example.com:1080").unwrap();
        assert_eq!(
            with_remote_dns(url).as_str(),
            "socks5h://user:pass@proxy.example.com:1080"
        );
    }

    #[test]
    fn test_with_remote_dns_keeps_other_schemes() {
        for raw in [
            "socks5h://127.0.0.1:1080",
            "http://127.0.0.1:7890",
            "https://proxy.example.com:443",
        ] {
            let url = url::Url::parse(raw).unwrap();
            assert_eq!(with_remote_dns(url), url::Url::parse(raw).unwrap());
        }
    }

    #[tokio::test]
    async fn socks5_clients_send_target_hostname_to_proxy() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let proxy = format!("socks5://{}", listener.local_addr().unwrap());
        let timeout = Duration::from_secs(5);
        for client in [
            build_client(Some(&proxy)).unwrap(),
            temporary_client_with_proxy(&proxy, timeout).unwrap(),
        ] {
            // localhost 本地可解析；若退回本地 DNS，CONNECT 里会是 IP 而不是域名。
            let request = client.head("https://localhost/").timeout(timeout).send();
            let check_connect = async {
                let (mut stream, _) = listener.accept().await.unwrap();
                let mut greeting = [0; 3];
                stream.read_exact(&mut greeting).await.unwrap();
                assert_eq!(greeting, [5, 1, 0]);
                stream.write_all(&[5, 0]).await.unwrap();

                let mut header = [0; 4];
                stream.read_exact(&mut header).await.unwrap();
                assert_eq!(header, [5, 1, 0, 3], "expected a domain in SOCKS5 CONNECT");
                let mut host = vec![0; stream.read_u8().await.unwrap() as usize];
                stream.read_exact(&mut host).await.unwrap();
                assert_eq!(host, b"localhost");
            };
            // 只检查握手，不建立到目标的连接。
            tokio::select! {
                () = check_connect => {}
                result = request => panic!("request ended before SOCKS5 CONNECT: {result:?}"),
            }
        }
    }

    #[test]
    fn malformed_proxy_url_does_not_expose_credentials() {
        let url = "socks5://user:pass@127.0.0.1:invalid";
        let error = build_client(Some(url)).expect_err("invalid port should be rejected");
        assert!(error.contains("Invalid proxy URL"));
        assert!(!error.contains("user") && !error.contains("pass"));
    }

    #[test]
    fn test_build_client_direct() {
        let result = build_client(None);
        assert!(result.is_ok());
    }

    #[test]
    fn test_build_client_invalid_url() {
        // reqwest::Proxy::all 对某些无效 URL 不会立即报错
        // 使用明确无效的 scheme 来触发错误
        let result = build_client(Some("invalid-scheme://127.0.0.1:7890"));
        assert!(result.is_err(), "Should reject invalid proxy scheme");
    }

    #[test]
    #[serial_test::serial]
    fn test_proxy_points_to_loopback() {
        // 设置 CC Switch 代理端口为 15721（默认值）
        set_proxy_port(15721);

        // 只有指向 CC Switch 自己端口的 loopback 地址才返回 true
        assert!(proxy_points_to_loopback("http://127.0.0.1:15721"));
        assert!(proxy_points_to_loopback("socks5://localhost:15721"));
        assert!(proxy_points_to_loopback("127.0.0.1:15721"));

        // 其他 loopback 端口不应该被跳过（允许使用其他本地代理工具）
        assert!(!proxy_points_to_loopback("http://127.0.0.1:7890"));
        assert!(!proxy_points_to_loopback("socks5://localhost:1080"));

        // 非 loopback 地址不应该被跳过
        assert!(!proxy_points_to_loopback("http://192.168.1.10:7890"));
        assert!(!proxy_points_to_loopback("http://192.168.1.10:15721"));
    }

    #[test]
    #[serial_test::serial]
    fn test_system_proxy_points_to_loopback() {
        let _guard = lock_proxy_env();

        // 设置 CC Switch 代理端口
        set_proxy_port(15721);

        let keys = [
            "HTTP_PROXY",
            "http_proxy",
            "HTTPS_PROXY",
            "https_proxy",
            "ALL_PROXY",
            "all_proxy",
        ];

        for key in &keys {
            std::env::remove_var(key);
        }

        // 指向 CC Switch 端口的代理应该被跳过
        std::env::set_var("HTTP_PROXY", "http://127.0.0.1:15721");
        assert!(system_proxy_points_to_loopback());

        // 指向其他端口的本地代理不应该被跳过
        std::env::set_var("HTTP_PROXY", "http://127.0.0.1:7890");
        assert!(!system_proxy_points_to_loopback());

        // 非 loopback 地址不应该被跳过
        std::env::set_var("HTTP_PROXY", "http://10.0.0.2:7890");
        assert!(!system_proxy_points_to_loopback());

        for key in &keys {
            std::env::remove_var(key);
        }
    }

    #[test]
    #[serial_test::serial]
    fn test_subprocess_proxy_follows_system_proxy_when_unset() {
        const TARGET: &str = "https://platform.claude.com/";
        let _env = test_support::SystemProxyEnv::enter();
        let from = |proxy: &str| {
            proxy_from_matcher(
                &Matcher::builder()
                    .https(proxy.to_string())
                    .no("bypass.example")
                    .build(),
                TARGET,
            )
        };

        // macOS 的系统代理读出来是不带协议的 host:port
        assert_eq!(
            from("127.0.0.1:7890").as_deref(),
            Some("http://127.0.0.1:7890")
        );
        assert_eq!(from(""), None);
        // 指向 CC Switch 自己的端口
        assert_eq!(from(&format!("127.0.0.1:{}", get_proxy_port())), None);
        // 系统设置里排除了这个地址
        assert_eq!(
            proxy_from_matcher(
                &Matcher::builder()
                    .https("127.0.0.1:7890")
                    .no("claude.com")
                    .build(),
                TARGET,
            ),
            None
        );

        // 环境变量里的代理由子进程继承，不覆盖；全局代理优先
        let _inherited =
            crate::test_support::EnvVars::new().set("HTTPS_PROXY", "http://127.0.0.1:7891");
        assert_eq!(subprocess_proxy_url(TARGET), None);
        apply_proxy(Some("http://127.0.0.1:7892")).unwrap();
        assert_eq!(
            subprocess_proxy_url(TARGET).as_deref(),
            Some("http://127.0.0.1:7892")
        );
    }

    #[tokio::test]
    #[serial_test::serial]
    async fn test_no_redirect_for_url_reuses_keep_alive_connection() {
        use std::sync::{
            atomic::{AtomicUsize, Ordering},
            Arc,
        };
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let accepts = Arc::new(AtomicUsize::new(0));
        let accepts_srv = accepts.clone();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            loop {
                let Ok((mut stream, _)) = listener.accept().await else {
                    break;
                };
                accepts_srv.fetch_add(1, Ordering::SeqCst);
                tokio::spawn(async move {
                    let mut buf = [0u8; 1024];
                    while let Ok(n) = stream.read(&mut buf).await {
                        if n == 0 {
                            break;
                        }
                        let resp =
                            b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: keep-alive\r\n\r\nok";
                        if stream.write_all(resp).await.is_err() {
                            break;
                        }
                    }
                });
            }
        });

        let url = format!("http://{addr}/ping");
        for _ in 0..10 {
            let body = no_redirect_for_url(&url)
                .unwrap()
                .get(&url)
                .send()
                .await
                .unwrap()
                .bytes()
                .await
                .unwrap();
            assert_eq!(body.as_ref(), b"ok");
        }
        server.abort();

        assert!(
            accepts.load(Ordering::SeqCst) <= 2,
            "cached no_redirect_for_url client should reuse keep-alive TCP connection"
        );
    }

    #[tokio::test]
    #[serial_test::serial]
    async fn test_no_redirect_for_url_rebuilds_when_env_proxy_changes() {
        let prev_https = std::env::var("HTTPS_PROXY").ok();
        let prev_lower = std::env::var("https_proxy").ok();
        let prev_all = std::env::var("ALL_PROXY").ok();
        let prev_all_lower = std::env::var("all_proxy").ok();
        unsafe {
            std::env::remove_var("https_proxy");
            std::env::remove_var("ALL_PROXY");
            std::env::remove_var("all_proxy");
            std::env::set_var("HTTPS_PROXY", "http://127.0.0.1:19991");
        }
        let _ = apply_proxy(None);
        let _ = no_redirect_for_url("https://sub2api.luchikey.com/v1/usage").unwrap();
        assert!(PROXY_STATE
            .read()
            .unwrap()
            .no_redirect_by_proxy
            .as_ref()
            .is_some_and(|m| m.contains_key(&Some("http://127.0.0.1:19991".to_string()))));
        // 确认 no_redirect() 与 no_redirect_for_url() 槽位隔离
        assert!(PROXY_STATE.read().unwrap().no_redirect.is_none());

        unsafe {
            std::env::set_var("HTTPS_PROXY", "http://127.0.0.1:19992");
        }
        invalidate_system_proxy_cache();
        let _ = no_redirect_for_url("https://sub2api.luchikey.com/v1/usage").unwrap();
        assert!(PROXY_STATE
            .read()
            .unwrap()
            .no_redirect_by_proxy
            .as_ref()
            .is_some_and(|m| m.contains_key(&Some("http://127.0.0.1:19992".to_string()))));

        unsafe {
            std::env::set_var("NO_PROXY", "noproxy.luchikey.test");
        }
        invalidate_system_proxy_cache();
        let _ = no_redirect_for_url("https://noproxy.luchikey.test/v1/usage").unwrap();
        assert!(PROXY_STATE
            .read()
            .unwrap()
            .no_redirect_by_proxy
            .as_ref()
            .is_some_and(|m| m.contains_key(&None)));
        // no_redirect() 仍独立存在，不会被 no_redirect_for_url() 的 None 槽覆盖
        let _ = no_redirect().unwrap();
        assert!(PROXY_STATE.read().unwrap().no_redirect.is_some());
        unsafe {
            std::env::remove_var("NO_PROXY");
        }

        unsafe {
            match prev_https {
                Some(v) => std::env::set_var("HTTPS_PROXY", v),
                None => std::env::remove_var("HTTPS_PROXY"),
            }
            match prev_lower {
                Some(v) => std::env::set_var("https_proxy", v),
                None => std::env::remove_var("https_proxy"),
            }
            match prev_all {
                Some(v) => std::env::set_var("ALL_PROXY", v),
                None => std::env::remove_var("ALL_PROXY"),
            }
            match prev_all_lower {
                Some(v) => std::env::set_var("all_proxy", v),
                None => std::env::remove_var("all_proxy"),
            }
        }
        let _ = apply_proxy(None);
    }

    #[test]
    fn resolves_env_proxy_and_respects_no_proxy_and_windows_rules() {
        let map = |pairs: &[(&str, &str)]| {
            let entries: Vec<(String, String)> = pairs
                .iter()
                .map(|(k, v)| ((*k).to_string(), (*v).to_string()))
                .collect();
            move |key: &str| {
                entries
                    .iter()
                    .find(|(k, _)| k == key)
                    .map(|(_, v)| v.clone())
            }
        };

        assert_eq!(
            resolve_env_proxy_with(
                "https://api.openai.com/v1/responses",
                map(&[("HTTPS_PROXY", "127.0.0.1:7890")])
            ),
            Some("http://127.0.0.1:7890".to_string())
        );
        assert_eq!(
            resolve_env_proxy_with(
                "https://sub2api.internal.local/v1/messages",
                map(&[
                    ("HTTPS_PROXY", "http://127.0.0.1:7890"),
                    ("NO_PROXY", ".internal.local,example.com"),
                ])
            ),
            None
        );

        assert_eq!(
            parse_windows_proxy_server("http=127.0.0.1:7890;https=127.0.0.1:7891", "https"),
            Some("http://127.0.0.1:7891".to_string())
        );
        assert_eq!(
            parse_windows_proxy_server("socks=127.0.0.1:1080", "https"),
            Some("socks5://127.0.0.1:1080".to_string())
        );
        assert!(windows_proxy_override_matches(
            "http://intranet/api",
            "<local>"
        ));
        assert!(windows_proxy_override_matches(
            "https://api.corp.local",
            "*.corp.local"
        ));
        assert!(!windows_proxy_override_matches(
            "https://api.anthropic.com",
            "<local>;*.corp.local"
        ));
    }

    #[test]
    #[serial_test::serial]
    fn effective_proxy_url_for_skips_loopback_and_self_port() {
        let _env = test_support::SystemProxyEnv::enter();
        set_proxy_port(15721);
        for key in [
            "HTTP_PROXY",
            "http_proxy",
            "HTTPS_PROXY",
            "https_proxy",
            "ALL_PROXY",
            "all_proxy",
            "NO_PROXY",
            "no_proxy",
        ] {
            std::env::remove_var(key);
        }
        std::env::set_var("HTTPS_PROXY", "http://127.0.0.1:15721");
        assert_eq!(
            effective_proxy_url_for("https://api.anthropic.com/v1/messages"),
            None
        );

        std::env::set_var("HTTPS_PROXY", "http://127.0.0.1:7890");
        assert_eq!(
            effective_proxy_url_for("https://api.anthropic.com/v1/messages"),
            Some("http://127.0.0.1:7890".to_string())
        );
        assert_eq!(
            effective_proxy_url_for("http://127.0.0.1:11434/v1/messages"),
            None
        );

        for key in ["HTTPS_PROXY", "NO_PROXY"] {
            std::env::remove_var(key);
        }
    }

    #[test]
    #[serial_test::serial]
    fn test_secondary_clients_lazy_init_and_invalidate_on_proxy_change() {
        // 先确保全局客户端处于直连态；辅助槽位应保持未构建
        apply_proxy(None).expect("reset proxy to direct");
        let gen_before = {
            let state = PROXY_STATE.read().unwrap();
            assert!(state.no_redirect.is_none());
            assert!(state.https_only.is_none());
            state.generation
        };

        // 首次调用按需构建对应槽位，不触碰另一个槽位
        let _ = no_redirect().expect("lazy build no_redirect");
        {
            let state = PROXY_STATE.read().unwrap();
            assert!(state.no_redirect.is_some());
            assert!(state.https_only.is_none());
        }

        let _ = https_only().expect("lazy build https_only");
        {
            let state = PROXY_STATE.read().unwrap();
            assert!(state.no_redirect.is_some());
            assert!(state.https_only.is_some());
        }

        // 无效代理 URL 不能破坏现有缓存与代理记录
        assert!(apply_proxy(Some("://bad-proxy")).is_err());
        {
            let state = PROXY_STATE.read().unwrap();
            assert_eq!(state.generation, gen_before);
            assert!(state.no_redirect.is_some());
            assert!(state.https_only.is_some());
        }

        // 切换有效代理后递增代际并清空辅助槽位，后续首次调用按新代理重建
        apply_proxy(Some("http://127.0.0.1:7890")).expect("apply valid proxy");
        {
            let state = PROXY_STATE.read().unwrap();
            assert_eq!(state.generation, gen_before.wrapping_add(1));
            assert_eq!(state.proxy_url.as_deref(), Some("http://127.0.0.1:7890"));
            assert!(state.no_redirect.is_none());
            assert!(state.https_only.is_none());
        }

        let _ = no_redirect().expect("rebuild no_redirect with new proxy");
        assert!(PROXY_STATE.read().unwrap().no_redirect.is_some());

        // 还原直连状态，避免影响同进程其他测试
        apply_proxy(None).expect("restore direct proxy");
    }

    #[test]
    fn test_system_proxy_snapshot_detects_changes() {
        let base = SystemProxySnapshot {
            env_http: None,
            env_https: None,
            env_all: None,
            env_no_proxy: None,
            win_proxy_enable: Some(0),
            win_proxy_server: None,
            win_proxy_override: None,
            macos_proxy: None,
        };
        let mut enabled = base.clone();
        enabled.win_proxy_enable = Some(1);
        enabled.win_proxy_server = Some("127.0.0.1:7890".to_string());
        assert_ne!(base, enabled);

        let mut env_changed = base.clone();
        env_changed.env_https = Some("http://127.0.0.1:7890".to_string());
        assert_ne!(base, env_changed);
    }

    #[test]
    fn test_dead_local_proxy_fallback_policy() {
        assert!(should_fallback_to_direct_for_proxy_url(
            Some("http://127.0.0.1:7890"),
            true
        ));
        assert!(should_fallback_to_direct_for_proxy_url(
            Some("socks5://localhost:1080"),
            true
        ));
        assert!(!should_fallback_to_direct_for_proxy_url(
            Some("http://proxy.corp.example:8080"),
            true
        ));
        assert!(!should_fallback_to_direct_for_proxy_url(
            Some("http://127.0.0.1:7890"),
            false
        ));
        assert!(!should_fallback_to_direct_for_proxy_url(None, true));

        let refused = std::io::Error::new(std::io::ErrorKind::ConnectionRefused, "refused");
        assert!(is_connection_refused_error(&refused));
        let timed_out = std::io::Error::new(std::io::ErrorKind::TimedOut, "timeout");
        assert!(!is_connection_refused_error(&timed_out));
    }

    #[test]
    fn base_builder_builds_with_h2_keepalive_and_pool_tuning() {
        const {
            assert!(POOL_MAX_IDLE_PER_HOST >= 16);
        }
        assert!(POOL_IDLE_TIMEOUT >= Duration::from_secs(90));
        assert_eq!(TCP_KEEPALIVE, Duration::from_secs(15));
        assert_eq!(HTTP2_INITIAL_STREAM_WINDOW_SIZE, 2 * 1024 * 1024);
        assert_eq!(HTTP2_INITIAL_CONNECTION_WINDOW_SIZE, 4 * 1024 * 1024);
        assert!(HTTP2_KEEP_ALIVE_INTERVAL <= Duration::from_secs(30));
        assert!(base_builder().no_proxy().build().is_ok());
    }

    /// 线缆级回归防线：验证 base_builder() 在 HTTP/2 建连 preface 中实际发出
    /// SETTINGS_INITIAL_WINDOW_SIZE = 2 MiB 与连接级 WINDOW_UPDATE (总窗口 4 MiB)，
    /// 确保未被 http2_adaptive_window(true) 静默重置回 65,535 字节。
    #[tokio::test]
    async fn base_builder_advertises_2mib_stream_and_4mib_connection_h2_windows_on_wire() {
        use tokio::io::AsyncReadExt;

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind local tcp listener");
        let addr = listener.local_addr().expect("local addr");

        let server = tokio::spawn(async move {
            const H2_PREFACE: &[u8] = b"PRI * HTTP/2.0\r\n\r\nSM\r\n\r\n";
            let (mut stream, _) = listener.accept().await.expect("accept client");
            let mut buf = Vec::with_capacity(512);
            let mut chunk = [0u8; 256];
            let deadline = tokio::time::Instant::now() + Duration::from_secs(3);
            let mut initial_stream_window: Option<u32> = None;
            let mut conn_window_increment: Option<u32> = None;

            while tokio::time::Instant::now() < deadline {
                if let Ok(Ok(n)) =
                    tokio::time::timeout(Duration::from_millis(200), stream.read(&mut chunk)).await
                {
                    if n == 0 {
                        break;
                    }
                    buf.extend_from_slice(&chunk[..n]);
                }
                if buf.len() >= H2_PREFACE.len() && buf.starts_with(H2_PREFACE) {
                    let mut p = H2_PREFACE.len();
                    while p + 9 <= buf.len() {
                        let frame_len = ((buf[p] as usize) << 16)
                            | ((buf[p + 1] as usize) << 8)
                            | (buf[p + 2] as usize);
                        let frame_type = buf[p + 3];
                        let stream_id = u32::from_be_bytes([
                            buf[p + 5] & 0x7f,
                            buf[p + 6],
                            buf[p + 7],
                            buf[p + 8],
                        ]);
                        if p + 9 + frame_len > buf.len() {
                            break;
                        }
                        let payload = &buf[p + 9..p + 9 + frame_len];
                        if frame_type == 0x04 && stream_id == 0 {
                            // SETTINGS frame: 6-byte (u16 id, u32 value) pairs
                            for entry in payload.chunks_exact(6) {
                                let id = u16::from_be_bytes([entry[0], entry[1]]);
                                let val =
                                    u32::from_be_bytes([entry[2], entry[3], entry[4], entry[5]]);
                                if id == 0x04 {
                                    initial_stream_window = Some(val);
                                }
                            }
                        } else if frame_type == 0x08 && stream_id == 0 && payload.len() == 4 {
                            conn_window_increment = Some(
                                u32::from_be_bytes([
                                    payload[0], payload[1], payload[2], payload[3],
                                ]) & 0x7fff_ffff,
                            );
                        }
                        p += 9 + frame_len;
                    }
                    if initial_stream_window.is_some() && conn_window_increment.is_some() {
                        break;
                    }
                }
            }
            (initial_stream_window, conn_window_increment)
        });

        let client = base_builder()
            .no_proxy()
            .http2_prior_knowledge()
            .connect_timeout(Duration::from_secs(3))
            .timeout(Duration::from_secs(3))
            .build()
            .expect("build h2 prior-knowledge client");
        let req_task = tokio::spawn(async move {
            let _ = client.get(format!("http://{addr}/h2-window")).send().await;
        });

        let (stream_win, conn_inc) = tokio::time::timeout(Duration::from_secs(5), server)
            .await
            .expect("timed out waiting for H2 preface frames")
            .expect("server task panicked");
        req_task.abort();

        assert_eq!(
            stream_win,
            Some(HTTP2_INITIAL_STREAM_WINDOW_SIZE),
            "H2 SETTINGS_INITIAL_WINDOW_SIZE must be 2 MiB on the wire"
        );
        assert_eq!(
            conn_inc,
            Some(HTTP2_INITIAL_CONNECTION_WINDOW_SIZE - 65_535),
            "H2 connection WINDOW_UPDATE must expand initial connection window to 4 MiB"
        );
    }

    #[test]
    fn large_uploads_get_a_longer_keep_alive_window_and_small_requests_do_not() {
        assert_eq!(UploadPool::for_body_len(0), UploadPool::Regular);
        assert_eq!(
            UploadPool::for_body_len(LARGE_UPLOAD_MIN_BYTES - 1),
            UploadPool::Regular
        );
        assert_eq!(
            UploadPool::for_body_len(LARGE_UPLOAD_MIN_BYTES),
            UploadPool::Large
        );
        // 2 MB queued ahead of the PING at 25 KB/s needs about 80 s.
        assert!(LARGE_UPLOAD_HTTP2_KEEP_ALIVE_TIMEOUT >= Duration::from_secs(80));
        // A dead connection must still be noticed: 35 s for small requests, under 2 min for big ones.
        assert!(HTTP2_KEEP_ALIVE_INTERVAL + HTTP2_KEEP_ALIVE_TIMEOUT <= Duration::from_secs(35));
        assert!(
            HTTP2_KEEP_ALIVE_INTERVAL + LARGE_UPLOAD_HTTP2_KEEP_ALIVE_TIMEOUT
                < Duration::from_secs(120)
        );
    }

    /// HTTP/2 server behind a relay that stops passing the client's bytes on after
    /// `stall_after` bytes, for `stall` (or for good). The client sees what a congested uplink
    /// looks like: its bytes are queued and its PING is not answered.
    async fn spawn_h2_behind_stalled_uplink(stall_after: usize, stall: Option<Duration>) -> String {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let upstream = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let upstream_addr = upstream.local_addr().unwrap();
        tokio::spawn(async move {
            while let Ok((stream, _)) = upstream.accept().await {
                tokio::spawn(
                    hyper::server::conn::http2::Builder::new(hyper_util::rt::TokioExecutor::new())
                        .initial_stream_window_size(16 * 1024 * 1024)
                        .initial_connection_window_size(16 * 1024 * 1024)
                        .serve_connection(
                            hyper_util::rt::TokioIo::new(stream),
                            hyper::service::service_fn(
                                |req: hyper::Request<hyper::body::Incoming>| async move {
                                    use http_body_util::BodyExt;
                                    let got = req.into_body().collect().await?.to_bytes().len();
                                    Ok::<_, hyper::Error>(hyper::Response::new(got.to_string()))
                                },
                            ),
                        ),
                );
            }
        });

        let relay = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let relay_addr = relay.local_addr().unwrap();
        tokio::spawn(async move {
            while let Ok((client, _)) = relay.accept().await {
                let server = tokio::net::TcpStream::connect(upstream_addr).await.unwrap();
                let (mut client_read, mut client_write) = client.into_split();
                let (mut server_read, mut server_write) = server.into_split();
                tokio::spawn(async move {
                    let _ = tokio::io::copy(&mut server_read, &mut client_write).await;
                });
                tokio::spawn(async move {
                    let mut before_stall = (&mut client_read).take(stall_after as u64);
                    let _ = tokio::io::copy(&mut before_stall, &mut server_write).await;
                    match stall {
                        Some(stall) => tokio::time::sleep(stall).await,
                        None => std::future::pending::<()>().await,
                    }
                    let _ = tokio::io::copy(&mut client_read, &mut server_write).await;
                    let _ = server_write.shutdown().await;
                });
            }
        });
        format!("http://{relay_addr}/v1/responses")
    }

    async fn upload_through(
        pool: UploadPool,
        url: &str,
        bytes: usize,
    ) -> (Duration, Result<String, reqwest::Error>) {
        let client = forwarder_builder(pool)
            .no_proxy()
            .http2_prior_knowledge()
            .build()
            .unwrap();
        let started = Instant::now();
        let sent = client.post(url).body(vec![b'x'; bytes]).send().await;
        let result = match sent {
            Ok(response) => response.text().await,
            Err(error) => Err(error),
        };
        (started.elapsed(), result)
    }

    /// Real time, production keep-alive settings: run with `--run-ignored only`.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    #[ignore = "takes about 2 minutes of real time"]
    async fn slow_large_upload_survives_while_dead_connections_are_still_noticed() {
        const BODY: usize = 8 * 1024 * 1024;
        let slow = spawn_h2_behind_stalled_uplink(256 * 1024, Some(Duration::from_secs(45))).await;
        let dead = spawn_h2_behind_stalled_uplink(0, None).await;

        let (large_slow, regular_slow, large_dead, regular_dead) = tokio::join!(
            upload_through(UploadPool::Large, &slow, BODY),
            upload_through(UploadPool::Regular, &slow, BODY),
            upload_through(UploadPool::Large, &dead, BODY),
            upload_through(UploadPool::Regular, &dead, 1024),
        );
        eprintln!("large/slow {large_slow:?}\nregular/slow {regular_slow:?}\nlarge/dead {large_dead:?}\nregular/dead {regular_dead:?}");

        // The whole body arrives although the PING sent at second 20 is only answered at 45.
        assert_eq!(large_slow.1.expect("slow upload"), BODY.to_string());
        // The same upload on the regular pool is what used to happen: cut at second 35.
        assert!(regular_slow.1.is_err());
        assert!((34..38).contains(&regular_slow.0.as_secs()));
        // Nobody home: small requests fail as fast as before, large ones still fail by themselves.
        assert!(regular_dead.1.is_err());
        assert!((34..38).contains(&regular_dead.0.as_secs()));
        assert!(large_dead.1.is_err());
        assert!(large_dead.0 < Duration::from_secs(120));
    }

    #[test]
    fn luchikey_prewarm_health_url_filters_hosts_and_normalizes_origin() {
        assert_eq!(
            luchikey_prewarm_health_url("https://sub2api.luchi.cc/v1/responses").as_deref(),
            Some("https://sub2api.luchi.cc/health")
        );
        assert_eq!(
            luchikey_prewarm_health_url("https://API.LUCHIKEY.COM.:443/v1").as_deref(),
            Some("https://api.luchikey.com/health")
        );
        assert_eq!(
            luchikey_prewarm_health_url("https://sub2api.luchikey.cn:8443/v1").as_deref(),
            Some("https://sub2api.luchikey.cn:8443/health")
        );
        for rejected in [
            "http://sub2api.luchi.cc/v1",
            "https://luchi.cc/v1",
            "https://api.openai.com/v1",
            "https://api.anthropic.com/v1",
            "http://127.0.0.1:8080/v1",
            "not-a-url",
        ] {
            assert_eq!(
                luchikey_prewarm_health_url(rejected),
                None,
                "must not pre-warm {rejected}"
            );
        }
    }

    #[tokio::test]
    #[serial_test::serial]
    async fn prewarm_health_url_sends_head_and_deduplicates_within_cooldown() {
        use std::sync::{
            atomic::{AtomicUsize, Ordering},
            Arc,
        };
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let head_hits = Arc::new(AtomicUsize::new(0));
        let head_hits_srv = head_hits.clone();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            loop {
                let Ok((mut stream, _)) = listener.accept().await else {
                    break;
                };
                let hits = head_hits_srv.clone();
                tokio::spawn(async move {
                    let mut buf = [0u8; 1024];
                    while let Ok(n) = stream.read(&mut buf).await {
                        if n == 0 {
                            break;
                        }
                        if buf[..n].starts_with(b"HEAD /health ") {
                            hits.fetch_add(1, Ordering::SeqCst);
                        }
                        let resp = b"HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: keep-alive\r\n\r\n";
                        if stream.write_all(resp).await.is_err() {
                            break;
                        }
                    }
                });
            }
        });

        let health_url = format!("http://{addr}/health");
        assert!(prewarm_health_url(&health_url, false));
        // Second call within cooldown is deduplicated.
        assert!(!prewarm_health_url(&health_url, false));

        for _ in 0..40 {
            if head_hits.load(Ordering::SeqCst) >= 1 {
                break;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
        assert_eq!(head_hits.load(Ordering::SeqCst), 1);

        // Forced pre-warm (e.g. after OS resume) bypasses cooldown and sends another HEAD.
        assert!(prewarm_health_url(&health_url, true));
        for _ in 0..40 {
            if head_hits.load(Ordering::SeqCst) >= 2 {
                break;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
        assert_eq!(head_hits.load(Ordering::SeqCst), 2);

        server.abort();
        if let Ok(mut guard) = prewarm_state().lock() {
            guard.origins.remove(&health_url);
        }
    }

    #[tokio::test]
    #[serial_test::serial]
    async fn test_forwarder_no_redirect_for_url_reuses_persistent_tcp_connection() {
        use std::sync::{
            atomic::{AtomicUsize, Ordering},
            Arc,
        };
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let accepts = Arc::new(AtomicUsize::new(0));
        let accepts_srv = accepts.clone();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            loop {
                let Ok((mut stream, _)) = listener.accept().await else {
                    break;
                };
                accepts_srv.fetch_add(1, Ordering::SeqCst);
                tokio::spawn(async move {
                    let mut buf = [0u8; 2048];
                    while let Ok(n) = stream.read(&mut buf).await {
                        if n == 0 {
                            break;
                        }
                        let resp =
                            b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: keep-alive\r\n\r\nok";
                        if stream.write_all(resp).await.is_err() {
                            break;
                        }
                    }
                });
            }
        });

        let url = format!("http://{addr}/v1/responses");
        for _ in 0..10 {
            let body = forwarder_no_redirect_for_url(&url, UploadPool::Regular)
                .unwrap()
                .post(&url)
                .body("{}")
                .send()
                .await
                .unwrap()
                .bytes()
                .await
                .unwrap();
            assert_eq!(body.as_ref(), b"ok");
        }
        server.abort();

        assert_eq!(
            accepts.load(Ordering::SeqCst),
            1,
            "forwarder_no_redirect_for_url must reuse a single persistent TCP connection across sequential requests"
        );
    }

    /// 客户端在构建时读一次系统代理：之后代理退出，已构建的客户端还往代理端口连，新建的才直连
    #[tokio::test]
    #[serial_test::serial]
    async fn test_system_proxy_is_resolved_when_client_is_built() {
        let env = test_support::SystemProxyEnv::enter();
        let url = spawn_ok_server();

        env.set(Some("http://127.0.0.1:1"));
        let while_proxy_running = build_client(None).expect("build client while proxy is running");
        let error = while_proxy_running
            .get(&url)
            .timeout(Duration::from_secs(5))
            .send()
            .await
            .expect_err("client built with the proxy keeps tunneling to it");
        assert_eq!(classify_reqwest_error(&error), NetworkErrorKind::Refused);

        env.set(None);
        let after_proxy_quit = build_client(None).expect("build client after proxy quits");
        let response = after_proxy_quit
            .get(&url)
            .timeout(Duration::from_secs(5))
            .send()
            .await
            .expect("client built afterwards connects directly");
        assert_eq!(response.status().as_u16(), 200);
    }

    #[test]
    #[serial_test::serial]
    fn test_system_proxy_candidate_not_offered_for_explicit_proxy() {
        let _env = test_support::SystemProxyEnv::enter();
        apply_proxy(Some("http://127.0.0.1:1")).expect("apply explicit proxy");

        // 显式代理由用户管理：新建客户端只会得到同样的配置，没有候选可言
        assert!(system_proxy_candidate().is_none());
    }

    /// 候选客户端重试成功后替换全局客户端，之后所有调用方都不再经过期的代理
    #[tokio::test]
    #[serial_test::serial]
    async fn test_adopted_system_proxy_candidate_replaces_global_client() {
        let env = test_support::SystemProxyEnv::enter();
        let url = spawn_ok_server();

        env.set(Some("http://127.0.0.1:1"));
        apply_proxy(None).expect("build global client while proxy is running");
        env.set(None);
        assert!(
            get()
                .get(&url)
                .timeout(Duration::from_secs(5))
                .send()
                .await
                .is_err(),
            "global client still tunnels to the quit proxy"
        );

        let (candidate, seen) = system_proxy_candidate().expect("no explicit proxy");
        assert_eq!(
            candidate
                .get(&url)
                .timeout(Duration::from_secs(5))
                .send()
                .await
                .expect("candidate follows the current system proxy")
                .status()
                .as_u16(),
            200
        );

        // 新建之后全局代际已变（别的请求先替换了）：过期候选不覆盖新的全局客户端
        adopt_system_proxy_candidate(candidate.clone(), seen.wrapping_sub(1));
        assert_eq!(generation(), seen);
        assert!(get()
            .get(&url)
            .timeout(Duration::from_secs(5))
            .send()
            .await
            .is_err());

        adopt_system_proxy_candidate(candidate, seen);
        assert_eq!(generation(), seen.wrapping_add(1));
        assert_eq!(
            get()
                .get(&url)
                .timeout(Duration::from_secs(5))
                .send()
                .await
                .expect("global client replaced by the candidate")
                .status()
                .as_u16(),
            200
        );
    }

    fn parse_tls_client_hello_alpn(buf: &[u8]) -> Vec<String> {
        // TLS Record Header: ContentType(1)=0x16, Version(2), Length(2)
        if buf.len() < 9 || buf[0] != 0x16 {
            return Vec::new();
        }
        let rec_len = u16::from_be_bytes([buf[3], buf[4]]) as usize;
        let end = (5 + rec_len).min(buf.len());
        // Handshake Header: HandshakeType(1)=0x01 (ClientHello), Length(3)
        if buf[5] != 0x01 || end < 44 {
            return Vec::new();
        }
        // Skip legacy_version(2) + random(32)
        let mut p = 9 + 2 + 32;
        if p >= end {
            return Vec::new();
        }
        // Session ID
        let session_id_len = buf[p] as usize;
        p += 1 + session_id_len;
        if p + 2 > end {
            return Vec::new();
        }
        // Cipher Suites
        let cipher_suites_len = u16::from_be_bytes([buf[p], buf[p + 1]]) as usize;
        p += 2 + cipher_suites_len;
        if p + 1 > end {
            return Vec::new();
        }
        // Compression Methods
        let comp_len = buf[p] as usize;
        p += 1 + comp_len;
        if p + 2 > end {
            return Vec::new();
        }
        // Extensions
        let ext_total_len = u16::from_be_bytes([buf[p], buf[p + 1]]) as usize;
        p += 2;
        let ext_end = (p + ext_total_len).min(end);
        let mut alpns = Vec::new();
        while p + 4 <= ext_end {
            let ext_type = u16::from_be_bytes([buf[p], buf[p + 1]]);
            let ext_len = u16::from_be_bytes([buf[p + 2], buf[p + 3]]) as usize;
            p += 4;
            if p + ext_len > ext_end {
                break;
            }
            if ext_type == 0x0010 && ext_len >= 2 {
                let list_len = u16::from_be_bytes([buf[p], buf[p + 1]]) as usize;
                let list_end = (p + 2 + list_len).min(p + ext_len);
                let mut q = p + 2;
                while q < list_end {
                    let proto_len = buf[q] as usize;
                    q += 1;
                    if q + proto_len > list_end {
                        break;
                    }
                    alpns.push(String::from_utf8_lossy(&buf[q..q + proto_len]).into_owned());
                    q += proto_len;
                }
            }
            p += ext_len;
        }
        alpns
    }

    /// 回归防线：验证 base_builder() 在 TLS ClientHello 线缆字节中明确通告 ALPN ["h2", "http/1.1"]，
    /// 防止 Windows 上意外回落到无 ALPN 的 native-tls/Schannel 导致全量静默退化为 HTTP/1.1。
    #[tokio::test]
    async fn test_base_builder_advertises_h2_alpn_in_tls_client_hello() {
        use tokio::io::AsyncReadExt;

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind local tcp listener");
        let addr = listener.local_addr().expect("local addr");

        let server = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.expect("accept client");
            let mut buf = Vec::with_capacity(2048);
            let mut chunk = [0u8; 2048];
            loop {
                let n = stream.read(&mut chunk).await.expect("read client hello");
                if n == 0 {
                    break;
                }
                buf.extend_from_slice(&chunk[..n]);
                if buf.len() >= 5 {
                    let rec_len = u16::from_be_bytes([buf[3], buf[4]]) as usize;
                    if buf.len() >= 5 + rec_len {
                        break;
                    }
                }
            }
            buf
        });

        let client = base_builder()
            .no_proxy()
            .connect_timeout(Duration::from_secs(3))
            .timeout(Duration::from_secs(3))
            .build()
            .expect("build rustls client");
        let req_task = tokio::spawn(async move {
            let _ = client
                .get(format!("https://{addr}/alpn-probe"))
                .send()
                .await;
        });

        let client_hello = tokio::time::timeout(Duration::from_secs(5), server)
            .await
            .expect("timed out waiting for TLS ClientHello")
            .expect("server task panicked");
        req_task.abort();

        let alpns = parse_tls_client_hello_alpn(&client_hello);
        assert_eq!(
            alpns,
            vec!["h2".to_string(), "http/1.1".to_string()],
            "base_builder() must advertise ALPN h2 + http/1.1 in TLS ClientHello"
        );
    }

    #[tokio::test]
    async fn test_shared_native_root_certs_cached_and_http1_client_advertises_only_http1_alpn() {
        use tokio::io::AsyncReadExt;

        let roots_a = shared_native_root_certs();
        let roots_b = shared_native_root_certs();
        assert!(
            Arc::ptr_eq(&roots_a, &roots_b),
            "shared_native_root_certs() must cache a single Arc<RootCertStore>"
        );
        assert!(
            !roots_a.is_empty(),
            "shared_native_root_certs() must include webpki + native roots"
        );

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind local tcp listener");
        let addr = listener.local_addr().expect("local addr");

        let server = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.expect("accept client");
            let mut buf = Vec::with_capacity(2048);
            let mut chunk = [0u8; 2048];
            loop {
                let n = stream.read(&mut chunk).await.expect("read client hello");
                if n == 0 {
                    break;
                }
                buf.extend_from_slice(&chunk[..n]);
                if buf.len() >= 5 {
                    let rec_len = u16::from_be_bytes([buf[3], buf[4]]) as usize;
                    if buf.len() >= 5 + rec_len {
                        break;
                    }
                }
            }
            buf
        });

        let client = fresh_usage_http1_direct(Duration::from_secs(3))
            .expect("build http1-only rustls client");
        let req_task = tokio::spawn(async move {
            let _ = client
                .get(format!("https://{addr}/alpn-http1-probe"))
                .send()
                .await;
        });

        let client_hello = tokio::time::timeout(Duration::from_secs(5), server)
            .await
            .expect("timed out waiting for TLS ClientHello")
            .expect("server task panicked");
        req_task.abort();

        let alpns = parse_tls_client_hello_alpn(&client_hello);
        assert_eq!(
            alpns,
            vec!["http/1.1".to_string()],
            "fresh_usage_http1_direct() must advertise ONLY http/1.1 ALPN so preconfigured TLS stays compatible with http1_only()"
        );
    }

    #[test]
    fn macos_system_proxy_snapshot_resolves_schemes_and_exceptions() {
        let snap = MacOsSystemProxySnapshot {
            http_proxy: Some("http://127.0.0.1:7890".to_string()),
            https_proxy: Some("http://127.0.0.1:7891".to_string()),
            socks_proxy: Some("socks5h://127.0.0.1:7892".to_string()),
            pac_url: Some("http://127.0.0.1:7890/proxy.pac".to_string()),
            exceptions: vec![
                "*.local".to_string(),
                "169.254/16".to_string(),
                "10/8".to_string(),
                "192.168.10.0/24".to_string(),
                ".internal.test".to_string(),
            ],
            exclude_simple_hostnames: true,
        };
        assert_eq!(
            resolve_macos_proxy_from_snapshot("https://api.luchi.cc/v1/responses", &snap)
                .as_deref(),
            Some("http://127.0.0.1:7891")
        );
        assert_eq!(
            resolve_macos_proxy_from_snapshot("wss://api.luchi.cc/v1/responses", &snap).as_deref(),
            Some("http://127.0.0.1:7891")
        );
        assert_eq!(
            resolve_macos_proxy_from_snapshot("http://api.luchi.cc/health", &snap).as_deref(),
            Some("http://127.0.0.1:7890")
        );
        assert_eq!(
            resolve_macos_proxy_from_snapshot("https://foo.local/v1", &snap),
            None
        );
        assert_eq!(
            resolve_macos_proxy_from_snapshot("http://169.254.12.34/metadata", &snap),
            None,
            "macOS shorthand CIDR 169.254/16 must bypass proxy"
        );
        assert_eq!(
            resolve_macos_proxy_from_snapshot("http://10.20.30.40/api", &snap),
            None,
            "macOS shorthand CIDR 10/8 must bypass proxy"
        );
        assert_eq!(
            resolve_macos_proxy_from_snapshot("http://192.168.10.5/api", &snap),
            None,
            "full IPv4 CIDR 192.168.10.0/24 must bypass proxy"
        );
        assert_eq!(
            resolve_macos_proxy_from_snapshot("http://169.255.12.34/api", &snap).as_deref(),
            Some("http://127.0.0.1:7890"),
            "non-matching IP outside 169.254/16 must still use proxy"
        );
        assert_eq!(
            resolve_macos_proxy_from_snapshot("https://svc.internal.test/v1", &snap),
            None
        );
        assert_eq!(
            resolve_macos_proxy_from_snapshot("http://intranet/v1", &snap),
            None
        );
        let socks_only = MacOsSystemProxySnapshot {
            socks_proxy: Some("socks5h://127.0.0.1:7892".to_string()),
            ..Default::default()
        };
        assert_eq!(
            resolve_macos_proxy_from_snapshot("https://api.luchi.cc/v1/responses", &socks_only)
                .as_deref(),
            Some("socks5h://127.0.0.1:7892")
        );
    }

    #[test]
    #[serial_test::serial]
    fn refresh_system_proxy_rebuilds_explicit_proxy_generation() {
        let prev = get_current_proxy_url();
        apply_proxy(Some("http://127.0.0.1:17890")).expect("apply explicit proxy");
        let gen_before = PROXY_STATE.read().unwrap().generation;
        refresh_system_proxy();
        let gen_after = PROXY_STATE.read().unwrap().generation;
        assert!(
            gen_after > gen_before,
            "refresh_system_proxy must rebuild reqwest pool even for explicit proxy"
        );
        assert_eq!(
            get_current_proxy_url().as_deref(),
            Some("http://127.0.0.1:17890")
        );
        let _ = apply_proxy(prev.as_deref());
    }

    #[test]
    #[serial_test::serial]
    fn reprewarm_resolves_preferred_luchikey_origin_and_deduplicates_stale_failover_hosts() {
        let health = super::super::forwarder::global_luchikey_domain_health();
        health.clear_preferred_origin();
        health.apply_preferred_origin(Some("https://app.luchikey.org"));

        let resolved = resolved_reprewarm_luchikey_origins([
            "https://sub2api.luchikey.cn/health".to_string(),
            "https://sub2api.luchi.cc/health".to_string(),
            "https://api.openai.com/health".to_string(),
        ]);
        assert_eq!(
            resolved,
            vec!["https://app.luchikey.org/health".to_string()]
        );

        health.clear_preferred_origin();
    }

    #[test]
    fn shared_tls_session_store_is_singleton_and_connect_timeouts_match_policy() {
        let a = shared_tls_session_store();
        let b = shared_tls_session_store();
        assert!(Arc::ptr_eq(&a, &b));
        let _cfg = rustls_client_config_with_shared_roots();
        assert_eq!(NO_REDIRECT_FAST_CONNECT_TIMEOUT, Duration::from_secs(4));
        assert_eq!(NO_REDIRECT_CONNECT_TIMEOUT, Duration::from_secs(10));
    }

    #[test]
    fn detect_wake_jump_matches_suspend_resume_only() {
        let thresh = Duration::from_secs(15);
        assert!(!detect_wake_jump(None, Duration::from_secs(10), thresh));
        assert!(!detect_wake_jump(
            Some(Duration::from_secs(10)),
            Duration::from_secs(10),
            thresh
        ));
        assert!(!detect_wake_jump(
            Some(Duration::from_secs(24)),
            Duration::from_secs(10),
            thresh
        ));
        assert!(detect_wake_jump(
            Some(Duration::from_secs(25)),
            Duration::from_secs(10),
            thresh
        ));
        assert!(detect_wake_jump(
            Some(Duration::from_secs(600)),
            Duration::from_secs(10),
            thresh
        ));
    }

    #[tokio::test]
    async fn race_luchikey_mirrors_health_picks_fastest_healthy_and_commits() {
        let health = super::super::forwarder::LuchiKeyDomainHealth::new();
        let started = Instant::now();
        let winner = race_luchikey_mirrors_health_with(
            &health,
            "sub2api",
            0,
            Duration::from_millis(20),
            Duration::from_millis(400),
            |_host, idx, _timeout| async move {
                match idx {
                    // Mirror 0 (primary) hangs past timeout; mirror 2 fails fast; mirror 3 responds fast & healthy.
                    0 => {
                        tokio::time::sleep(Duration::from_secs(2)).await;
                        true
                    }
                    2 => false,
                    3 => {
                        tokio::time::sleep(Duration::from_millis(15)).await;
                        true
                    }
                    _ => {
                        tokio::time::sleep(Duration::from_millis(300)).await;
                        true
                    }
                }
            },
        )
        .await;
        assert_eq!(winner, Some(3));
        assert!(
            started.elapsed() < Duration::from_millis(350),
            "race must return immediately on first healthy winner, got {:?}",
            started.elapsed()
        );
        assert_eq!(
            health.preferred_host_for_host("luchikeyai.com").as_deref(),
            Some("sub2api.luchikey.cn")
        );
    }

    #[tokio::test]
    async fn race_luchikey_mirrors_health_returns_none_when_all_fail() {
        let health = super::super::forwarder::LuchiKeyDomainHealth::new();
        let winner = race_luchikey_mirrors_health_with(
            &health,
            "sub2api",
            0,
            Duration::from_millis(5),
            Duration::from_millis(50),
            |_host, _idx, _timeout| async move { false },
        )
        .await;
        assert_eq!(winner, None);
    }

    #[tokio::test]
    async fn race_luchikey_mirrors_health_excluding_skips_failed_domain() {
        let health = super::super::forwarder::LuchiKeyDomainHealth::new();
        let probed = Arc::new(Mutex::new(Vec::new()));
        let probed_clone = Arc::clone(&probed);
        let winner = race_luchikey_mirrors_health_excluding_with(
            &health,
            "sub2api",
            0,
            Some(0),
            true,
            Duration::from_millis(5),
            Duration::from_millis(100),
            move |_host, idx, _timeout| {
                let probed = Arc::clone(&probed_clone);
                async move {
                    probed.lock().unwrap().push(idx);
                    idx == 3
                }
            },
        )
        .await;
        assert_eq!(winner, Some(3));
        assert!(
            !probed.lock().unwrap().contains(&0),
            "excluded failed domain must not be probed"
        );
        assert_eq!(
            health.preferred_host_for_host("luchikeyai.com").as_deref(),
            Some("sub2api.luchikey.cn")
        );
    }

    #[tokio::test]
    async fn race_luchikey_mirrors_health_excluding_with_commit_false_does_not_mutate_health() {
        let health = super::super::forwarder::LuchiKeyDomainHealth::new();
        let plan_before = health.plan_order_at("sub2api", 0, Instant::now());
        let start_epoch = plan_before.start_epoch;
        drop(plan_before);

        let winner = race_luchikey_mirrors_health_excluding_with(
            &health,
            "sub2api",
            0,
            Some(0),
            false,
            Duration::from_millis(5),
            Duration::from_millis(100),
            |_host, idx, _timeout| async move { idx == 2 },
        )
        .await;
        assert_eq!(winner, Some(2));
        assert_eq!(
            health.active_index_for("sub2api"),
            None,
            "commit_winner=false must not prematurely commit mirror or advance epoch"
        );

        // Subsequent real WS 101 commit with original start_epoch must succeed!
        health.commit_healthy_at("sub2api", 0, start_epoch, 2, Instant::now());
        assert_eq!(health.active_index_for("sub2api"), Some(2));
    }

    #[test]
    #[serial_test::serial]
    fn adopt_system_proxy_candidate_clears_fast_connect_and_direct_pools() {
        let _env = test_support::SystemProxyEnv::enter();
        apply_proxy(None).expect("apply direct proxy");

        // Populate fast-connect and direct_no_redirect slots + mirror race cooldowns.
        let _ = forwarder_no_redirect_for_url_with_connect(
            "https://luchikeyai.com/v1/responses",
            UploadPool::Regular,
            true,
        )
        .expect("build fast regular");
        let _ = forwarder_no_redirect_for_url_with_connect(
            "https://luchikeyai.com/v1/responses",
            UploadPool::Large,
            true,
        )
        .expect("build fast large");
        let _ = direct_no_redirect_client().expect("build direct no redirect");
        assert!(try_claim_mirror_race_slot("sub2api", true));
        assert!(try_claim_failover_mirror_race_slot("ws:sub2api"));
        {
            let state = PROXY_STATE.read().unwrap();
            assert!(state.forwarder_fast_no_redirect.is_some());
            assert!(state.forwarder_fast_large_upload.is_some());
            assert!(state.direct_no_redirect.is_some());
        }

        let (cand, gen_before) =
            system_proxy_no_redirect_candidate(UploadPool::Regular).expect("candidate");
        adopt_system_proxy_no_redirect_candidate(cand, gen_before, UploadPool::Regular);
        {
            let state = PROXY_STATE.read().unwrap();
            assert!(state.forwarder_fast_no_redirect.is_none());
            assert!(state.forwarder_fast_large_upload.is_none());
            assert!(state.direct_no_redirect.is_none());
        }
        // Mirror race cooldowns were cleared so an immediate WS race is permitted.
        assert!(try_claim_failover_mirror_race_slot("ws:sub2api"));

        // Same invariant for adopt_system_proxy_candidate.
        let _ = forwarder_no_redirect_for_url_with_connect(
            "https://luchikeyai.com/v1/responses",
            UploadPool::Regular,
            true,
        )
        .expect("rebuild fast regular");
        let _ = forwarder_no_redirect_for_url_with_connect(
            "https://luchikeyai.com/v1/responses",
            UploadPool::Large,
            true,
        )
        .expect("rebuild fast large");
        let (cand2, gen_before2) = system_proxy_candidate().expect("candidate 2");
        adopt_system_proxy_candidate(cand2, gen_before2);
        {
            let state = PROXY_STATE.read().unwrap();
            assert!(state.forwarder_fast_no_redirect.is_none());
            assert!(state.forwarder_fast_large_upload.is_none());
            assert!(state.direct_no_redirect.is_none());
        }
    }

    #[tokio::test]
    #[serial_test::serial]
    async fn prewarm_respects_pinned_mirror_and_network_refresh_bumps_epoch() {
        let _env = test_support::SystemProxyEnv::enter();
        apply_proxy(None).expect("reset proxy");

        // Pin mirror to app.luchikey.org (idx 2): prewarm_health_url must NOT race away from it.
        let health = super::super::forwarder::global_luchikey_domain_health();
        health.apply_preferred_origin(Some("https://app.luchikey.org"));
        assert!(health.is_pinned_for_family("sub2api"));
        clear_mirror_race_state();
        let _ = prewarm_health_url("https://app.luchikey.org/health", true);
        assert!(
            mirror_race_state().lock().unwrap().is_empty(),
            "pinned mirror prewarm must take single-domain prewarm_pool instead of 5-domain race"
        );
        health.clear_preferred_origin();
        if let Ok(mut guard) = prewarm_state().lock() {
            guard.origins.remove("https://app.luchikey.org/health");
        }

        // Direct no-redirect client clears & NETWORK_EPOCH advances on refresh.
        let _ = direct_no_redirect_client().expect("populate direct_no_redirect");
        let mut epoch_rx = subscribe_network_epoch();
        let before = *epoch_rx.borrow();
        execute_network_change_refresh_sync(None);
        assert!(epoch_rx.has_changed().unwrap_or(false));
        let after = *epoch_rx.borrow_and_update();
        assert!(after > before, "expected network epoch to advance");
        assert!(PROXY_STATE.read().unwrap().direct_no_redirect.is_none());
    }

    #[test]
    fn prewarm_pool_selects_fast_connect_for_luchikey_only() {
        for lk in [
            "https://luchikeyai.com/health",
            "https://sub2api.luchi.cc/health",
            "https://app.luchikey.org/health",
            "https://sub2api.luchikey.cn/health",
            "https://sub2api.luchikey.com/health",
        ] {
            assert!(
                should_use_fast_connect_for_prewarm(lk),
                "expected fast_connect prewarm for {lk}"
            );
        }
        for other in [
            "https://api.openai.com/health",
            "https://api.anthropic.com/health",
            "http://127.0.0.1:8080/health",
        ] {
            assert!(
                !should_use_fast_connect_for_prewarm(other),
                "expected regular prewarm for {other}"
            );
        }
    }

    #[test]
    #[serial_test::serial]
    fn test_provider_client_cache_is_bounded() {
        for i in 0..(MAX_CACHED_PROVIDER_CLIENTS + 5) {
            let proxy = format!("http://127.0.0.1:{}", 20000 + i);
            let client = cached_provider_client(&proxy);
            assert!(client.is_ok());
            let count = PROVIDER_CLIENTS
                .get()
                .and_then(|lock| lock.lock().ok())
                .map(|map| map.len())
                .unwrap_or(0);
            assert!(
                count <= MAX_CACHED_PROVIDER_CLIENTS,
                "cache grew to {count}, exceeding {MAX_CACHED_PROVIDER_CLIENTS}"
            );

            let nr_client = cached_no_redirect_provider_client(&proxy);
            assert!(nr_client.is_ok());
            let nr_count = PROVIDER_NO_REDIRECT_CLIENTS
                .get()
                .and_then(|lock| lock.lock().ok())
                .map(|map| map.len())
                .unwrap_or(0);
            assert!(
                nr_count <= MAX_CACHED_PROVIDER_CLIENTS,
                "no-redirect cache grew to {nr_count}, exceeding {MAX_CACHED_PROVIDER_CLIENTS}"
            );
        }
    }

    #[test]
    #[serial_test::serial]
    fn in_place_system_proxy_refresh_keeps_snapshot_warm_and_detects_changes_within_ttl() {
        let _env = test_support::SystemProxyEnv::enter();
        apply_proxy(None).expect("reset to follow system proxy");

        // Cache is populated and within TTL (5s).
        let before_gen = generation();
        let before_ts = SYSTEM_SNAPSHOT_CACHE
            .read()
            .unwrap()
            .as_ref()
            .expect("snapshot cache must be warm after apply_proxy(None)")
            .0;

        // Unchanged environment: in-place refresh updates timestamp without clearing cache or rebuilding.
        std::thread::sleep(Duration::from_millis(5));
        assert!(
            !refresh_if_system_proxy_changed_in_place(),
            "unchanged system proxy must not rebuild client"
        );
        assert_eq!(generation(), before_gen);
        {
            let cache = SYSTEM_SNAPSHOT_CACHE.read().unwrap();
            let (after_ts, _) = cache
                .as_ref()
                .expect("in-place refresh must never clear SYSTEM_SNAPSHOT_CACHE to None");
            assert!(
                *after_ts >= before_ts,
                "in-place refresh must replace cache timestamp atomically"
            );
        }

        // Mutate HTTP_PROXY while cache is still fresh (<5s TTL):
        // regular cached refresh would see stale cache, whereas in-place refresh must detect immediately
        // without clearing SYSTEM_SNAPSHOT_CACHE to None.
        std::env::set_var("HTTP_PROXY", "http://127.0.0.1:18999");
        assert!(
            refresh_if_system_proxy_changed_in_place(),
            "in-place refresh must detect proxy change even within 5s TTL"
        );
        assert!(generation() > before_gen);
        {
            let cache = SYSTEM_SNAPSHOT_CACHE.read().unwrap();
            let (_, snap) = cache
                .as_ref()
                .expect("SYSTEM_SNAPSHOT_CACHE must remain Some after change detection");
            assert_eq!(snap.env_http.as_deref(), Some("http://127.0.0.1:18999"));
        }

        std::env::remove_var("HTTP_PROXY");
        assert!(refresh_if_system_proxy_changed_in_place());
    }

    #[test]
    #[serial_test::serial]
    fn test_upstream_for_provider_precedence() {
        let _env = test_support::SystemProxyEnv::enter();
        apply_proxy(None).expect("clear global proxy");
        let (proxy, _) = upstream_for_provider(
            "https://api.example.com/v1/messages",
            Some(" socks5://10.0.0.2:1080 "),
        )
        .expect("provider proxy should build");
        assert_eq!(proxy.as_deref(), Some("socks5://10.0.0.2:1080"));

        let (loopback_proxy, _) = upstream_for_provider(
            "http://127.0.0.1:11434/v1/messages",
            Some("socks5://10.0.0.2:1080"),
        )
        .expect("loopback should succeed");
        assert_eq!(loopback_proxy, None);

        apply_proxy(Some("http://127.0.0.1:7890")).expect("set global proxy");
        let (global_wins, _) = upstream_for_provider(
            "https://api.example.com/v1/messages",
            Some("socks5://10.0.0.2:1080"),
        )
        .expect("global proxy should win");
        assert_eq!(global_wins.as_deref(), Some("http://127.0.0.1:7890"));
    }

    #[tokio::test]
    #[serial_test::serial]
    async fn clear_provider_client_caches_clears_all_three_maps_on_proxy_and_network_refresh() {
        let _env = test_support::SystemProxyEnv::enter();
        apply_proxy(None).expect("reset global proxy");

        let proxy = "http://127.0.0.1:28888";
        let _ = cached_provider_client(proxy).expect("populate PROVIDER_CLIENTS");
        let _ = cached_no_redirect_provider_client(proxy)
            .expect("populate PROVIDER_NO_REDIRECT_CLIENTS");
        let (effective, client) = forwarder_route_for_provider_with_connect_async(
            "https://api.example.com/v1/messages",
            Some(proxy),
            UploadPool::Regular,
            false,
            |_| true,
        )
        .await
        .expect("cold build provider forwarder client");
        assert_eq!(effective.as_deref(), Some(proxy));
        assert!(client.is_some());
        assert!(
            lookup_cached_provider_forwarder_client(proxy, UploadPool::Regular, false).is_some(),
            "warm RwLock lookup must hit after cold build"
        );

        let counts = || {
            let c1 = PROVIDER_CLIENTS
                .get()
                .and_then(|m| m.lock().ok())
                .map(|m| m.len())
                .unwrap_or(0);
            let c2 = PROVIDER_NO_REDIRECT_CLIENTS
                .get()
                .and_then(|m| m.lock().ok())
                .map(|m| m.len())
                .unwrap_or(0);
            let c3 = PROVIDER_FORWARDER_CLIENTS
                .get()
                .and_then(|m| m.read().ok())
                .map(|m| m.len())
                .unwrap_or(0);
            (c1, c2, c3)
        };
        assert!(counts().0 >= 1 && counts().1 >= 1 && counts().2 >= 1);

        // 1. apply_proxy must flush all 3 provider client caches.
        apply_proxy(None).expect("apply_proxy must clear provider caches");
        assert_eq!(counts(), (0, 0, 0));

        // 2. Repopulate & verify execute_network_change_refresh_sync also flushes all 3 caches.
        let _ = cached_provider_client(proxy).unwrap();
        let _ = cached_no_redirect_provider_client(proxy).unwrap();
        let _ = cached_provider_forwarder_client(proxy, UploadPool::Large, true).unwrap();
        assert!(counts().0 >= 1 && counts().1 >= 1 && counts().2 >= 1);
        execute_network_change_refresh_sync(None);
        assert_eq!(counts(), (0, 0, 0));

        // 3. Repopulate & verify system-proxy change refresh flushes all 3 caches.
        let _ = cached_provider_client(proxy).unwrap();
        let _ = cached_no_redirect_provider_client(proxy).unwrap();
        let _ = cached_provider_forwarder_client(proxy, UploadPool::Regular, true).unwrap();
        std::env::set_var("HTTP_PROXY", "http://127.0.0.1:28999");
        assert!(refresh_if_system_proxy_changed_in_place());
        assert_eq!(counts(), (0, 0, 0));
        std::env::remove_var("HTTP_PROXY");
        assert!(refresh_if_system_proxy_changed_in_place());
    }
}
