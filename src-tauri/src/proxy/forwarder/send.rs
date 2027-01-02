//! Sending the prepared request upstream over the pooled reqwest client or
//! the header-case-preserving hyper path.

use super::*;
use crate::proxy::request_compression::{
    compress_upload, is_host_in_gzip_cooldown, is_luchikey_gateway_host,
    luchikey_gateway_family_and_domain, luchikey_gateway_host_for_domain,
    upload_compression_disabled, ASYNC_COMPRESS_THRESHOLD_BYTES, COMPRESS_SEMAPHORE,
    LUCHIKEY_DOMAIN_SUFFIXES, MAX_COMPRESS_INPUT_BYTES, MIN_COMPRESS_BYTES, UPLOAD_ENCODING,
};
use std::collections::HashMap;
use std::future::Future;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

/// Bounded wait for the read-only `HEAD /health` mirror race after HTTP Attempt 0
/// fails before connecting, so Attempt 1 jumps straight to a working mirror.
const HTTP_ATTEMPT0_MIRROR_RACE_BUDGET: Duration = Duration::from_millis(1500);

/// Request body passed from the forwarder to the transport layer.
///
/// `Shared(Bytes)` preserves zero-copy client wire bytes from unmodified native
/// passthrough; `Owned(Vec<u8>)` carries a freshly serialized or modified body.
#[derive(Debug, Clone)]
pub(super) enum UpstreamBody {
    Owned(Vec<u8>),
    Shared(bytes::Bytes),
}

impl UpstreamBody {
    pub(super) fn len(&self) -> usize {
        match self {
            Self::Owned(v) => v.len(),
            Self::Shared(b) => b.len(),
        }
    }
}

impl From<Vec<u8>> for UpstreamBody {
    fn from(bytes: Vec<u8>) -> Self {
        Self::Owned(bytes)
    }
}

impl From<bytes::Bytes> for UpstreamBody {
    fn from(bytes: bytes::Bytes) -> Self {
        Self::Shared(bytes)
    }
}

fn is_json_media_type(headers: &http::HeaderMap) -> bool {
    let Some(ct) = headers
        .get(http::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
    else {
        return false;
    };
    let media_type = ct
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    media_type == "application/json" || media_type.ends_with("+json")
}

/// Compress a shared `Bytes` request body without cloning it into a `Vec<u8>`,
/// sharing the concurrency semaphore, async offload threshold (`128 KiB`), and env toggle
/// with `request_compression::maybe_compress_request_body_for_host_async`.
async fn maybe_compress_shared_body_for_host_async(
    uri: &http::Uri,
    policy_host: Option<&str>,
    method: &http::Method,
    headers: &mut http::HeaderMap,
    plain: &bytes::Bytes,
) -> Result<(bytes::Bytes, bool), ProxyError> {
    if !(MIN_COMPRESS_BYTES..=MAX_COMPRESS_INPUT_BYTES).contains(&plain.len())
        || !matches!(
            *method,
            http::Method::POST | http::Method::PUT | http::Method::PATCH
        )
        || upload_compression_disabled()
        || headers.contains_key(http::header::CONTENT_ENCODING)
        || headers.contains_key(http::header::TRANSFER_ENCODING)
        || !policy_host.is_some_and(is_luchikey_gateway_host)
        || !is_json_media_type(headers)
        || policy_host.is_some_and(is_host_in_gzip_cooldown)
    {
        return Ok((plain.clone(), false));
    }

    let compressed = if plain.len() < ASYNC_COMPRESS_THRESHOLD_BYTES {
        compress_upload(plain)
    } else {
        let _permit = COMPRESS_SEMAPHORE.acquire().await.map_err(|e| {
            ProxyError::ForwardFailed(format!("Request compression semaphore closed: {e}"))
        })?;
        let raw = plain.clone();
        tokio::task::spawn_blocking(move || compress_upload(&raw))
            .await
            .map_err(|e| {
                log::warn!("[RequestCompression] spawn_blocking failed: {e}");
                ProxyError::ForwardFailed(format!("Request compression failed: {e}"))
            })?
    };

    let Some(compressed) = compressed else {
        return Ok((plain.clone(), false));
    };
    let Ok(len_header) = http::HeaderValue::from_str(&compressed.len().to_string()) else {
        return Ok((plain.clone(), false));
    };
    let comp_len = compressed.len();
    headers.insert(
        http::header::CONTENT_ENCODING,
        http::HeaderValue::from_static(UPLOAD_ENCODING),
    );
    headers.insert(http::header::CONTENT_LENGTH, len_header);
    log::debug!(
        "[RequestCompression] compressed {} -> {} bytes ({:.1}%) for {}",
        plain.len(),
        comp_len,
        (comp_len as f64 * 100.0) / (plain.len() as f64),
        uri.path()
    );
    Ok((bytes::Bytes::from(compressed), true))
}

/// Sticky fallback TTL before a single probe checks whether the configured
/// primary LuchiKey domain has recovered (matches `relay_account::client`).
pub(crate) const LUCHIKEY_FAILOVER_TTL: Duration = Duration::from_secs(300);
/// Upper bound on tracked subdomain families in `LuchiKeyDomainHealth`.
const MAX_DOMAIN_HEALTH_ENTRIES: usize = 64;
/// Fast per-attempt budget for non-final LuchiKey mirror candidates. It applies to safe
/// methods (GET/HEAD) only: a generation may legitimately take longer than this to return
/// response headers, and abandoning it to re-send the body elsewhere bills the user twice.
/// Blackholed mirrors are bounded by the client's connect timeout instead.
const LUCHIKEY_MULTI_DOMAIN_STREAM_ATTEMPT_BUDGET: Duration = Duration::from_secs(12);
const LUCHIKEY_MULTI_DOMAIN_NON_STREAM_ATTEMPT_BUDGET: Duration = Duration::from_secs(15);

/// Time a non-final mirror gets to return response headers; `None` = the request's own timeout.
fn mirror_attempt_budget(method: &http::Method, streaming: bool) -> Option<Duration> {
    method.is_safe().then_some(if streaming {
        LUCHIKEY_MULTI_DOMAIN_STREAM_ATTEMPT_BUDGET
    } else {
        LUCHIKEY_MULTI_DOMAIN_NON_STREAM_ATTEMPT_BUDGET
    })
}

#[derive(Debug, Clone)]
struct DomainRouteState {
    active_index: usize,
    pinned_index: Option<usize>,
    epoch: u64,
    switched_at: Option<Instant>,
    primary_probe_inflight: bool,
    /// Set when `prefer_next_mirror_at` tentatively steers away from a failing mirror without
    /// yet having a verified healthy response from the new target. Cleared and broadcast to
    /// `sub2api_listeners` only once a subsequent request succeeds on the target.
    pending_healthy_notify: bool,
}

pub(crate) type LuchiKeySwitchListener = Arc<dyn Fn(&str) + Send + Sync>;

pub(crate) struct LuchiKeyDomainHealth {
    entries: Mutex<HashMap<String, DomainRouteState>>,
    sub2api_listeners: Mutex<Vec<LuchiKeySwitchListener>>,
    refresh_pools_on_switch: bool,
}

struct DomainProbeGuard<'a> {
    health: &'a LuchiKeyDomainHealth,
    family_key: String,
}

impl Drop for DomainProbeGuard<'_> {
    fn drop(&mut self) {
        if let Ok(mut map) = self.health.entries.lock() {
            if let Some(state) = map.get_mut(&self.family_key) {
                state.primary_probe_inflight = false;
            }
        }
    }
}

pub(crate) struct DomainFailoverPlan<'a> {
    pub(crate) order: Vec<usize>,
    pub(crate) start_epoch: u64,
    pub(crate) probe_primary: bool,
    pub(crate) pending_healthy_notify: bool,
    _probe_guard: Option<DomainProbeGuard<'a>>,
}

impl LuchiKeyDomainHealth {
    #[allow(dead_code)]
    pub(crate) fn new() -> Self {
        Self {
            entries: Mutex::new(HashMap::new()),
            sub2api_listeners: Mutex::new(Vec::new()),
            refresh_pools_on_switch: false,
        }
    }

    fn new_global() -> Self {
        Self {
            entries: Mutex::new(HashMap::new()),
            sub2api_listeners: Mutex::new(Vec::new()),
            refresh_pools_on_switch: true,
        }
    }

    /// Register a callback invoked whenever proxy traffic switches the `"sub2api"` mirror
    /// family to a new healthy mirror origin (e.g. `https://app.luchikey.org`), allowing
    /// `relay_account::client` to stay synchronized with proxy mirror failover (`M3-08`).
    pub(crate) fn register_sub2api_switch_listener(&self, listener: LuchiKeySwitchListener) {
        let mut listeners = self
            .sub2api_listeners
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        listeners.push(listener);
    }

    fn notify_sub2api_listeners(&self, new_origin: &str) {
        let snapshot: Vec<LuchiKeySwitchListener> = {
            let listeners = self
                .sub2api_listeners
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            listeners.clone()
        };
        for listener in snapshot {
            listener(new_origin);
        }
    }

    pub(crate) fn plan_order_at(
        &self,
        family_key: &str,
        configured_idx: usize,
        now: Instant,
    ) -> DomainFailoverPlan<'_> {
        self.plan_order_at_len(
            family_key,
            configured_idx,
            LUCHIKEY_DOMAIN_SUFFIXES.len(),
            now,
        )
    }

    pub(crate) fn plan_order_at_len(
        &self,
        family_key: &str,
        configured_idx: usize,
        domain_count: usize,
        now: Instant,
    ) -> DomainFailoverPlan<'_> {
        let len = domain_count.max(1);
        let configured_idx = configured_idx % len;
        let mut map = self
            .entries
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);

        let Some(state) = map.get_mut(family_key) else {
            return DomainFailoverPlan {
                order: ring_order(configured_idx, len),
                start_epoch: 0,
                probe_primary: false,
                pending_healthy_notify: false,
                _probe_guard: None,
            };
        };

        let primary_idx = state
            .pinned_index
            .map(|idx| idx % len)
            .unwrap_or(configured_idx);
        let active_idx = state.active_index % len;
        let expired = active_idx != primary_idx
            && state
                .switched_at
                .is_some_and(|at| now.saturating_duration_since(at) >= LUCHIKEY_FAILOVER_TTL);

        if expired && !state.primary_probe_inflight {
            state.primary_probe_inflight = true;
            let mut order = Vec::with_capacity(len);
            order.push(primary_idx);
            order.push(active_idx);
            for idx in 0..len {
                if idx != primary_idx && idx != active_idx {
                    order.push(idx);
                }
            }
            return DomainFailoverPlan {
                order,
                start_epoch: state.epoch,
                probe_primary: true,
                pending_healthy_notify: state.pending_healthy_notify,
                _probe_guard: Some(DomainProbeGuard {
                    health: self,
                    family_key: family_key.to_string(),
                }),
            };
        }

        DomainFailoverPlan {
            order: ring_order(active_idx, len),
            start_epoch: state.epoch,
            probe_primary: false,
            pending_healthy_notify: state.pending_healthy_notify,
            _probe_guard: None,
        }
    }

    /// Tentatively steer the next request to `next_idx` after a non-replay-safe mid-flight
    /// failure (such as POST 504/520/524 or a dropped connection after request delivery).
    ///
    /// Respects any user-pinned mirror (`pinned_index`), stamps `switched_at` so primary is
    /// re-probed after `LUCHIKEY_FAILOVER_TTL`, and intentionally does NOT notify global
    /// `sub2api_listeners` until a subsequent request observes a verified healthy response.
    pub(crate) fn prefer_next_mirror_at(
        &self,
        family_key: &str,
        configured_idx: usize,
        expected_epoch: u64,
        next_idx: usize,
        now: Instant,
    ) {
        let len = LUCHIKEY_DOMAIN_SUFFIXES.len();
        let configured_idx = configured_idx % len;
        let next_idx = next_idx % len;
        let mut map = self
            .entries
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);

        if let Some(state) = map.get_mut(family_key) {
            if state.epoch != expected_epoch || state.pinned_index.is_some() {
                return;
            }
            if state.active_index != next_idx {
                state.active_index = next_idx;
                state.epoch = state.epoch.saturating_add(1);
                state.switched_at = (next_idx != configured_idx).then_some(now);
                state.pending_healthy_notify = family_key == "sub2api";
            } else if next_idx != configured_idx && state.switched_at.is_none() {
                state.switched_at = Some(now);
            }
        } else if next_idx != configured_idx {
            if map.len() >= MAX_DOMAIN_HEALTH_ENTRIES {
                if let Some(oldest_key) = map
                    .iter()
                    .filter(|(_, state)| state.pinned_index.is_none())
                    .min_by_key(|(_, state)| state.switched_at.unwrap_or(now))
                    .or_else(|| {
                        map.iter()
                            .min_by_key(|(_, state)| state.switched_at.unwrap_or(now))
                    })
                    .map(|(k, _)| k.clone())
                {
                    map.remove(&oldest_key);
                }
            }
            map.insert(
                family_key.to_string(),
                DomainRouteState {
                    active_index: next_idx,
                    pinned_index: None,
                    epoch: 1,
                    switched_at: Some(now),
                    primary_probe_inflight: false,
                    pending_healthy_notify: family_key == "sub2api",
                },
            );
        }
    }

    pub(crate) fn commit_healthy_at(
        &self,
        family_key: &str,
        configured_idx: usize,
        expected_epoch: u64,
        chosen_idx: usize,
        now: Instant,
    ) {
        let len = LUCHIKEY_DOMAIN_SUFFIXES.len();
        let configured_idx = configured_idx % len;
        let chosen_idx = chosen_idx % len;
        let switched_to_origin = {
            let mut map = self
                .entries
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);

            if let Some(state) = map.get_mut(family_key) {
                if state.epoch != expected_epoch {
                    return;
                }
                let primary_idx = state
                    .pinned_index
                    .map(|idx| idx % len)
                    .unwrap_or(configured_idx);
                let changed = state.active_index != chosen_idx;
                let notify_pending = std::mem::take(&mut state.pending_healthy_notify);
                if changed {
                    state.active_index = chosen_idx;
                    state.epoch = state.epoch.saturating_add(1);
                    state.switched_at = (chosen_idx != primary_idx).then_some(now);
                } else if chosen_idx == primary_idx {
                    state.switched_at = None;
                } else if state.switched_at.is_none() {
                    state.switched_at = Some(now);
                }
                ((changed || notify_pending) && family_key == "sub2api").then(|| {
                    format!(
                        "https://{}",
                        luchikey_gateway_host_for_domain(family_key, chosen_idx)
                    )
                })
            } else if chosen_idx == configured_idx {
                return;
            } else {
                if map.len() >= MAX_DOMAIN_HEALTH_ENTRIES {
                    if let Some(oldest_key) = map
                        .iter()
                        .filter(|(_, state)| state.pinned_index.is_none())
                        .min_by_key(|(_, state)| state.switched_at.unwrap_or(now))
                        .or_else(|| {
                            map.iter()
                                .min_by_key(|(_, state)| state.switched_at.unwrap_or(now))
                        })
                        .map(|(k, _)| k.clone())
                    {
                        map.remove(&oldest_key);
                    }
                }
                map.insert(
                    family_key.to_string(),
                    DomainRouteState {
                        active_index: chosen_idx,
                        pinned_index: None,
                        epoch: 1,
                        switched_at: Some(now),
                        primary_probe_inflight: false,
                        pending_healthy_notify: false,
                    },
                );
                (family_key == "sub2api").then(|| {
                    format!(
                        "https://{}",
                        luchikey_gateway_host_for_domain(family_key, chosen_idx)
                    )
                })
            }
        };

        if let Some(origin) = switched_to_origin {
            self.notify_sub2api_listeners(&origin);
        }
    }

    pub(crate) fn refresh_fallback_timer_at(
        &self,
        family_key: &str,
        configured_idx: usize,
        now: Instant,
    ) {
        let len = LUCHIKEY_DOMAIN_SUFFIXES.len();
        let configured_idx = configured_idx % len;
        let mut map = self
            .entries
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if let Some(state) = map.get_mut(family_key) {
            let primary_idx = state
                .pinned_index
                .map(|idx| idx % len)
                .unwrap_or(configured_idx);
            if state.active_index != primary_idx {
                state.switched_at = Some(now);
            }
        }
    }

    /// Reset transient fallback state (e.g., on OS resume or system proxy change) while
    /// preserving any user-pinned origin so pinned mirrors are never silently dropped.
    pub(crate) fn reset(&self) {
        let len = LUCHIKEY_DOMAIN_SUFFIXES.len();
        let mut map = self
            .entries
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        map.retain(|_, state| {
            if let Some(pinned) = state.pinned_index {
                state.active_index = pinned % len;
                state.epoch = state.epoch.saturating_add(1);
                state.switched_at = None;
                state.primary_probe_inflight = false;
                state.pending_healthy_notify = false;
                true
            } else {
                false
            }
        });
    }

    /// Clear any user-pinned preferred origin and all fallback state (Auto mode).
    pub(crate) fn clear_preferred_origin(&self) {
        {
            let mut map = self
                .entries
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            map.clear();
        }
        if self.refresh_pools_on_switch {
            crate::proxy::http_client::refresh_pools_for_luchikey_mirror_switch(None, None);
        }
    }

    /// Apply a user-selected LuchiKey gateway origin (`None` clears pin and resets to Auto mode).
    /// On the global health tracker this also evicts stale idle pool connections for prior
    /// mirrors and pre-warms the newly pinned origin (`M3-12`).
    pub(crate) fn apply_preferred_origin(&self, origin: Option<&str>) {
        let Some(raw) = origin.map(str::trim).filter(|s| !s.is_empty()) else {
            self.clear_preferred_origin();
            return;
        };
        let Ok(parsed) = reqwest::Url::parse(raw) else {
            return;
        };
        let Some(host) = parsed.host_str() else {
            return;
        };
        let Some((family_key, domain_idx)) = split_luchikey_gateway_host(host) else {
            return;
        };
        let normalized_idx = domain_idx % LUCHIKEY_DOMAIN_SUFFIXES.len();
        let (prev_host, next_origin) = {
            let mut map = self
                .entries
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let prev = map.get(&family_key).map(|s| {
                luchikey_gateway_host_for_domain(
                    &family_key,
                    s.active_index % LUCHIKEY_DOMAIN_SUFFIXES.len(),
                )
            });
            let next_host = luchikey_gateway_host_for_domain(&family_key, normalized_idx);
            let entry = map.entry(family_key).or_insert_with(|| DomainRouteState {
                active_index: normalized_idx,
                pinned_index: Some(normalized_idx),
                epoch: 0,
                switched_at: None,
                primary_probe_inflight: false,
                pending_healthy_notify: false,
            });
            entry.active_index = normalized_idx;
            entry.pinned_index = Some(normalized_idx);
            entry.epoch = entry.epoch.saturating_add(1);
            entry.switched_at = None;
            entry.primary_probe_inflight = false;
            entry.pending_healthy_notify = false;
            (prev, format!("https://{next_host}"))
        };
        if self.refresh_pools_on_switch {
            crate::proxy::http_client::refresh_pools_for_luchikey_mirror_switch(
                prev_host.as_deref(),
                Some(&next_origin),
            );
        }
    }

    /// Manually switch preferred mirror, always evicting stale idle pool entries and
    /// pre-warming the newly active origin (`M3-12`). Returns the resolved active origin
    /// URL when pinned, or `None` when reset to Auto mode.
    pub(crate) fn switch_preferred_origin(&self, origin: Option<&str>) -> Option<String> {
        let prev_host = self.preferred_host_for_host("luchikeyai.com");
        self.apply_preferred_origin(origin);
        let next_origin = origin
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .and_then(|raw| reqwest::Url::parse(raw).ok())
            .and_then(|parsed| parsed.host_str().and_then(split_luchikey_gateway_host))
            .map(|(family_key, idx)| {
                format!(
                    "https://{}",
                    luchikey_gateway_host_for_domain(&family_key, idx)
                )
            });
        if !self.refresh_pools_on_switch {
            crate::proxy::http_client::refresh_pools_for_luchikey_mirror_switch(
                prev_host.as_deref(),
                next_origin.as_deref(),
            );
        }
        next_origin
    }

    /// Synchronize a healthy mirror chosen externally (e.g. by `relay_account::client` after
    /// cold-start probe or runtime sticky route commit) into the proxy health table (`M3-08`).
    ///
    /// Never overrides a user-pinned mirror and never echoes back to `sub2api_listeners`,
    /// avoiding bidirectional feedback loops. Returns `true` when proxy routing state changed.
    pub(crate) fn sync_external_healthy_origin(
        &self,
        primary_origin: Option<&str>,
        healthy_origin: &str,
        now: Instant,
    ) -> bool {
        let Ok(parsed) = reqwest::Url::parse(healthy_origin.trim()) else {
            return false;
        };
        let Some(host) = parsed.host_str() else {
            return false;
        };
        let Some((family_key, winner_idx)) = split_luchikey_gateway_host(host) else {
            return false;
        };
        let len = LUCHIKEY_DOMAIN_SUFFIXES.len();
        let winner_idx = winner_idx % len;
        let configured_idx = primary_origin
            .and_then(|raw| reqwest::Url::parse(raw.trim()).ok())
            .and_then(|u| u.host_str().and_then(split_luchikey_gateway_host))
            .filter(|(fam, _)| fam == &family_key)
            .map(|(_, idx)| idx % len)
            .unwrap_or(0);

        let (changed, prev_host, next_origin) = {
            let mut map = self
                .entries
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            if let Some(state) = map.get_mut(&family_key) {
                if state.pinned_index.is_some() {
                    return false;
                }
                let prev = luchikey_gateway_host_for_domain(&family_key, state.active_index % len);
                let changed = state.active_index != winner_idx;
                if changed {
                    state.active_index = winner_idx;
                    state.epoch = state.epoch.saturating_add(1);
                    state.switched_at = (winner_idx != configured_idx).then_some(now);
                    state.primary_probe_inflight = false;
                    state.pending_healthy_notify = false;
                } else if winner_idx == configured_idx {
                    state.switched_at = None;
                    state.pending_healthy_notify = false;
                }
                let next_host = luchikey_gateway_host_for_domain(&family_key, winner_idx);
                (changed, Some(prev), format!("https://{next_host}"))
            } else if winner_idx == configured_idx {
                return false;
            } else {
                if map.len() >= MAX_DOMAIN_HEALTH_ENTRIES {
                    if let Some(oldest_key) = map
                        .iter()
                        .filter(|(_, state)| state.pinned_index.is_none())
                        .min_by_key(|(_, state)| state.switched_at.unwrap_or(now))
                        .map(|(k, _)| k.clone())
                    {
                        map.remove(&oldest_key);
                    }
                }
                let next_host = luchikey_gateway_host_for_domain(&family_key, winner_idx);
                map.insert(
                    family_key,
                    DomainRouteState {
                        active_index: winner_idx,
                        pinned_index: None,
                        epoch: 1,
                        switched_at: Some(now),
                        primary_probe_inflight: false,
                        pending_healthy_notify: false,
                    },
                );
                (true, None, format!("https://{next_host}"))
            }
        };

        if changed && self.refresh_pools_on_switch {
            crate::proxy::http_client::refresh_pools_for_luchikey_mirror_switch(
                prev_host.as_deref(),
                Some(&next_origin),
            );
        }
        changed
    }

    /// Synchronize a mirror failure observed externally (e.g. by `relay_account::client`) so
    /// subsequent proxy requests advance past the failing mirror instead of repeating its timeout
    /// (`M3-08`). Never overrides a user-pinned mirror. Returns the next candidate origin URL if
    /// the proxy advanced to a different mirror.
    pub(crate) fn sync_external_failed_origin(
        &self,
        failed_origin: &str,
        now: Instant,
    ) -> Option<String> {
        let parsed = reqwest::Url::parse(failed_origin.trim()).ok()?;
        let host = parsed.host_str()?;
        let (family_key, failed_idx) = split_luchikey_gateway_host(host)?;
        let len = LUCHIKEY_DOMAIN_SUFFIXES.len();
        let failed_idx = failed_idx % len;
        let next_idx = (failed_idx + 1) % len;
        let failed_host = luchikey_gateway_host_for_domain(&family_key, failed_idx);
        let next_host = luchikey_gateway_host_for_domain(&family_key, next_idx);

        let advanced = {
            let mut map = self
                .entries
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            if let Some(state) = map.get_mut(&family_key) {
                if state.pinned_index.is_some() || state.active_index % len != failed_idx {
                    false
                } else {
                    state.active_index = next_idx;
                    state.epoch = state.epoch.saturating_add(1);
                    state.switched_at = Some(now);
                    state.primary_probe_inflight = false;
                    state.pending_healthy_notify = false;
                    true
                }
            } else if failed_idx == 0 {
                map.insert(
                    family_key,
                    DomainRouteState {
                        active_index: next_idx,
                        pinned_index: None,
                        epoch: 1,
                        switched_at: Some(now),
                        primary_probe_inflight: false,
                        pending_healthy_notify: false,
                    },
                );
                true
            } else {
                false
            }
        };

        if advanced {
            let next_origin = format!("https://{next_host}");
            if self.refresh_pools_on_switch {
                crate::proxy::http_client::refresh_pools_for_luchikey_mirror_switch(
                    Some(&failed_host),
                    Some(&next_origin),
                );
            }
            Some(next_origin)
        } else {
            None
        }
    }

    /// Current active origin URL (`https://<host>`) for the `"sub2api"` mirror family when
    /// pinned or failed over, or `None` when using the un-switched default.
    pub(crate) fn active_origin_for_sub2api(&self) -> Option<String> {
        let host = self.preferred_host_for_host("luchikeyai.com")?;
        Some(format!("https://{host}"))
    }

    /// Whether the given mirror family (e.g. `"sub2api"`) currently has a user-pinned mirror.
    pub(crate) fn is_pinned_for_family(&self, family_key: &str) -> bool {
        let map = self
            .entries
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        map.get(family_key)
            .is_some_and(|state| state.pinned_index.is_some())
    }

    /// Current epoch for `family_key` (0 when no failover state exists yet).
    pub(crate) fn epoch_for_family(&self, family_key: &str) -> u64 {
        let map = self
            .entries
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        map.get(family_key).map_or(0, |state| state.epoch)
    }

    /// Resolve the currently preferred healthy mirror host for a LuchiKey gateway host
    /// (used by connection pre-warming so it warms the active sticky mirror instead of a dead primary).
    pub(crate) fn preferred_host_for_host(&self, host: &str) -> Option<String> {
        let (family_key, _configured_idx) = split_luchikey_gateway_host(host)?;
        let map = self
            .entries
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let state = map.get(&family_key)?;
        let idx = state.active_index % LUCHIKEY_DOMAIN_SUFFIXES.len();
        Some(luchikey_gateway_host_for_domain(&family_key, idx))
    }

    #[cfg(test)]
    pub(crate) fn active_index_for(&self, family_key: &str) -> Option<usize> {
        let map = self
            .entries
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        map.get(family_key).map(|s| s.active_index)
    }

    #[cfg(test)]
    pub(crate) fn force_fallback_age_for_test(
        &self,
        family_key: &str,
        active_index: usize,
        age: Duration,
    ) {
        let mut map = self
            .entries
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let entry = map
            .entry(family_key.to_string())
            .or_insert_with(|| DomainRouteState {
                active_index,
                pinned_index: None,
                epoch: 0,
                switched_at: None,
                primary_probe_inflight: false,
                pending_healthy_notify: false,
            });
        entry.active_index = active_index % LUCHIKEY_DOMAIN_SUFFIXES.len();
        entry.epoch = entry.epoch.saturating_add(1);
        entry.switched_at = Instant::now().checked_sub(age);
        entry.primary_probe_inflight = false;
        entry.pending_healthy_notify = false;
    }
}

pub(crate) fn global_luchikey_domain_health() -> &'static LuchiKeyDomainHealth {
    static HEALTH: OnceLock<LuchiKeyDomainHealth> = OnceLock::new();
    HEALTH.get_or_init(LuchiKeyDomainHealth::new_global)
}

/// Reset sticky LuchiKey inference domain fallback state (e.g., on OS resume or proxy change).
pub(crate) fn reset_luchikey_domain_health() {
    global_luchikey_domain_health().reset();
}

fn ring_order(start: usize, len: usize) -> Vec<usize> {
    (0..len).map(|offset| (start + offset) % len).collect()
}

/// Splits a validated LuchiKey gateway host (`*.luchi.cc` / `*.luchikey.org` / `*.luchikey.cn` / `*.luchikey.com`)
/// into `(logical_family_prefix, domain_suffix_index)`.
fn split_luchikey_gateway_host(host: &str) -> Option<(String, usize)> {
    luchikey_gateway_family_and_domain(host)
}

/// Rewrites `uri`'s host to `target_host`, preserving scheme, optional userinfo/port,
/// path, and query verbatim. Returns `(new_uri, new_url, host_header_authority)`.
fn rewrite_uri_for_host(uri: &http::Uri, target_host: &str) -> Option<(http::Uri, String, String)> {
    let mut parts = uri.clone().into_parts();
    let old_authority = parts.authority.as_ref()?;
    let userinfo = old_authority.as_str().split_once('@').map(|(u, _)| u);
    let port = old_authority.port_u16();
    let host_header = match port {
        Some(p) => format!("{target_host}:{p}"),
        None => target_host.to_string(),
    };
    let authority_str = match userinfo {
        Some(u) => format!("{u}@{host_header}"),
        None => host_header.clone(),
    };
    parts.authority = Some(authority_str.parse().ok()?);
    let new_uri = http::Uri::from_parts(parts).ok()?;
    let new_url = new_uri.to_string();
    Some((new_uri, new_url, host_header))
}

/// Replaces `Host` header value in-place when present, preserving header order.
fn replace_host_header(headers: &mut http::HeaderMap, authority: &str) {
    let Ok(value) = http::HeaderValue::from_str(authority) else {
        return;
    };
    let count = headers.get_all(http::header::HOST).iter().count();
    if count == 1 {
        if let Some(slot) = headers.get_mut(http::header::HOST) {
            *slot = value;
        }
    } else if count > 1 {
        headers.insert(http::header::HOST, value);
    }
}

/// Pre-first-byte HTTP status codes that justify transparent LuchiKey mirror rotation
/// (gateway errors 502/503/504 + Cloudflare origin errors 520..=526, 530).
pub(crate) fn is_luchikey_failover_http_status(status: http::StatusCode) -> bool {
    matches!(status.as_u16(), 502 | 503 | 504 | 520..=526 | 530)
}

/// Subset of [`is_luchikey_failover_http_status`] after which re-sending a generation cannot
/// duplicate a billed one. 504, 520 and 524 mean the edge DID hand the request to the origin
/// and then gave up waiting, so the origin may still be generating.
fn is_luchikey_replay_safe_http_status(status: http::StatusCode) -> bool {
    is_luchikey_failover_http_status(status) && !matches!(status.as_u16(), 504 | 520 | 524)
}

/// Whether a response carries an HTML Content-Type (`text/html` or `application/xhtml+xml`),
/// typical of captive portals or ISP intercept pages rather than LuchiKey JSON/SSE APIs.
pub(crate) fn is_html_content_type(headers: &http::HeaderMap) -> bool {
    let Some(ct) = headers
        .get(http::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
    else {
        return false;
    };
    let media_type = ct
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    media_type == "text/html" || media_type == "application/xhtml+xml"
}

/// Captive-portal / ISP-intercept HTTP status codes where a non-gateway HTML response
/// indicates the request never reached the LuchiKey origin (Wi-Fi login `200..=399` / `511`,
/// proxy/firewall `401`/`403`/`407`/`451`). Explicitly excludes edge/origin error statuses
/// (`400`/`408`/`413`/`414`/`415`/`422`/`499`/`500`/`501`/`504`/`520`/`524`) so Nginx or
/// Cloudflare HTML error pages neither replay non-repeatable POST generations nor amplify
/// oversized `413` uploads across every mirror.
fn is_captive_portal_html_status(status: http::StatusCode) -> bool {
    status.is_success()
        || (status.is_redirection() && status != http::StatusCode::NOT_MODIFIED)
        || matches!(status.as_u16(), 401 | 403 | 407 | 451 | 511)
}

/// Whether a non-gateway (`!x-client-request-id`) response from a LuchiKey mirror candidate
/// represents an edge 5xx failure, 3xx redirect hijack (excluding 304 Not Modified), or HTML
/// captive-portal page that should trigger mirror rotation (`M3-10`).
pub(crate) fn is_luchikey_non_gateway_hijack_or_edge_response(
    status: http::StatusCode,
    headers: &http::HeaderMap,
) -> bool {
    if is_luchikey_gateway_answer(headers) {
        return false;
    }
    is_luchikey_failover_http_status(status)
        || (status.is_redirection() && status != http::StatusCode::NOT_MODIFIED)
        || (is_captive_portal_html_status(status) && is_html_content_type(headers))
}

/// Subset of [`is_luchikey_non_gateway_hijack_or_edge_response`] after which re-sending a
/// generation cannot duplicate a billed one. 504, 520 and 524 mean the edge DID hand the
/// request to the origin and then gave up waiting, so the origin may still be generating even
/// if the edge rendered an HTML error page. Captive-portal 3xx / plausible-status HTML
/// intercepts never reached the gateway and are replay-safe.
fn is_luchikey_replay_safe_failover_response(
    status: http::StatusCode,
    headers: &http::HeaderMap,
) -> bool {
    if is_luchikey_gateway_answer(headers) || matches!(status.as_u16(), 504 | 520 | 524) {
        return false;
    }
    is_luchikey_replay_safe_http_status(status)
        || (status.is_redirection() && status != http::StatusCode::NOT_MODIFIED)
        || (is_captive_portal_html_status(status) && is_html_content_type(headers))
}

/// Header the LuchiKey gateway puts on every API answer it produces itself. Nginx and
/// Cloudflare error pages (and the gateway's shutdown refusal) do not carry it.
const LUCHIKEY_GATEWAY_RESPONSE_HEADER: &str = "x-client-request-id";

/// Whether the gateway application itself answered, i.e. the domain works and every other
/// mirror would reach the same gateway: a 5xx is then a real answer, not a dead domain.
pub(crate) fn is_luchikey_gateway_answer(headers: &http::HeaderMap) -> bool {
    headers.contains_key(LUCHIKEY_GATEWAY_RESPONSE_HEADER)
}

/// HTTP status codes proving the mirror domain itself is reachable (matches `relay_account::client`).
/// Excludes 3xx redirects (captive portals), 408, 429, 499 (client cancel), and 5xx.
pub(crate) fn is_luchikey_sticky_healthy_status(status: http::StatusCode) -> bool {
    let code = status.as_u16();
    code < 500 && !status.is_redirection() && code != 408 && code != 429 && code != 499
}

/// Whether a mirror response proves the domain is genuinely healthy and eligible to be
/// committed as the sticky active mirror (`M3-02` + `M3-10`).
/// Never treats HTTP `499` (client cancel), unauthenticated 3xx redirects, or non-gateway HTML
/// captive-portal pages as healthy.
pub(crate) fn is_luchikey_sticky_healthy_response(
    status: http::StatusCode,
    headers: &http::HeaderMap,
) -> bool {
    if status.as_u16() == 499 {
        return false;
    }
    if is_luchikey_gateway_answer(headers) {
        return true;
    }
    is_luchikey_sticky_healthy_status(status) && !is_html_content_type(headers)
}

/// Pre-first-byte transport/timeout errors eligible for LuchiKey 3-domain failover.
fn is_luchikey_failover_proxy_error(error: &ProxyError) -> bool {
    matches!(error, ProxyError::ForwardFailed(_) | ProxyError::Timeout(_))
}

/// Failure of one physical send attempt.
#[derive(Debug)]
struct SendFailure {
    error: ProxyError,
    /// False only when the connection was never established, so not a single request byte
    /// can have reached the upstream.
    may_have_reached_upstream: bool,
}

impl From<ProxyError> for SendFailure {
    /// Unknown phase: assume the upstream got the request, the only safe default for billing.
    fn from(error: ProxyError) -> Self {
        Self {
            error,
            may_have_reached_upstream: true,
        }
    }
}

#[derive(Debug, Clone)]
struct UpstreamCandidate {
    uri: http::Uri,
    url: String,
    /// Lazily populated redacted URL for warning/error/raw-client logs.
    target_for_log: Option<String>,
    policy_host: Option<String>,
    host_header: Option<String>,
    domain_index: Option<usize>,
}

impl UpstreamCandidate {
    fn log_target(&self) -> std::borrow::Cow<'_, str> {
        match self.target_for_log.as_deref() {
            Some(s) => std::borrow::Cow::Borrowed(s),
            None => std::borrow::Cow::Owned(crate::redact_url_for_log(&self.url)),
        }
    }
}

/// Lazy upstream candidate sequence avoiding eager 5-mirror `Uri` rebuilds and
/// `redact_url_for_log` (`url::Url::parse`) allocations on the Attempt 0 happy path.
enum CandidatePlan {
    Single(Option<UpstreamCandidate>),
    LuchiKeyMirrors {
        base_uri: http::Uri,
        base_url: String,
        base_target_for_log: String,
        family_key: String,
        configured_idx: usize,
        order: Vec<usize>,
    },
    #[cfg(test)]
    Explicit(Vec<UpstreamCandidate>),
}

impl CandidatePlan {
    fn len(&self) -> usize {
        match self {
            Self::Single(_) => 1,
            Self::LuchiKeyMirrors { order, .. } => order.len(),
            #[cfg(test)]
            Self::Explicit(list) => list.len(),
        }
    }

    fn next_domain_index(&self, attempt_pos: usize) -> Option<usize> {
        match self {
            Self::Single(_) => None,
            Self::LuchiKeyMirrors { order, .. } => order.get(attempt_pos + 1).copied(),
            #[cfg(test)]
            Self::Explicit(list) => list.get(attempt_pos + 1).and_then(|c| c.domain_index),
        }
    }

    /// Promote `winner_idx` to the immediately-next attempt slot (`attempt_pos + 1`)
    /// without re-attempting any candidate already tried at `<= attempt_pos`.
    fn promote_domain_after(&mut self, attempt_pos: usize, winner_idx: usize) -> bool {
        let next_pos = attempt_pos + 1;
        match self {
            Self::Single(_) => false,
            Self::LuchiKeyMirrors { order, .. } => {
                if next_pos >= order.len() {
                    return false;
                }
                let Some(rel) = order[next_pos..].iter().position(|&idx| idx == winner_idx) else {
                    return false;
                };
                if rel > 0 {
                    let chosen = order.remove(next_pos + rel);
                    order.insert(next_pos, chosen);
                }
                true
            }
            #[cfg(test)]
            Self::Explicit(list) => {
                if next_pos >= list.len() {
                    return false;
                }
                let Some(rel) = list[next_pos..]
                    .iter()
                    .position(|cand| cand.domain_index == Some(winner_idx))
                else {
                    return false;
                };
                if rel > 0 {
                    let chosen = list.remove(next_pos + rel);
                    list.insert(next_pos, chosen);
                }
                true
            }
        }
    }

    fn materialize(&mut self, attempt_pos: usize) -> Option<UpstreamCandidate> {
        match self {
            Self::Single(slot) => {
                if attempt_pos == 0 {
                    slot.take()
                } else {
                    None
                }
            }
            Self::LuchiKeyMirrors {
                base_uri,
                base_url,
                base_target_for_log,
                family_key,
                configured_idx,
                order,
            } => {
                let domain_idx = *order.get(attempt_pos)?;
                let target_host = luchikey_gateway_host_for_domain(family_key, domain_idx);
                if domain_idx == *configured_idx {
                    let has_userinfo = base_uri
                        .authority()
                        .is_some_and(|a| a.as_str().contains('@'));
                    if !has_userinfo {
                        let host_header = base_uri.authority().map(|a| a.as_str().to_string());
                        return Some(UpstreamCandidate {
                            uri: base_uri.clone(),
                            url: base_url.clone(),
                            target_for_log: Some(base_target_for_log.clone()),
                            policy_host: Some(target_host),
                            host_header,
                            domain_index: Some(domain_idx),
                        });
                    }
                }
                let (cand_uri, cand_url, cand_host_header) =
                    rewrite_uri_for_host(base_uri, &target_host)?;
                Some(UpstreamCandidate {
                    uri: cand_uri,
                    url: cand_url,
                    target_for_log: None,
                    policy_host: Some(target_host),
                    host_header: Some(cand_host_header),
                    domain_index: Some(domain_idx),
                })
            }
            #[cfg(test)]
            Self::Explicit(list) => list.get(attempt_pos).cloned(),
        }
    }
}

/// Captures only the small set of per-attempt mutated header slots (`Host`,
/// `Content-Encoding`, `Content-Length`) so multi-mirror requests mutate
/// `base_headers` in place with zero `HeaderMap::clone()` on the primary happy path.
enum SavedHeaderValues {
    Absent,
    Single(http::HeaderValue),
    Multiple(Vec<http::HeaderValue>),
}

impl SavedHeaderValues {
    fn capture(headers: &http::HeaderMap, name: &http::header::HeaderName) -> Self {
        let mut iter = headers.get_all(name).iter();
        match (iter.next(), iter.next()) {
            (None, _) => Self::Absent,
            (Some(first), None) => Self::Single(first.clone()),
            (Some(first), Some(second)) => {
                let mut all = vec![first.clone(), second.clone()];
                all.extend(iter.cloned());
                Self::Multiple(all)
            }
        }
    }

    fn restore(&self, headers: &mut http::HeaderMap, name: http::header::HeaderName) {
        match self {
            Self::Absent => {
                headers.remove(&name);
            }
            Self::Single(val) => {
                if headers.get_all(&name).iter().count() == 1 {
                    if let Some(slot) = headers.get_mut(&name) {
                        *slot = val.clone();
                        return;
                    }
                }
                headers.insert(name, val.clone());
            }
            Self::Multiple(vals) => {
                headers.remove(&name);
                for val in vals {
                    headers.append(&name, val.clone());
                }
            }
        }
    }
}

fn is_socks_proxy_url(url: &str) -> bool {
    url.trim()
        .get(..5)
        .is_some_and(|prefix| prefix.eq_ignore_ascii_case("socks"))
}

impl RequestForwarder {
    /// Send one prepared request. Streaming requests bound only the wait for
    /// response headers (first-byte timeout); the body is left to the stream
    /// processor's idle timeout.
    #[allow(clippy::too_many_arguments)]
    pub(super) async fn send_without_chatgpt_compression(
        &self,
        url: &str,
        target_for_log: &str,
        method: &http::Method,
        headers: http::HeaderMap,
        extensions: &Extensions,
        body_bytes: impl Into<UpstreamBody>,
        request_is_streaming: bool,
        preserve_exact_header_case: bool,
        deadline: Option<tokio::time::Instant>,
        provider_proxy_url: Option<&str>,
    ) -> Result<ProxyResponse, ProxyError> {
        self.send_upstream_with_policy_host_and_proxy(
            url,
            target_for_log,
            method,
            headers,
            extensions,
            body_bytes,
            request_is_streaming,
            preserve_exact_header_case,
            deadline,
            None,
            provider_proxy_url,
        )
        .await
    }

    #[cfg(test)]
    #[allow(clippy::too_many_arguments)]
    pub(super) async fn send_upstream_with_policy_host(
        &self,
        url: &str,
        target_for_log: &str,
        method: &http::Method,
        headers: http::HeaderMap,
        extensions: &Extensions,
        body_bytes: impl Into<UpstreamBody>,
        request_is_streaming: bool,
        preserve_exact_header_case: bool,
        deadline: Option<tokio::time::Instant>,
        compression_policy_host_override: Option<&str>,
    ) -> Result<ProxyResponse, ProxyError> {
        self.send_upstream_with_policy_host_and_proxy(
            url,
            target_for_log,
            method,
            headers,
            extensions,
            body_bytes,
            request_is_streaming,
            preserve_exact_header_case,
            deadline,
            compression_policy_host_override,
            None,
        )
        .await
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) async fn send_upstream_with_policy_host_and_proxy(
        &self,
        url: &str,
        target_for_log: &str,
        method: &http::Method,
        headers: http::HeaderMap,
        extensions: &Extensions,
        body_bytes: impl Into<UpstreamBody>,
        request_is_streaming: bool,
        preserve_exact_header_case: bool,
        deadline: Option<tokio::time::Instant>,
        compression_policy_host_override: Option<&str>,
        provider_proxy_url: Option<&str>,
    ) -> Result<ProxyResponse, ProxyError> {
        let body_bytes = body_bytes.into();
        let uri: http::Uri = url.parse().map_err(|e| {
            log::warn!("Invalid upstream URL ({target_for_log}): {e}");
            ProxyError::ForwardFailed(format!("Invalid upstream URL: {e}"))
        })?;

        let health = global_luchikey_domain_health();
        if let Some((family_key, configured_idx)) = uri
            .host()
            .and_then(split_luchikey_gateway_host)
            .filter(|_| compression_policy_host_override.is_none())
        {
            let plan = health.plan_order_at(&family_key, configured_idx, Instant::now());
            if plan.order.len() > 1 && uri.authority().is_some() {
                let candidates = CandidatePlan::LuchiKeyMirrors {
                    base_uri: uri,
                    base_url: url.to_string(),
                    base_target_for_log: target_for_log.to_string(),
                    family_key: family_key.clone(),
                    configured_idx,
                    order: plan.order.clone(),
                };
                return Box::pin(self.send_upstream_candidates_with_racer(
                    candidates,
                    Some((health, &family_key, configured_idx, &plan)),
                    method,
                    headers,
                    extensions,
                    body_bytes,
                    request_is_streaming,
                    preserve_exact_header_case,
                    deadline,
                    provider_proxy_url,
                    Some(
                        |family: String, cfg_idx: usize, failed_idx: usize, budget: Duration| async move {
                            crate::proxy::http_client::race_luchikey_mirrors_health_excluding_await(
                                &family,
                                cfg_idx,
                                failed_idx,
                                true,
                                budget,
                            )
                            .await
                        },
                    ),
                ))
                .await;
            }
        }

        let single = UpstreamCandidate {
            policy_host: compression_policy_host_override
                .map(str::to_string)
                .or_else(|| uri.host().map(str::to_string)),
            uri,
            url: url.to_string(),
            target_for_log: Some(target_for_log.to_string()),
            host_header: None,
            domain_index: None,
        };
        Box::pin(self.send_upstream_candidates(
            CandidatePlan::Single(Some(single)),
            None,
            method,
            headers,
            extensions,
            body_bytes,
            request_is_streaming,
            preserve_exact_header_case,
            deadline,
            provider_proxy_url,
        ))
        .await
    }

    #[cfg(test)]
    #[allow(clippy::too_many_arguments)]
    pub(super) async fn send_upstream_with_luchikey_targets(
        &self,
        configured_host: &str,
        domain_urls: [&str; 3],
        health: &LuchiKeyDomainHealth,
        method: &http::Method,
        headers: http::HeaderMap,
        extensions: &Extensions,
        body_bytes: impl Into<UpstreamBody>,
        request_is_streaming: bool,
        preserve_exact_header_case: bool,
        deadline: Option<tokio::time::Instant>,
    ) -> Result<ProxyResponse, ProxyError> {
        self.send_upstream_with_luchikey_targets_and_racer(
            configured_host,
            domain_urls,
            health,
            method,
            headers,
            extensions,
            body_bytes,
            request_is_streaming,
            preserve_exact_header_case,
            deadline,
            None::<fn(String, usize, usize, Duration) -> std::future::Ready<Option<usize>>>,
        )
        .await
    }

    #[cfg(test)]
    #[allow(clippy::too_many_arguments)]
    async fn send_upstream_with_luchikey_targets_and_racer<F, Fut>(
        &self,
        configured_host: &str,
        domain_urls: [&str; 3],
        health: &LuchiKeyDomainHealth,
        method: &http::Method,
        headers: http::HeaderMap,
        extensions: &Extensions,
        body_bytes: impl Into<UpstreamBody>,
        request_is_streaming: bool,
        preserve_exact_header_case: bool,
        deadline: Option<tokio::time::Instant>,
        mirror_racer: Option<F>,
    ) -> Result<ProxyResponse, ProxyError>
    where
        F: Fn(String, usize, usize, Duration) -> Fut,
        Fut: Future<Output = Option<usize>>,
    {
        let body_bytes = body_bytes.into();
        let (family_key, configured_idx) =
            split_luchikey_gateway_host(configured_host).expect("test host must be LuchiKey host");
        let plan = health.plan_order_at_len(
            &family_key,
            configured_idx,
            domain_urls.len(),
            Instant::now(),
        );
        let mut candidates = Vec::with_capacity(domain_urls.len());
        for domain_idx in &plan.order {
            let url = domain_urls[*domain_idx];
            let uri: http::Uri = url.parse().expect("valid test candidate url");
            let host_header = uri.authority().map(|a| a.as_str().to_string());
            let logical_host = luchikey_gateway_host_for_domain(&family_key, *domain_idx);
            candidates.push(UpstreamCandidate {
                uri,
                url: url.to_string(),
                target_for_log: Some(logical_host.clone()),
                policy_host: Some(logical_host),
                host_header,
                domain_index: Some(*domain_idx),
            });
        }
        self.send_upstream_candidates_with_racer(
            CandidatePlan::Explicit(candidates),
            Some((health, &family_key, configured_idx, &plan)),
            method,
            headers,
            extensions,
            body_bytes,
            request_is_streaming,
            preserve_exact_header_case,
            deadline,
            None,
            mirror_racer,
        )
        .await
    }

    #[allow(clippy::too_many_arguments)]
    async fn send_upstream_candidates(
        &self,
        candidates: CandidatePlan,
        failover_ctx: Option<(&LuchiKeyDomainHealth, &str, usize, &DomainFailoverPlan<'_>)>,
        method: &http::Method,
        base_headers: http::HeaderMap,
        extensions: &Extensions,
        body_bytes: UpstreamBody,
        request_is_streaming: bool,
        preserve_exact_header_case: bool,
        deadline: Option<tokio::time::Instant>,
        provider_proxy_url: Option<&str>,
    ) -> Result<ProxyResponse, ProxyError> {
        self.send_upstream_candidates_with_racer(
            candidates,
            failover_ctx,
            method,
            base_headers,
            extensions,
            body_bytes,
            request_is_streaming,
            preserve_exact_header_case,
            deadline,
            provider_proxy_url,
            None::<fn(String, usize, usize, Duration) -> std::future::Ready<Option<usize>>>,
        )
        .await
    }

    #[allow(clippy::too_many_arguments)]
    async fn send_upstream_candidates_with_racer<F, Fut>(
        &self,
        mut candidates: CandidatePlan,
        failover_ctx: Option<(&LuchiKeyDomainHealth, &str, usize, &DomainFailoverPlan<'_>)>,
        method: &http::Method,
        mut base_headers: http::HeaderMap,
        extensions: &Extensions,
        body_bytes: UpstreamBody,
        request_is_streaming: bool,
        preserve_exact_header_case: bool,
        deadline: Option<tokio::time::Instant>,
        provider_proxy_url: Option<&str>,
        mirror_racer: Option<F>,
    ) -> Result<ProxyResponse, ProxyError>
    where
        F: Fn(String, usize, usize, Duration) -> Fut,
        Fut: Future<Output = Option<usize>>,
    {
        let timeout = if self.non_streaming_timeout.is_zero() {
            std::time::Duration::from_secs(600) // 默认 600 秒
        } else {
            self.non_streaming_timeout
        };
        let started = tokio::time::Instant::now();
        if deadline.is_some_and(|at| at <= started) {
            return Err(ProxyError::Timeout(
                "Copilot Auto request deadline elapsed".into(),
            ));
        }

        // 纵深防御：剥离 hop-by-hop 请求头（如客户端发来的 Connection: close），
        // 防止污染上游长连接池（reqwest HTTP/1.1 & HTTP/2 及 hyper_client raw 池）。
        strip_hop_by_hop_request_headers(&mut base_headers);

        let candidate_count = candidates.len();
        let multi_candidate = candidate_count > 1;
        // Only capture the 3 headers mutated per attempt so Attempt 0 avoids cloning the entire HeaderMap.
        let saved_retry_headers = multi_candidate.then(|| {
            (
                SavedHeaderValues::capture(&base_headers, &http::header::HOST),
                SavedHeaderValues::capture(&base_headers, &http::header::CONTENT_ENCODING),
                SavedHeaderValues::capture(&base_headers, &http::header::CONTENT_LENGTH),
            )
        });
        // Safe methods generate nothing, so they may be repeated freely on another mirror.
        let repeatable = method.is_safe();
        let mut raw_body_opt = Some(body_bytes);
        let mut shared_plain_body: Option<bytes::Bytes> = None;
        let mut cached_compressed_body: Option<bytes::Bytes> = None;
        let mut compression_permanently_skipped = false;
        let mut last_error: Option<ProxyError> = None;
        let mut current_start_epoch = failover_ctx.map(|(_, _, _, p)| p.start_epoch).unwrap_or(0);

        for attempt_pos in 0..candidate_count {
            let Some(candidate) = candidates.materialize(attempt_pos) else {
                continue;
            };
            let has_more_candidates = attempt_pos + 1 < candidate_count;
            let attempt_started = tokio::time::Instant::now();
            if deadline.is_some_and(|at| at <= attempt_started) {
                return Err(last_error.unwrap_or_else(|| {
                    ProxyError::Timeout("Copilot Auto request deadline elapsed".into())
                }));
            }

            // 两条传输路径都使用首包超时等待响应头，并受 Copilot Auto 总截止时间约束。
            // 仅对 GET/HEAD 的非末尾候选施加短超时预算；生成类请求等响应头超过十几秒很常见，
            // 绝不能因此换域名重发（网关在客户端断开后仍会生成并计费）。黑洞镜像由连接超时兜底。
            let multi_domain_budget = has_more_candidates
                .then(|| mirror_attempt_budget(method, request_is_streaming))
                .flatten();
            let effective_deadline = if request_is_streaming {
                let configured = if self.streaming_first_byte_timeout.is_zero() {
                    timeout
                } else {
                    self.streaming_first_byte_timeout
                };
                let capped = multi_domain_budget
                    .map(|b| configured.min(b))
                    .unwrap_or(configured);
                let header_deadline = attempt_started + capped;
                Some(
                    deadline
                        .map(|at| at.min(header_deadline))
                        .unwrap_or(header_deadline),
                )
            } else if let Some(budget) = multi_domain_budget {
                let capped_deadline = attempt_started + timeout.min(budget);
                Some(
                    deadline
                        .map(|at| at.min(capped_deadline))
                        .unwrap_or(capped_deadline),
                )
            } else {
                deadline
            };
            let send_timeout = effective_deadline
                .map(|at| at.saturating_duration_since(attempt_started))
                .unwrap_or(timeout);

            if attempt_pos > 0 {
                if let Some((ref orig_host, ref orig_ce, ref orig_cl)) = saved_retry_headers {
                    orig_host.restore(&mut base_headers, http::header::HOST);
                    orig_ce.restore(&mut base_headers, http::header::CONTENT_ENCODING);
                    orig_cl.restore(&mut base_headers, http::header::CONTENT_LENGTH);
                }
            }
            let headers = &mut base_headers;
            if let Some(ref host_authority) = candidate.host_header {
                replace_host_header(headers, host_authority);
            }

            let policy_host = candidate.policy_host.as_deref();
            let (body, compressed_by_proxy) = if !multi_candidate {
                match raw_body_opt.take() {
                    Some(UpstreamBody::Owned(mut owned_body)) => {
                        // 统一在传输分叉前执行条件压缩，确保 Claude / Codex / Gemini / Antigravity / SOCKS5 均生效
                        let compressed =
                            crate::proxy::request_compression::maybe_compress_request_body_for_host_async(
                                &candidate.uri,
                                policy_host,
                                method,
                                headers,
                                &mut owned_body,
                            )
                            .await?;
                        (bytes::Bytes::from(owned_body), compressed)
                    }
                    Some(UpstreamBody::Shared(shared)) => {
                        shared_plain_body = Some(shared.clone());
                        maybe_compress_shared_body_for_host_async(
                            &candidate.uri,
                            policy_host,
                            method,
                            headers,
                            &shared,
                        )
                        .await?
                    }
                    None => (bytes::Bytes::new(), false),
                }
            } else {
                let host_cooling_down = policy_host
                    .is_some_and(crate::proxy::request_compression::is_host_in_gzip_cooldown);
                if let (false, Some(gz)) = (host_cooling_down, cached_compressed_body.as_ref()) {
                    if let Ok(len_header) = http::HeaderValue::from_str(&gz.len().to_string()) {
                        headers.insert(
                            http::header::CONTENT_ENCODING,
                            http::HeaderValue::from_static(UPLOAD_ENCODING),
                        );
                        headers.insert(http::header::CONTENT_LENGTH, len_header);
                        (gz.clone(), true)
                    } else if let Some(plain) = shared_plain_body.as_ref() {
                        (plain.clone(), false)
                    } else {
                        (gz.clone(), true)
                    }
                } else if let Some(initial) = raw_body_opt.take() {
                    // Attempt 0: consume `Owned(Vec<u8>)` or borrow `Shared(Bytes)` directly
                    // without cloning the 5–10 MiB plaintext buffer.
                    match initial {
                        UpstreamBody::Owned(mut owned_body) => {
                            if host_cooling_down {
                                let plain = bytes::Bytes::from(owned_body);
                                shared_plain_body = Some(plain.clone());
                                (plain, false)
                            } else {
                                let compressed =
                                    crate::proxy::request_compression::maybe_compress_request_body_for_host_async(
                                        &candidate.uri,
                                        policy_host,
                                        method,
                                        headers,
                                        &mut owned_body,
                                    )
                                    .await?;
                                let body_bytes = bytes::Bytes::from(owned_body);
                                if compressed {
                                    cached_compressed_body = Some(body_bytes.clone());
                                } else {
                                    compression_permanently_skipped = true;
                                    shared_plain_body = Some(body_bytes.clone());
                                }
                                (body_bytes, compressed)
                            }
                        }
                        UpstreamBody::Shared(shared) => {
                            shared_plain_body = Some(shared.clone());
                            if host_cooling_down {
                                (shared, false)
                            } else {
                                let (body_bytes, compressed) =
                                    maybe_compress_shared_body_for_host_async(
                                        &candidate.uri,
                                        policy_host,
                                        method,
                                        headers,
                                        &shared,
                                    )
                                    .await?;
                                if compressed {
                                    cached_compressed_body = Some(body_bytes.clone());
                                } else {
                                    compression_permanently_skipped = true;
                                }
                                (body_bytes, compressed)
                            }
                        }
                    }
                } else if host_cooling_down || compression_permanently_skipped {
                    if let Some(plain) = shared_plain_body.as_ref() {
                        (plain.clone(), false)
                    } else if let Some(gz) = cached_compressed_body.as_ref() {
                        // Rare path: attempt 0 compressed an owned Vec, failed over, and this
                        // mirror is in 415 cooldown -> lazily restore exact plaintext once.
                        let mut scratch_headers = headers.clone();
                        let restored =
                            crate::proxy::request_compression::rollback_compressed_request_for_415(
                                &mut scratch_headers,
                                gz,
                            )?;
                        let plain = bytes::Bytes::from(restored);
                        shared_plain_body = Some(plain.clone());
                        (plain, false)
                    } else {
                        (bytes::Bytes::new(), false)
                    }
                } else if let Some(plain) = shared_plain_body.as_ref() {
                    let (body_bytes, compressed) = maybe_compress_shared_body_for_host_async(
                        &candidate.uri,
                        policy_host,
                        method,
                        headers,
                        plain,
                    )
                    .await?;
                    if compressed {
                        cached_compressed_body = Some(body_bytes.clone());
                    } else {
                        compression_permanently_skipped = true;
                    }
                    (body_bytes, compressed)
                } else {
                    (bytes::Bytes::new(), false)
                }
            };

            let use_fast_connect = multi_candidate && has_more_candidates;
            let send_result = self
                .send_once(
                    &candidate.uri,
                    &candidate.url,
                    candidate.target_for_log.as_deref(),
                    method,
                    headers,
                    extensions,
                    body.clone(),
                    request_is_streaming,
                    preserve_exact_header_case,
                    effective_deadline,
                    send_timeout,
                    use_fast_connect,
                    provider_proxy_url,
                )
                .await;

            // 若代理主动启用了上传压缩而上游返回 415 Unsupported Media Type 或明确拒绝
            // 压缩体的 400 Bad Request：立刻对该主机写入冷却期、无损还原原始请求体并去掉
            // Content-Encoding 后原地重试一次。普通 400 参数校验错误原样返回、绝不重发或冷却。
            let send_result = match send_result {
                Ok(response)
                    if compressed_by_proxy
                        && matches!(
                            response.status(),
                            http::StatusCode::UNSUPPORTED_MEDIA_TYPE
                                | http::StatusCode::BAD_REQUEST
                        ) =>
                {
                    let status = response.status();
                    let (response, should_retry) = if status == http::StatusCode::BAD_REQUEST {
                        super::request_compression::buffer_400_for_rejection_check(
                            response,
                            64 * 1024,
                            Duration::from_secs(5),
                            crate::proxy::request_compression::is_zstd_400_rejection_body,
                        )
                        .await
                    } else {
                        (response, true)
                    };
                    if !should_retry {
                        Ok(response)
                    } else {
                        if let Some(host) = policy_host {
                            crate::proxy::request_compression::record_host_gzip_415_for_host(host);
                        }
                        let now = tokio::time::Instant::now();
                        let deadline_passed = effective_deadline.is_some_and(|at| at <= now);
                        if !deadline_passed {
                            let restored_bytes = if let Some(plain) = shared_plain_body.as_ref() {
                                http::HeaderValue::from_str(&plain.len().to_string())
                                    .map(|len_header| {
                                        headers.remove(http::header::CONTENT_ENCODING);
                                        headers.insert(http::header::CONTENT_LENGTH, len_header);
                                        plain.clone()
                                    })
                                    .map_err(|e| {
                                        ProxyError::ForwardFailed(format!(
                                            "Invalid restored Content-Length header: {e}"
                                        ))
                                    })
                            } else {
                                crate::proxy::request_compression::rollback_compressed_request_for_415(
                                    headers, &body,
                                )
                                .map(|restored| {
                                    let restored = bytes::Bytes::from(restored);
                                    shared_plain_body = Some(restored.clone());
                                    restored
                                })
                            };
                            match restored_bytes {
                                Ok(restored) => {
                                    let log_target = candidate.log_target();
                                    log::warn!(
                                        "[RequestCompression] Upstream {log_target} returned {} for a compressed request; cooling down host and retrying uncompressed",
                                        status.as_u16()
                                    );
                                    // 尽量排空小体积拒绝响应体，保持底层长连接可复用
                                    let _ = response.bytes_with_limit(16 * 1024).await;
                                    let retry_timeout = effective_deadline
                                        .map(|at| {
                                            at.saturating_duration_since(
                                                tokio::time::Instant::now(),
                                            )
                                        })
                                        .unwrap_or(timeout);
                                    self.send_once(
                                        &candidate.uri,
                                        &candidate.url,
                                        Some(log_target.as_ref()),
                                        method,
                                        headers,
                                        extensions,
                                        restored,
                                        request_is_streaming,
                                        preserve_exact_header_case,
                                        effective_deadline,
                                        retry_timeout,
                                        false,
                                        provider_proxy_url,
                                    )
                                    .await
                                }
                                Err(err) => {
                                    log::warn!(
                                        "[RequestCompression] Failed to restore body after {} for {}: {err}",
                                        status.as_u16(),
                                        candidate.log_target()
                                    );
                                    Ok(response)
                                }
                            }
                        } else {
                            Ok(response)
                        }
                    }
                }
                other => other,
            };

            match send_result {
                Ok(response) => {
                    let status = response.status();
                    let resp_headers = response.headers();
                    if multi_candidate
                        && is_luchikey_non_gateway_hijack_or_edge_response(status, resp_headers)
                    {
                        if let Some((health, family_key, configured_idx, plan)) = failover_ctx {
                            if plan.probe_primary && attempt_pos == 0 {
                                health.refresh_fallback_timer_at(
                                    family_key,
                                    configured_idx,
                                    Instant::now(),
                                );
                            }
                        }
                        let outer_deadline_passed =
                            deadline.is_some_and(|at| at <= tokio::time::Instant::now());
                        let replay_safe = repeatable
                            || is_luchikey_replay_safe_failover_response(status, resp_headers);
                        if has_more_candidates && !outer_deadline_passed && replay_safe {
                            log::warn!(
                                "[Forwarder] LuchiKey upstream {} returned non-gateway HTTP {}; failing over to next domain",
                                candidate.log_target(),
                                status.as_u16()
                            );
                            // 排空小体积错误响应体以保持连接池整洁；首字节尚未发往客户端
                            let _ = response.bytes_with_limit(16 * 1024).await;
                            continue;
                        }
                        if !replay_safe {
                            prefer_next_mirror(
                                failover_ctx,
                                current_start_epoch,
                                candidates.next_domain_index(attempt_pos),
                            );
                        }
                        return Ok(response);
                    }

                    if let (Some((health, family_key, configured_idx, plan)), Some(domain_idx)) =
                        (failover_ctx, candidate.domain_index)
                    {
                        if (attempt_pos > 0 || plan.probe_primary || plan.pending_healthy_notify)
                            && is_luchikey_sticky_healthy_response(status, resp_headers)
                        {
                            health.commit_healthy_at(
                                family_key,
                                configured_idx,
                                current_start_epoch,
                                domain_idx,
                                Instant::now(),
                            );
                        }
                    }
                    return Ok(response);
                }
                Err(SendFailure {
                    error: err,
                    may_have_reached_upstream,
                }) => {
                    if multi_candidate && is_luchikey_failover_proxy_error(&err) {
                        if let Some((health, family_key, configured_idx, plan)) = failover_ctx {
                            if plan.probe_primary && attempt_pos == 0 {
                                health.refresh_fallback_timer_at(
                                    family_key,
                                    configured_idx,
                                    Instant::now(),
                                );
                            }
                        }
                        let outer_deadline_passed =
                            deadline.is_some_and(|at| at <= tokio::time::Instant::now());
                        let replay_safe = repeatable || !may_have_reached_upstream;
                        if !may_have_reached_upstream
                            && attempt_pos == 0
                            && has_more_candidates
                            && !outer_deadline_passed
                            && replay_safe
                        {
                            if let (
                                Some((health, family_key, configured_idx, _)),
                                Some(failed_idx),
                                Some(ref racer),
                            ) = (failover_ctx, candidate.domain_index, &mirror_racer)
                            {
                                let race_budget = deadline
                                    .map(|at| {
                                        at.saturating_duration_since(tokio::time::Instant::now())
                                            .min(HTTP_ATTEMPT0_MIRROR_RACE_BUDGET)
                                    })
                                    .unwrap_or(HTTP_ATTEMPT0_MIRROR_RACE_BUDGET);
                                if !race_budget.is_zero() {
                                    if let Some(winner_idx) = racer(
                                        family_key.to_string(),
                                        configured_idx,
                                        failed_idx,
                                        race_budget,
                                    )
                                    .await
                                    {
                                        candidates.promote_domain_after(attempt_pos, winner_idx);
                                        // Sync epoch after the race commits the winner so subsequent
                                        // commit / prefer_next_mirror calls in this loop are not
                                        // dropped by `state.epoch != expected_epoch`.
                                        current_start_epoch = health.epoch_for_family(family_key);
                                    }
                                }
                            }
                        }
                        if has_more_candidates && !outer_deadline_passed && replay_safe {
                            log::warn!(
                                "[Forwarder] LuchiKey upstream {} failed before response headers ({err}); failing over to next domain",
                                candidate.log_target()
                            );
                            last_error = Some(err);
                            continue;
                        }
                        if !replay_safe {
                            log::warn!(
                                "[Forwarder] LuchiKey upstream {} failed after the request may have been delivered ({err}); not re-sending it to another domain",
                                candidate.log_target()
                            );
                            // A timeout says nothing about the domain; a broken connection does.
                            if matches!(err, ProxyError::ForwardFailed(_)) {
                                prefer_next_mirror(
                                    failover_ctx,
                                    current_start_epoch,
                                    candidates.next_domain_index(attempt_pos),
                                );
                            }
                        }
                    }
                    return Err(err);
                }
            }
        }

        Err(last_error.unwrap_or_else(|| {
            ProxyError::ForwardFailed("No upstream candidates available".into())
        }))
    }

    #[allow(clippy::too_many_arguments)]
    async fn send_once(
        &self,
        uri: &http::Uri,
        url: &str,
        target_for_log: Option<&str>,
        method: &http::Method,
        headers: &http::HeaderMap,
        extensions: &Extensions,
        body: bytes::Bytes,
        request_is_streaming: bool,
        preserve_exact_header_case: bool,
        effective_deadline: Option<tokio::time::Instant>,
        send_timeout: std::time::Duration,
        use_fast_connect: bool,
        provider_proxy_url: Option<&str>,
    ) -> Result<ProxyResponse, SendFailure> {
        let luchikey_h2_exempt = uri.host().is_some_and(is_luchikey_gateway_host);
        let pool = crate::proxy::http_client::UploadPool::for_body_len(body.len());
        let uri_host = uri.host().map(str::to_string);
        let is_loopback = crate::proxy::http_client::is_loopback_url(url);
        let global_proxy_url = crate::proxy::http_client::get_current_proxy_url();
        let trimmed_provider_proxy = provider_proxy_url.map(str::trim).filter(|s| !s.is_empty());
        let has_explicit_proxy = trimmed_provider_proxy.is_some() || global_proxy_url.is_some();
        let initial_proxy_scope = if is_loopback {
            crate::proxy::error::ProxyErrorScope::Direct
        } else if let Some(ref global) = global_proxy_url {
            crate::proxy::error::ProxyErrorScope::Global(crate::proxy::http_client::mask_url(
                global,
            ))
        } else if let Some(provider_proxy) = trimmed_provider_proxy {
            crate::proxy::error::ProxyErrorScope::Provider(crate::proxy::http_client::mask_url(
                provider_proxy,
            ))
        } else {
            crate::proxy::error::ProxyErrorScope::System(None)
        };
        let (effective_proxy_url, pooled_client) =
            crate::proxy::http_client::forwarder_route_for_provider_with_connect_async(
                url,
                provider_proxy_url,
                pool,
                use_fast_connect,
                move |proxy_url| {
                    let is_socks = proxy_url.map(is_socks_proxy_url).unwrap_or(false);
                    should_use_pooled_reqwest_client(
                        is_socks,
                        preserve_exact_header_case,
                        uri_host.as_deref(),
                    )
                },
            )
            .await
            .map_err(|err| map_route_build_error(&err, &initial_proxy_scope))?;
        let proxy_scope = match initial_proxy_scope {
            crate::proxy::error::ProxyErrorScope::System(None) => {
                crate::proxy::error::ProxyErrorScope::System(
                    effective_proxy_url
                        .as_deref()
                        .map(crate::proxy::http_client::mask_url),
                )
            }
            other => other,
        };
        let is_socks_proxy = effective_proxy_url
            .as_deref()
            .map(is_socks_proxy_url)
            .unwrap_or(false);

        // 发送请求
        Ok(if let Some(mut client) = pooled_client {
            // OpenAI / Copilot / Codex 类后端及自家 LuchiKey 5 域网关（Nginx + Sub2API，
            // RFC 7540/9113 HTTP/2 header 全小写无关）均走 reqwest HTTP/2 连接池，享受
            // H2 多路复用、2 MiB / 4 MiB 静态初始流控窗口与 idle keep-alive；SOCKS5 也只能走 reqwest。
            log::debug!(
                "[Forwarder] Using pooled reqwest client (preserve_exact_header_case={preserve_exact_header_case}, luchikey_h2_exempt={luchikey_h2_exempt}, socks_proxy={is_socks_proxy})"
            );
            // 最多发送两次。未配置显式代理时客户端按「跟随系统代理」构建，而系统代理只在
            // 构建时解析一次：系统代理在运行期退出或换端口后，全局客户端还往旧端口连、
            // 立刻被拒。连接被拒就换一个按当前系统代理状态新建的候选客户端再试一次，重试
            // 成功才替换全局客户端；重试也被拒说明与系统代理无关，别的上游的连接池不受影响。
            // 重试用的是候选客户端时，记下它新建时看到的全局代际，成功后据此判断能否替换全局客户端
            let mut candidate_generation = None;
            let response = loop {
                let mut request = client.request(method.clone(), url);
                if request_is_streaming {
                    // reqwest 的 timeout 是整请求超时；流式请求交给 response_processor
                    // 的首包/静默期超时控制，避免长流被总时长误杀。
                    // Only bound waiting for response headers here. Once headers arrive the
                    // stream owns its first-chunk and idle windows; a short total reqwest
                    // timeout would truncate otherwise healthy long completions.
                    request = request.timeout(std::time::Duration::from_secs(24 * 60 * 60));
                } else if effective_deadline.is_some() || !self.non_streaming_timeout.is_zero() {
                    // 有总截止时间或 GET/HEAD 多域预算时只拿剩余时间，重试不会重新获得完整超时
                    let remaining = effective_deadline.map_or(send_timeout, |at| {
                        at.saturating_duration_since(tokio::time::Instant::now())
                    });
                    request = request.timeout(remaining);
                }
                request = apply_reqwest_request_headers(request, headers);
                let header_deadline = if request_is_streaming {
                    Some(effective_deadline.expect("streaming requests have a header deadline"))
                } else {
                    None
                };
                let send = request.body(body.clone()).send();
                match send_awaiting_headers(send, header_deadline).await {
                    Ok(response) => break Ok(response),
                    Err(SendError::FirstByteTimeout) => {
                        let scope = if candidate_generation.is_some() {
                            &crate::proxy::error::ProxyErrorScope::System(None)
                        } else {
                            &proxy_scope
                        };
                        break Err(SendFailure::from(map_first_byte_timeout_error(
                            send_timeout,
                            scope,
                        )));
                    }
                    Err(SendError::Transport(error)) => {
                        // 截止时间已过就不再重试，保留原始连接错误
                        let deadline_passed =
                            effective_deadline.is_some_and(|at| at <= tokio::time::Instant::now());
                        // 显式代理（全局或供应商级）不可达时绝不静默回退到系统代理/直连
                        let candidate = if !has_explicit_proxy
                            && candidate_generation.is_none()
                            && !deadline_passed
                            && is_stale_system_proxy_refusal(&error, url)
                        {
                            crate::proxy::http_client::system_proxy_no_redirect_candidate_async(
                                pool,
                            )
                            .await
                        } else {
                            None
                        };
                        match candidate {
                            Some((fresh, seen_generation)) => {
                                let redacted = target_for_log
                                    .map(std::borrow::Cow::Borrowed)
                                    .unwrap_or_else(|| {
                                        std::borrow::Cow::Owned(crate::redact_url_for_log(url))
                                    });
                                log::warn!(
                                    "[Forwarder] System proxy connection refused for {redacted}, retrying with refreshed system-proxy client"
                                );
                                client = fresh;
                                candidate_generation = Some(seen_generation);
                            }
                            None => {
                                let may_have_reached_upstream = !error.is_connect();
                                let scope = if candidate_generation.is_some() {
                                    &crate::proxy::error::ProxyErrorScope::System(None)
                                } else {
                                    &proxy_scope
                                };
                                break Err(SendFailure {
                                    error: map_reqwest_send_error_with_scope(error, scope),
                                    may_have_reached_upstream,
                                });
                            }
                        }
                    }
                }
            };
            let response = response?;
            if let Some(seen_generation) = candidate_generation {
                crate::proxy::http_client::adopt_system_proxy_no_redirect_candidate_async(
                    client,
                    seen_generation,
                    pool,
                )
                .await;
            }
            ProxyResponse::Reqwest(response)
        } else {
            // HTTP 代理或直连：走 hyper raw write（保持 header 大小写）
            // 如果有 HTTP 代理，hyper_client 会用 CONNECT 隧道穿过代理
            let redacted_target = target_for_log
                .map(std::borrow::Cow::Borrowed)
                .unwrap_or_else(|| std::borrow::Cow::Owned(crate::redact_url_for_log(url)));
            let send = crate::proxy::hyper_client::send_request_with_fallback_policy(
                uri.clone(),
                redacted_target.as_ref(),
                method.clone(),
                headers.clone(),
                extensions.clone(),
                body,
                send_timeout,
                effective_proxy_url.as_deref(),
                !has_explicit_proxy,
            );
            let sent = if let Some(deadline) = effective_deadline {
                tokio::time::timeout_at(deadline, send)
                    .await
                    .map_err(|_| map_hyper_deadline_timeout_error(send_timeout, &proxy_scope))?
            } else {
                send.await
            };
            sent.map_err(|error| {
                // 必须在中文映射前基于 hyper_client 原始前缀判定连接阶段，避免破坏故障转移边界。
                let may_have_reached_upstream =
                    !crate::proxy::hyper_client::is_upstream_connect_failure(&error);
                SendFailure {
                    error: map_hyper_send_error(error, &proxy_scope),
                    may_have_reached_upstream,
                }
            })?
        })
    }
}

/// Steers the NEXT request to the mirror after `attempt_pos` without re-sending this one.
/// The client's own retry then avoids a domain that just broke mid-request, while this
/// request is never duplicated by us.
fn prefer_next_mirror(
    failover_ctx: Option<(&LuchiKeyDomainHealth, &str, usize, &DomainFailoverPlan<'_>)>,
    expected_epoch: u64,
    next_domain_index: Option<usize>,
) {
    if let (Some((health, family_key, configured_idx, _)), Some(next_idx)) =
        (failover_ctx, next_domain_index)
    {
        health.prefer_next_mirror_at(
            family_key,
            configured_idx,
            expected_epoch,
            next_idx,
            Instant::now(),
        );
    }
}

/// Copies prepared outbound headers onto a `reqwest::RequestBuilder`, omitting `Host`.
///
/// `OutboundHeaderPlan` and `replace_host_header` populate `Host` for the raw HTTP/1.1
/// `hyper_client` path. On the pooled `reqwest` path, `hyper-util` already populates
/// `Host` automatically for HTTP/1.1 (`set_host = true`), whereas over HTTP/2 (`h2`)
/// forwarding an explicit `Host` header makes `h2` emit BOTH `:authority` and `host` in
/// the same HEADERS frame — which Nginx 1.26+ rejects immediately with `400 Bad Request`.
fn apply_reqwest_request_headers(
    mut request: reqwest::RequestBuilder,
    headers: &http::HeaderMap,
) -> reqwest::RequestBuilder {
    for (key, value) in headers {
        if key == http::header::HOST {
            continue;
        }
        request = request.header(key, value);
    }
    request
}

/// Decide whether an upstream request should use the pooled `reqwest` client (HTTP/2
/// multiplexing + adaptive window + keep-alive) rather than the HTTP/1.1 raw header-case
/// preserving `hyper_client` path.
///
/// LuchiKey's own 3-domain gateways (`*.luchikey.com`, `*.luchikey.cn`, `*.luchi.cc`)
/// terminate on Nginx + Sub2API and are strictly header-case-insensitive (and RFC 7540/9113
/// mandates lowercase headers on HTTP/2), so exempting them lets Claude/Anthropic traffic
/// reuse HTTP/2 streams instead of falling back to HTTP/1.1 per-request connections.
/// Third-party upstreams keep exact HTTP/1.1 header casing unchanged.
pub(super) fn should_use_pooled_reqwest_client(
    is_socks_proxy: bool,
    preserve_exact_header_case: bool,
    target_host: Option<&str>,
) -> bool {
    is_socks_proxy
        || !preserve_exact_header_case
        || target_host.is_some_and(is_luchikey_gateway_host)
}

/// pooled reqwest 路径一次发送没拿到响应头
enum SendError {
    /// 流式请求在首包截止时间内没等到响应头
    FirstByteTimeout,
    /// 传输失败。保留 reqwest 原始错误，调用方据此判断要不要换客户端重试
    Transport(reqwest::Error),
}

/// 发送请求，只等响应头；响应体交给 response_processor 的首包/静默期超时控制
async fn send_awaiting_headers(
    send: impl std::future::Future<Output = Result<reqwest::Response, reqwest::Error>>,
    header_deadline: Option<tokio::time::Instant>,
) -> Result<reqwest::Response, SendError> {
    let response = match header_deadline {
        Some(deadline) => tokio::time::timeout_at(deadline, send)
            .await
            .map_err(|_| SendError::FirstByteTimeout)?,
        None => send.await,
    };
    response.map_err(SendError::Transport)
}

/// 连接失败是否值得换一个按当前系统代理状态新建的客户端重试
///
/// 系统代理在运行期退出或换端口后，按旧状态构建的客户端往旧端口建连接，会立刻被拒。
/// 其余连不上的原因（超时、DNS、TLS、被防火墙拦截）换个客户端也一样，重试只会把
/// failover 前的等待拖长。本机上游走的是直连客户端，与系统代理无关。
pub(super) fn is_stale_system_proxy_refusal(error: &reqwest::Error, url: &str) -> bool {
    use crate::proxy::error::{classify_reqwest_error, NetworkErrorKind};

    classify_reqwest_error(error) == NetworkErrorKind::Refused
        && !crate::proxy::http_client::is_loopback_url(url)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::proxy::forwarder::tests::test_forwarder;
    use crate::proxy::hyper_client::OriginalHeaderCases;
    use crate::proxy::request_compression::{
        global_host_cooldown, is_host_in_gzip_cooldown, MIN_COMPRESS_BYTES,
    };
    use std::sync::{
        atomic::{AtomicUsize, Ordering},
        Arc, Mutex,
    };
    use std::time::Duration;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    #[test]
    fn recognizes_socks_schemes_case_insensitively() {
        for url in [
            "socks5://127.0.0.1:1080",
            "socks5h://user:pass@127.0.0.1:1080",
            "SOCKS5://127.0.0.1:1080",
            "  Socks4a://127.0.0.1:1080  ",
        ] {
            assert!(is_socks_proxy_url(url), "expected socks scheme for {url}");
        }
        for url in [
            "http://127.0.0.1:7890",
            "https://proxy.example:443",
            "代理://127.0.0.1:1080",
            "",
        ] {
            assert!(!is_socks_proxy_url(url), "unexpected socks match for {url}");
        }
    }

    #[derive(Debug, Clone)]
    struct RecordedHttpRequest {
        headers_raw: String,
        content_encoding: Option<String>,
        content_length: usize,
        has_connection_header: bool,
        body: Vec<u8>,
    }

    /// Minimal HTTP/1.1 keep-alive capture server that counts accepted TCP sockets
    /// and returns `415 Unsupported Media Type` when `reject_gzip` is true and the
    /// request arrives compressed.
    async fn spawn_capture_server(
        reject_gzip: bool,
    ) -> (
        String,
        Arc<AtomicUsize>,
        Arc<Mutex<Vec<RecordedHttpRequest>>>,
        tokio::task::JoinHandle<()>,
    ) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let accepts = Arc::new(AtomicUsize::new(0));
        let recorded = Arc::new(Mutex::new(Vec::new()));
        let accepts_srv = accepts.clone();
        let recorded_srv = recorded.clone();

        let handle = tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else {
                    break;
                };
                accepts_srv.fetch_add(1, Ordering::SeqCst);
                let recorded_conn = recorded_srv.clone();
                tokio::spawn(async move {
                    let mut pending = Vec::new();
                    let mut chunk = [0u8; 16 * 1024];
                    loop {
                        let header_end = loop {
                            if let Some(pos) = pending.windows(4).position(|w| w == b"\r\n\r\n") {
                                break pos + 4;
                            }
                            let Ok(n) = socket.read(&mut chunk).await else {
                                return;
                            };
                            if n == 0 {
                                return;
                            }
                            pending.extend_from_slice(&chunk[..n]);
                        };

                        let headers_raw =
                            String::from_utf8_lossy(&pending[..header_end]).into_owned();
                        let mut content_length = 0usize;
                        let mut content_encoding = None;
                        let mut has_connection_header = false;
                        for line in headers_raw.lines().skip(1) {
                            if let Some((name, val)) = line.split_once(':') {
                                let lower = name.trim().to_ascii_lowercase();
                                let trimmed = val.trim();
                                if lower == "content-length" {
                                    content_length = trimmed.parse().unwrap_or(0);
                                } else if lower == "content-encoding" {
                                    content_encoding = Some(trimmed.to_ascii_lowercase());
                                } else if lower == "connection" {
                                    has_connection_header = true;
                                }
                            }
                        }

                        while pending.len() < header_end + content_length {
                            let Ok(n) = socket.read(&mut chunk).await else {
                                return;
                            };
                            if n == 0 {
                                return;
                            }
                            pending.extend_from_slice(&chunk[..n]);
                        }

                        let body = pending[header_end..header_end + content_length].to_vec();
                        pending.drain(..header_end + content_length);

                        let is_gzip = content_encoding.as_deref() == Some(UPLOAD_ENCODING);
                        recorded_conn.lock().unwrap().push(RecordedHttpRequest {
                            headers_raw,
                            content_encoding,
                            content_length,
                            has_connection_header,
                            body,
                        });

                        let (status_line, resp_body) = if reject_gzip && is_gzip {
                            (
                                "HTTP/1.1 415 Unsupported Media Type",
                                r#"{"error":"gzip_not_allowed"}"#,
                            )
                        } else {
                            ("HTTP/1.1 200 OK", r#"{"ok":true}"#)
                        };
                        let resp = format!(
                            "{status_line}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: keep-alive\r\n\r\n{resp_body}",
                            resp_body.len()
                        );
                        if socket.write_all(resp.as_bytes()).await.is_err() {
                            return;
                        }
                    }
                });
            }
        });

        (
            format!("http://{addr}/v1/responses"),
            accepts,
            recorded,
            handle,
        )
    }

    fn large_json_bytes(min_len: usize) -> Vec<u8> {
        let item = r#"{"role":"user","content":"persistent keep-alive and upload gzip benchmark payload "},"#;
        let mut s = String::from(r#"{"model":"gpt-5.4","input":["#);
        while s.len() + item.len() < min_len {
            s.push_str(item);
        }
        s.push_str(r#"{"role":"user","content":"end"}]}"#);
        s.into_bytes()
    }

    /// Large uploads never share a connection with small requests, each kind reuses its own, and
    /// both follow a change of the proxy settings.
    #[tokio::test]
    #[serial_test::serial]
    async fn large_bodies_use_their_own_connections_and_follow_the_proxy() {
        use crate::proxy::http_client::{
            apply_proxy, test_support::SystemProxyEnv, LARGE_UPLOAD_MIN_BYTES,
        };
        let _ = rustls::crypto::ring::default_provider().install_default();
        let _env = SystemProxyEnv::enter();
        let forwarder = test_forwarder(Duration::from_secs(10), Duration::from_secs(10));
        let sizes = [
            16,
            LARGE_UPLOAD_MIN_BYTES,
            LARGE_UPLOAD_MIN_BYTES - 1,
            LARGE_UPLOAD_MIN_BYTES * 2,
            16,
        ];

        for _ in 0..2 {
            // As a plain HTTP proxy, the capture server sees every connection we open.
            let (server_url, accepts, recorded, server) = spawn_capture_server(false).await;
            apply_proxy(Some(server_url.trim_end_matches("/v1/responses"))).unwrap();
            for size in sizes {
                let response = forwarder
                    .send_upstream(
                        "http://upload-pool.test/v1/responses",
                        "upload-pool-test",
                        &http::Method::POST,
                        http::HeaderMap::new(),
                        &http::Extensions::new(),
                        vec![b'x'; size],
                        false,
                        false,
                        None,
                        None,
                    )
                    .await
                    .expect("send_upstream must succeed");
                response.bytes_with_limit(64 * 1024).await.unwrap();
            }
            server.abort();

            let received: Vec<_> = recorded
                .lock()
                .unwrap()
                .iter()
                .map(|r| r.body.len())
                .collect();
            assert_eq!(received, sizes);
            assert_eq!(accepts.load(Ordering::SeqCst), 2);
        }
    }

    #[tokio::test]
    async fn send_upstream_strips_connection_close_and_reuses_pool_on_both_paths() {
        let _ = rustls::crypto::ring::default_provider().install_default();

        for preserve_exact_header_case in [false, true] {
            let (url, accepts, recorded, server) = spawn_capture_server(false).await;
            let forwarder = test_forwarder(Duration::from_secs(10), Duration::from_secs(10));
            let host_authority = url
                .strip_prefix("http://")
                .unwrap()
                .split('/')
                .next()
                .unwrap()
                .to_string();

            let mut extensions = http::Extensions::new();
            if preserve_exact_header_case {
                extensions.insert(OriginalHeaderCases {
                    cases: vec![
                        ("host".into(), b"Host".to_vec()),
                        ("connection".into(), b"Connection".to_vec()),
                        ("content-type".into(), b"Content-Type".to_vec()),
                    ],
                });
            }

            for _ in 0..4 {
                let mut headers = http::HeaderMap::new();
                headers.insert(
                    http::header::HOST,
                    http::HeaderValue::from_str(&host_authority).unwrap(),
                );
                headers.insert(
                    http::header::CONNECTION,
                    http::HeaderValue::from_static("close"),
                );
                headers.insert("keep-alive", http::HeaderValue::from_static("timeout=1"));
                headers.insert("proxy-connection", http::HeaderValue::from_static("close"));
                headers.insert(
                    http::header::CONTENT_TYPE,
                    http::HeaderValue::from_static("application/json"),
                );

                let resp = forwarder
                    .send_upstream(
                        &url,
                        "loopback-pool-test",
                        &http::Method::POST,
                        headers,
                        &extensions,
                        br#"{"ping":true}"#.to_vec(),
                        false,
                        preserve_exact_header_case,
                        None,
                        None,
                    )
                    .await
                    .expect("send_upstream must succeed");
                assert_eq!(resp.status(), http::StatusCode::OK);
                let bytes = resp.bytes_with_limit(64 * 1024).await.unwrap();
                assert_eq!(bytes.as_ref(), br#"{"ok":true}"#);
            }

            server.abort();

            let reqs = recorded.lock().unwrap();
            assert_eq!(reqs.len(), 4);
            for (idx, req) in reqs.iter().enumerate() {
                assert!(
                    !req.has_connection_header,
                    "preserve_exact_header_case={preserve_exact_header_case} req#{idx} leaked Connection header: {}",
                    req.headers_raw
                );
            }
            assert_eq!(
                accepts.load(Ordering::SeqCst),
                1,
                "preserve_exact_header_case={preserve_exact_header_case} must reuse 1 TCP connection after stripping Connection: close"
            );
        }
    }

    #[tokio::test]
    #[serial_test::serial]
    async fn send_upstream_gzip_415_retries_uncompressed_and_cools_down_host_only() {
        let _ = rustls::crypto::ring::default_provider().install_default();
        let payload = large_json_bytes(MIN_COMPRESS_BYTES + 8192);

        for (preserve_exact_header_case, test_host, sibling_host) in [
            (
                false,
                "retry415-reqwest.luchi.cc",
                "sibling-reqwest.luchikey.cn",
            ),
            (
                true,
                "retry415-hyper.luchi.cc",
                "sibling-hyper.luchikey.com",
            ),
        ] {
            global_host_cooldown().clear();
            let (url, accepts, recorded, server) = spawn_capture_server(true).await;
            let forwarder = test_forwarder(Duration::from_secs(10), Duration::from_secs(10));
            let host_authority = url
                .strip_prefix("http://")
                .unwrap()
                .split('/')
                .next()
                .unwrap()
                .to_string();

            let mut extensions = http::Extensions::new();
            if preserve_exact_header_case {
                extensions.insert(OriginalHeaderCases {
                    cases: vec![
                        ("host".into(), b"Host".to_vec()),
                        ("content-type".into(), b"Content-Type".to_vec()),
                    ],
                });
            }

            let make_headers = || {
                let mut h = http::HeaderMap::new();
                h.insert(
                    http::header::HOST,
                    http::HeaderValue::from_str(&host_authority).unwrap(),
                );
                h.insert(
                    http::header::CONTENT_TYPE,
                    http::HeaderValue::from_static("application/json"),
                );
                h
            };

            // Request #1: sent compressed -> upstream rejects with 415 -> automatic lossless
            // uncompressed retry succeeds with 200 OK and places host in cooldown.
            let resp1 = forwarder
                .send_upstream_with_policy_host(
                    &url,
                    test_host,
                    &http::Method::POST,
                    make_headers(),
                    &extensions,
                    payload.clone(),
                    false,
                    preserve_exact_header_case,
                    None,
                    Some(test_host),
                )
                .await
                .expect("415 retry should transparently recover");
            assert_eq!(resp1.status(), http::StatusCode::OK);
            let _ = resp1.bytes_with_limit(64 * 1024).await.unwrap();
            assert!(is_host_in_gzip_cooldown(test_host));
            assert!(!is_host_in_gzip_cooldown(sibling_host));

            // Request #2 to same host during cooldown: sent uncompressed immediately (1 wire request).
            let resp2 = forwarder
                .send_upstream_with_policy_host(
                    &url,
                    test_host,
                    &http::Method::POST,
                    make_headers(),
                    &extensions,
                    payload.clone(),
                    false,
                    preserve_exact_header_case,
                    None,
                    Some(test_host),
                )
                .await
                .expect("cooldown bypass request should succeed");
            assert_eq!(resp2.status(), http::StatusCode::OK);
            let _ = resp2.bytes_with_limit(64 * 1024).await.unwrap();

            // Request #3 to sibling LuchiKey host (using a server that accepts gzip):
            // unaffected by test_host cooldown -> arrives compressed and decodes cleanly.
            let (ok_url, _ok_accepts, ok_recorded, ok_server) = spawn_capture_server(false).await;
            let ok_authority = ok_url
                .strip_prefix("http://")
                .unwrap()
                .split('/')
                .next()
                .unwrap()
                .to_string();
            let mut ok_headers = http::HeaderMap::new();
            ok_headers.insert(
                http::header::HOST,
                http::HeaderValue::from_str(&ok_authority).unwrap(),
            );
            ok_headers.insert(
                http::header::CONTENT_TYPE,
                http::HeaderValue::from_static("application/json"),
            );
            let resp3 = forwarder
                .send_upstream_with_policy_host(
                    &ok_url,
                    sibling_host,
                    &http::Method::POST,
                    ok_headers,
                    &extensions,
                    payload.clone(),
                    false,
                    preserve_exact_header_case,
                    None,
                    Some(sibling_host),
                )
                .await
                .expect("sibling host gzip upload must succeed");
            assert_eq!(resp3.status(), http::StatusCode::OK);
            let _ = resp3.bytes_with_limit(64 * 1024).await.unwrap();

            server.abort();
            ok_server.abort();

            let reqs = recorded.lock().unwrap();
            assert_eq!(
                reqs.len(),
                3,
                "preserve_exact_header_case={preserve_exact_header_case}: expected gzip(415) + retry(200) + cooldown-bypass(200)"
            );
            assert_eq!(reqs[0].content_encoding.as_deref(), Some(UPLOAD_ENCODING));
            assert_eq!(reqs[0].content_length, reqs[0].body.len());
            assert!(reqs[0].body.len() < payload.len());
            let decoded0 = zstd::decode_all(&reqs[0].body[..]).unwrap();
            assert_eq!(decoded0, payload);

            assert_eq!(reqs[1].content_encoding, None);
            assert_eq!(reqs[1].content_length, payload.len());
            assert_eq!(reqs[1].body, payload);

            assert_eq!(reqs[2].content_encoding, None);
            assert_eq!(reqs[2].content_length, payload.len());
            assert_eq!(reqs[2].body, payload);

            assert_eq!(
                accepts.load(Ordering::SeqCst),
                1,
                "preserve_exact_header_case={preserve_exact_header_case}: 415 drain + retry + follow-up must reuse the pooled TCP connection"
            );

            let ok_reqs = ok_recorded.lock().unwrap();
            assert_eq!(ok_reqs.len(), 1);
            assert_eq!(
                ok_reqs[0].content_encoding.as_deref(),
                Some(UPLOAD_ENCODING)
            );
            let decoded_ok = zstd::decode_all(&ok_reqs[0].body[..]).unwrap();
            assert_eq!(decoded_ok, payload);
        }

        global_host_cooldown().clear();
    }

    #[test]
    fn luchikey_domain_host_splitting_uri_rewriting_and_host_header_order() {
        assert_eq!(
            split_luchikey_gateway_host("luchikeyai.com"),
            Some(("sub2api".to_string(), 0))
        );
        assert_eq!(
            split_luchikey_gateway_host("sub2api.luchi.cc"),
            Some(("sub2api".to_string(), 1))
        );
        assert_eq!(
            split_luchikey_gateway_host("app.luchikey.org"),
            Some(("sub2api".to_string(), 2))
        );
        assert_eq!(
            split_luchikey_gateway_host("SUB2API.LUCHIKEY.CN."),
            Some(("sub2api".to_string(), 3))
        );
        assert_eq!(
            split_luchikey_gateway_host("edge.api.luchikey.com"),
            Some(("edge.api".to_string(), 4))
        );
        for non_gateway in [
            "luchi.cc",
            "luchikey.cn",
            "luchikey.com",
            "api.openai.com",
            "evil-luchi.cc",
            "127.0.0.1",
            "",
        ] {
            assert_eq!(
                split_luchikey_gateway_host(non_gateway),
                None,
                "unexpected gateway match for {non_gateway}"
            );
        }

        let uri: http::Uri =
            "https://sub2api.luchi.cc:8443/v1beta/models/gemini:streamGenerateContent?alt=sse&key=sk%20123"
                .parse()
                .unwrap();
        let (rewritten, url_str, host_header) =
            rewrite_uri_for_host(&uri, "sub2api.luchikey.cn").unwrap();
        assert_eq!(
            url_str,
            "https://sub2api.luchikey.cn:8443/v1beta/models/gemini:streamGenerateContent?alt=sse&key=sk%20123"
        );
        assert_eq!(rewritten.host(), Some("sub2api.luchikey.cn"));
        assert_eq!(host_header, "sub2api.luchikey.cn:8443");

        let mut headers = http::HeaderMap::new();
        headers.insert("x-first", http::HeaderValue::from_static("1"));
        headers.insert(
            http::header::HOST,
            http::HeaderValue::from_static("sub2api.luchi.cc"),
        );
        headers.insert("x-last", http::HeaderValue::from_static("2"));
        replace_host_header(&mut headers, "sub2api.luchikey.com");
        let keys: Vec<&str> = headers.keys().map(|k| k.as_str()).collect();
        assert_eq!(keys, vec!["x-first", "host", "x-last"]);
        assert_eq!(
            headers.get(http::header::HOST).unwrap(),
            "sub2api.luchikey.com"
        );
    }

    #[test]
    fn luchikey_domain_health_memory_rotation_and_ttl_probe_guard() {
        let health = LuchiKeyDomainHealth::new();
        let t0 = Instant::now();

        assert_eq!(
            health.plan_order_at("sub2api", 0, t0).order,
            [0, 1, 2, 3, 4]
        );
        assert_eq!(
            health.plan_order_at("sub2api", 1, t0).order,
            [1, 2, 3, 4, 0]
        );
        assert_eq!(
            health.plan_order_at("sub2api", 2, t0).order,
            [2, 3, 4, 0, 1]
        );
        assert_eq!(
            health.plan_order_at("sub2api", 3, t0).order,
            [3, 4, 0, 1, 2]
        );
        assert_eq!(
            health.plan_order_at("sub2api", 4, t0).order,
            [4, 0, 1, 2, 3]
        );

        let p1 = health.plan_order_at("sub2api", 0, t0);
        health.commit_healthy_at("sub2api", 0, p1.start_epoch, 1, t0);
        drop(p1);
        assert_eq!(health.active_index_for("sub2api"), Some(1));

        // Within TTL, remembered healthy domain (.cn) is tried first.
        let p2 = health.plan_order_at("sub2api", 0, t0 + Duration::from_secs(10));
        assert_eq!(p2.order, [1, 2, 3, 4, 0]);
        assert!(!p2.probe_primary);
        drop(p2);

        // After TTL expires, exactly one probe tries configured primary (.cc) first.
        let after_ttl = t0 + LUCHIKEY_FAILOVER_TTL + Duration::from_secs(1);
        let probe = health.plan_order_at("sub2api", 0, after_ttl);
        assert_eq!(probe.order, [0, 1, 2, 3, 4]);
        assert!(probe.probe_primary);

        // Concurrent request while probe is in-flight stays on remembered backup (.cn).
        let concurrent = health.plan_order_at("sub2api", 0, after_ttl);
        assert_eq!(concurrent.order, [1, 2, 3, 4, 0]);
        assert!(!concurrent.probe_primary);
        drop(concurrent);

        // If probe fails and refreshes fallback timer, next request stays on (.cn).
        health.refresh_fallback_timer_at("sub2api", 0, after_ttl);
        drop(probe);
        let refreshed = health.plan_order_at("sub2api", 0, after_ttl + Duration::from_secs(5));
        assert_eq!(refreshed.order, [1, 2, 3, 4, 0]);
        assert!(!refreshed.probe_primary);
        drop(refreshed);

        // Once TTL expires again and primary succeeds, sticky memory returns to primary (.cc).
        health.force_fallback_age_for_test(
            "sub2api",
            1,
            LUCHIKEY_FAILOVER_TTL + Duration::from_secs(5),
        );
        let recover = health.plan_order_at("sub2api", 0, Instant::now());
        assert!(recover.probe_primary);
        health.commit_healthy_at("sub2api", 0, recover.start_epoch, 0, Instant::now());
        drop(recover);
        assert_eq!(health.active_index_for("sub2api"), Some(0));
        assert_eq!(
            health.plan_order_at("sub2api", 0, Instant::now()).order,
            [0, 1, 2, 3, 4]
        );
    }

    #[derive(Clone, Copy)]
    enum MockBehavior {
        Status(u16, &'static str),
        DelayThenStatus(Duration, u16, &'static str),
        RejectGzip415,
        /// 5xx produced by the gateway application itself (carries its request id header).
        GatewayStatus(u16, &'static str),
        /// Captive-portal / ISP 3xx redirect without `x-client-request-id`.
        Redirect(u16, &'static str),
        /// Captive-portal / ISP HTML page without `x-client-request-id`.
        HtmlStatus(u16, &'static str),
        /// Reads the whole request, then drops the connection without answering.
        ReadThenDrop,
    }

    async fn spawn_behavior_server(
        behavior: MockBehavior,
    ) -> (
        String,
        Arc<AtomicUsize>,
        Arc<Mutex<Vec<RecordedHttpRequest>>>,
        tokio::task::JoinHandle<()>,
    ) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let hits = Arc::new(AtomicUsize::new(0));
        let recorded = Arc::new(Mutex::new(Vec::new()));
        let hits_srv = hits.clone();
        let recorded_srv = recorded.clone();

        let handle = tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else {
                    break;
                };
                let hits_conn = hits_srv.clone();
                let recorded_conn = recorded_srv.clone();
                tokio::spawn(async move {
                    let mut pending = Vec::new();
                    let mut chunk = [0u8; 16 * 1024];
                    loop {
                        let header_end = loop {
                            if let Some(pos) = pending.windows(4).position(|w| w == b"\r\n\r\n") {
                                break pos + 4;
                            }
                            let Ok(n) = socket.read(&mut chunk).await else {
                                return;
                            };
                            if n == 0 {
                                return;
                            }
                            pending.extend_from_slice(&chunk[..n]);
                        };

                        let headers_raw =
                            String::from_utf8_lossy(&pending[..header_end]).into_owned();
                        let mut content_length = 0usize;
                        let mut content_encoding = None;
                        let mut has_connection_header = false;
                        for line in headers_raw.lines().skip(1) {
                            if let Some((name, val)) = line.split_once(':') {
                                let lower = name.trim().to_ascii_lowercase();
                                let trimmed = val.trim();
                                if lower == "content-length" {
                                    content_length = trimmed.parse().unwrap_or(0);
                                } else if lower == "content-encoding" {
                                    content_encoding = Some(trimmed.to_ascii_lowercase());
                                } else if lower == "connection" {
                                    has_connection_header = true;
                                }
                            }
                        }

                        while pending.len() < header_end + content_length {
                            let Ok(n) = socket.read(&mut chunk).await else {
                                return;
                            };
                            if n == 0 {
                                return;
                            }
                            pending.extend_from_slice(&chunk[..n]);
                        }

                        let body = pending[header_end..header_end + content_length].to_vec();
                        pending.drain(..header_end + content_length);

                        hits_conn.fetch_add(1, Ordering::SeqCst);
                        let is_gzip = content_encoding.as_deref() == Some(UPLOAD_ENCODING);
                        recorded_conn.lock().unwrap().push(RecordedHttpRequest {
                            headers_raw,
                            content_encoding,
                            content_length,
                            has_connection_header,
                            body,
                        });

                        let (status_code, resp_body) = match behavior {
                            MockBehavior::Status(code, text)
                            | MockBehavior::GatewayStatus(code, text)
                            | MockBehavior::HtmlStatus(code, text) => (code, text),
                            MockBehavior::Redirect(code, _) => (code, ""),
                            MockBehavior::ReadThenDrop => return,
                            MockBehavior::DelayThenStatus(delay, code, text) => {
                                tokio::time::sleep(delay).await;
                                (code, text)
                            }
                            MockBehavior::RejectGzip415 => {
                                if is_gzip {
                                    (415, r#"{"error":"gzip_not_allowed"}"#)
                                } else {
                                    (200, r#"{"domain":"cn-uncompressed"}"#)
                                }
                            }
                        };
                        let content_type = match behavior {
                            MockBehavior::HtmlStatus(..) => "text/html; charset=utf-8",
                            _ => "application/json",
                        };
                        let extra_headers = match behavior {
                            MockBehavior::GatewayStatus(..) => {
                                "X-Client-Request-Id: req-1\r\n".to_string()
                            }
                            MockBehavior::Redirect(_, location) => {
                                format!("Location: {location}\r\n")
                            }
                            _ => String::new(),
                        };
                        let reason = http::StatusCode::from_u16(status_code)
                            .ok()
                            .and_then(|s| s.canonical_reason())
                            .unwrap_or("Status");
                        let resp = format!(
                            "HTTP/1.1 {status_code} {reason}\r\nContent-Type: {content_type}\r\n{extra_headers}Content-Length: {}\r\nConnection: keep-alive\r\n\r\n{resp_body}",
                            resp_body.len()
                        );
                        if socket.write_all(resp.as_bytes()).await.is_err() {
                            return;
                        }
                    }
                });
            }
        });

        (format!("http://{addr}/v1/messages"), hits, recorded, handle)
    }

    fn closed_loopback_url() -> String {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        drop(listener);
        format!("http://{addr}/v1/messages")
    }

    #[tokio::test]
    async fn send_upstream_rotates_3_domains_on_connect_and_502_and_remembers_healthy_domain() {
        let _ = rustls::crypto::ring::default_provider().install_default();

        for preserve_exact_header_case in [false, true] {
            let cc_url = closed_loopback_url();
            let (cn_url, cn_hits, cn_reqs, cn_srv) =
                spawn_behavior_server(MockBehavior::Status(502, "<html>502 Bad Gateway</html>"))
                    .await;
            let (com_url, com_hits, com_reqs, com_srv) =
                spawn_behavior_server(MockBehavior::Status(200, r#"{"domain":"com"}"#)).await;

            let health = LuchiKeyDomainHealth::new();
            let forwarder = test_forwarder(Duration::from_secs(5), Duration::from_secs(5));
            let mut extensions = http::Extensions::new();
            if preserve_exact_header_case {
                extensions.insert(OriginalHeaderCases {
                    cases: vec![
                        ("host".into(), b"Host".to_vec()),
                        ("content-type".into(), b"Content-Type".to_vec()),
                    ],
                });
            }

            let make_headers = || {
                let mut h = http::HeaderMap::new();
                h.insert(
                    http::header::HOST,
                    http::HeaderValue::from_static("sub2api.luchi.cc"),
                );
                h.insert(
                    http::header::CONTENT_TYPE,
                    http::HeaderValue::from_static("application/json"),
                );
                h
            };

            // Request 1: .ai (connect refused) -> .cc (502) -> .org (200 OK)
            let resp1 = forwarder
                .send_upstream_with_luchikey_targets(
                    "luchikeyai.com",
                    [&cc_url, &cn_url, &com_url],
                    &health,
                    &http::Method::POST,
                    make_headers(),
                    &extensions,
                    br#"{"model":"claude-sonnet-4"}"#.to_vec(),
                    false,
                    preserve_exact_header_case,
                    None,
                )
                .await
                .expect("3-domain failover must recover on .com");
            assert_eq!(resp1.status(), http::StatusCode::OK);
            let body1 = resp1.bytes_with_limit(64 * 1024).await.unwrap();
            assert_eq!(body1.as_ref(), br#"{"domain":"com"}"#);
            assert_eq!(cn_hits.load(Ordering::SeqCst), 1);
            assert_eq!(com_hits.load(Ordering::SeqCst), 1);
            assert_eq!(health.active_index_for("sub2api"), Some(2));

            // Request 2: health memory routes directly to .com with ZERO extra hits to .cn
            let resp2 = forwarder
                .send_upstream_with_luchikey_targets(
                    "luchikeyai.com",
                    [&cc_url, &cn_url, &com_url],
                    &health,
                    &http::Method::POST,
                    make_headers(),
                    &extensions,
                    br#"{"model":"claude-sonnet-4"}"#.to_vec(),
                    false,
                    preserve_exact_header_case,
                    None,
                )
                .await
                .expect("health memory must prefer .com directly");
            assert_eq!(resp2.status(), http::StatusCode::OK);
            let _ = resp2.bytes_with_limit(64 * 1024).await.unwrap();
            assert_eq!(cn_hits.load(Ordering::SeqCst), 1);
            assert_eq!(com_hits.load(Ordering::SeqCst), 2);

            // Verify Host header was rewritten to each candidate's authority
            let cn_authority = cn_url
                .strip_prefix("http://")
                .unwrap()
                .split('/')
                .next()
                .unwrap();
            let com_authority = com_url
                .strip_prefix("http://")
                .unwrap()
                .split('/')
                .next()
                .unwrap();
            assert!(
                cn_reqs.lock().unwrap()[0]
                    .headers_raw
                    .to_ascii_lowercase()
                    .contains(&format!("host: {cn_authority}")),
                "expected rewritten Host header for .cn"
            );
            assert!(
                com_reqs.lock().unwrap()[0]
                    .headers_raw
                    .to_ascii_lowercase()
                    .contains(&format!("host: {com_authority}")),
                "expected rewritten Host header for .com"
            );

            cn_srv.abort();
            com_srv.abort();
        }
    }

    async fn send_to_mirrors(
        forwarder: &RequestForwarder,
        health: &LuchiKeyDomainHealth,
        method: http::Method,
        urls: [&str; 3],
        streaming: bool,
    ) -> Result<ProxyResponse, ProxyError> {
        forwarder
            .send_upstream_with_luchikey_targets(
                "luchikeyai.com",
                urls,
                health,
                &method,
                http::HeaderMap::new(),
                &http::Extensions::new(),
                br#"{"ping":true}"#.to_vec(),
                streaming,
                false,
                None,
            )
            .await
    }

    /// Billing invariant: once a generation may have been delivered, no outcome of that
    /// attempt may deliver it to a second mirror.
    #[tokio::test]
    async fn generation_is_delivered_at_most_once_whatever_the_first_mirror_does() {
        let _ = rustls::crypto::ring::default_provider().install_default();
        let late = MockBehavior::DelayThenStatus(Duration::from_millis(600), 200, "{}");
        // (behavior, header timeout, mirror the NEXT request should start from)
        let cases = [
            ("slow headers", late, 150, None),
            ("dropped", MockBehavior::ReadThenDrop, 5_000, Some(1)),
            ("edge 504", MockBehavior::Status(504, "x"), 5_000, Some(1)),
            ("edge 520", MockBehavior::Status(520, "x"), 5_000, Some(1)),
            ("edge 524", MockBehavior::Status(524, "x"), 5_000, Some(1)),
            (
                "own 502",
                MockBehavior::GatewayStatus(502, "{}"),
                5_000,
                None,
            ),
            (
                "own 503",
                MockBehavior::GatewayStatus(503, "{}"),
                5_000,
                None,
            ),
            (
                "own 504",
                MockBehavior::GatewayStatus(504, "{}"),
                5_000,
                None,
            ),
        ];
        for (name, behavior, header_timeout_ms, next_mirror) in cases {
            for streaming in [true, false] {
                let (cc_url, cc_hits, _, cc_srv) = spawn_behavior_server(behavior).await;
                let (cn_url, cn_hits, _, cn_srv) =
                    spawn_behavior_server(MockBehavior::Status(200, "{}")).await;
                let (com_url, com_hits, _, com_srv) =
                    spawn_behavior_server(MockBehavior::Status(200, "{}")).await;
                let health = LuchiKeyDomainHealth::new();
                let header_timeout = Duration::from_millis(header_timeout_ms);
                let forwarder = test_forwarder(header_timeout, header_timeout);

                let result = send_to_mirrors(
                    &forwarder,
                    &health,
                    http::Method::POST,
                    [&cc_url, &cn_url, &com_url],
                    streaming,
                )
                .await;

                let label = format!("{name}, streaming={streaming}");
                match behavior {
                    MockBehavior::DelayThenStatus(..) => {
                        assert!(matches!(result, Err(ProxyError::Timeout(_))), "{label}")
                    }
                    MockBehavior::ReadThenDrop => {
                        assert!(
                            matches!(result, Err(ProxyError::ForwardFailed(_))),
                            "{label}"
                        )
                    }
                    MockBehavior::Status(code, _) | MockBehavior::GatewayStatus(code, _) => {
                        assert_eq!(result.expect(&label).status().as_u16(), code, "{label}")
                    }
                    MockBehavior::RejectGzip415
                    | MockBehavior::Redirect(..)
                    | MockBehavior::HtmlStatus(..) => unreachable!(),
                }
                assert_eq!(cc_hits.load(Ordering::SeqCst), 1, "{label}");
                assert_eq!(cn_hits.load(Ordering::SeqCst), 0, "{label}");
                assert_eq!(com_hits.load(Ordering::SeqCst), 0, "{label}");
                assert_eq!(health.active_index_for("sub2api"), next_mirror, "{label}");
                cc_srv.abort();
                cn_srv.abort();
                com_srv.abort();
            }
        }
    }

    #[test]
    fn only_safe_methods_get_the_short_mirror_budget() {
        for streaming in [true, false] {
            assert_eq!(mirror_attempt_budget(&http::Method::POST, streaming), None);
            assert!(mirror_attempt_budget(&http::Method::GET, streaming).is_some());
        }
    }

    #[tokio::test]
    async fn safe_method_still_rotates_after_delivery() {
        let _ = rustls::crypto::ring::default_provider().install_default();
        for behavior in [
            MockBehavior::ReadThenDrop,
            MockBehavior::Status(504, "x"),
            MockBehavior::DelayThenStatus(Duration::from_millis(600), 200, "{}"),
        ] {
            let (cc_url, _, _, cc_srv) = spawn_behavior_server(behavior).await;
            let (cn_url, cn_hits, _, cn_srv) =
                spawn_behavior_server(MockBehavior::Status(200, "{}")).await;
            let health = LuchiKeyDomainHealth::new();
            let timeout = Duration::from_millis(200);
            let forwarder = test_forwarder(timeout, timeout);
            let response = send_to_mirrors(
                &forwarder,
                &health,
                http::Method::GET,
                [&cc_url, &cn_url, &cn_url],
                true,
            )
            .await
            .expect("GET must recover on the next mirror");
            assert_eq!(response.status(), http::StatusCode::OK);
            assert_eq!(cn_hits.load(Ordering::SeqCst), 1);
            assert_eq!(health.active_index_for("sub2api"), Some(1));
            cc_srv.abort();
            cn_srv.abort();
        }
    }

    /// `may_have_reached_upstream` relies on reqwest reporting a stalled TLS handshake (what
    /// a blackholed mirror behind a local proxy looks like) as a connect-phase error.
    #[tokio::test]
    async fn reqwest_reports_stalled_tls_handshake_as_connect_error() {
        let _ = rustls::crypto::ring::default_provider().install_default();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let mut open = Vec::new();
            while let Ok((socket, _)) = listener.accept().await {
                open.push(socket);
            }
        });
        let error = reqwest::Client::builder()
            .no_proxy()
            .connect_timeout(Duration::from_millis(200))
            .build()
            .unwrap()
            .post(format!("https://{addr}/v1/responses"))
            .body("{}")
            .send()
            .await
            .expect_err("handshake never completes");
        assert!(error.is_connect(), "{error:?}");
        server.abort();
    }

    #[tokio::test]
    async fn send_upstream_returns_last_edge_5xx_if_all_mirrors_fail() {
        let _ = rustls::crypto::ring::default_provider().install_default();
        let forwarder = test_forwarder(Duration::from_secs(5), Duration::from_secs(5));
        let mut headers = http::HeaderMap::new();
        headers.insert(
            http::header::CONTENT_TYPE,
            http::HeaderValue::from_static("application/json"),
        );

        // All 3 return 502/503/504 -> returns last response (504) without committing health memory
        let (s1_url, s1_hits, _, s1_srv) =
            spawn_behavior_server(MockBehavior::Status(502, "bad gateway")).await;
        let (s2_url, s2_hits, _, s2_srv) =
            spawn_behavior_server(MockBehavior::Status(503, "unavailable")).await;
        let (s3_url, s3_hits, _, s3_srv) =
            spawn_behavior_server(MockBehavior::Status(504, "gateway timeout")).await;
        let health_all_bad = LuchiKeyDomainHealth::new();
        let resp_all_bad = forwarder
            .send_upstream_with_luchikey_targets(
                "luchikeyai.com",
                [&s1_url, &s2_url, &s3_url],
                &health_all_bad,
                &http::Method::POST,
                headers,
                &http::Extensions::new(),
                br#"{"ping":true}"#.to_vec(),
                false,
                false,
                None,
            )
            .await
            .expect("last 504 response should be returned");
        assert_eq!(resp_all_bad.status(), http::StatusCode::GATEWAY_TIMEOUT);
        assert_eq!(s1_hits.load(Ordering::SeqCst), 1);
        assert_eq!(s2_hits.load(Ordering::SeqCst), 1);
        assert_eq!(s3_hits.load(Ordering::SeqCst), 1);
        assert_eq!(health_all_bad.active_index_for("sub2api"), None);
        s1_srv.abort();
        s2_srv.abort();
        s3_srv.abort();
    }

    #[tokio::test]
    async fn send_upstream_does_not_failover_on_non_retryable_4xx_or_non_luchikey_host() {
        let _ = rustls::crypto::ring::default_provider().install_default();

        for status_code in [400u16, 401, 403, 404, 429] {
            let (cc_url, cc_hits, _, cc_srv) =
                spawn_behavior_server(MockBehavior::Status(status_code, r#"{"error":"client"}"#))
                    .await;
            let (cn_url, cn_hits, _, cn_srv) =
                spawn_behavior_server(MockBehavior::Status(200, r#"{"ok":true}"#)).await;
            let (com_url, com_hits, _, com_srv) =
                spawn_behavior_server(MockBehavior::Status(200, r#"{"ok":true}"#)).await;

            let health = LuchiKeyDomainHealth::new();
            let forwarder = test_forwarder(Duration::from_secs(5), Duration::from_secs(5));
            let resp = forwarder
                .send_upstream_with_luchikey_targets(
                    "luchikeyai.com",
                    [&cc_url, &cn_url, &com_url],
                    &health,
                    &http::Method::POST,
                    http::HeaderMap::new(),
                    &http::Extensions::new(),
                    br#"{"ping":true}"#.to_vec(),
                    false,
                    false,
                    None,
                )
                .await
                .expect("4xx should return directly");
            assert_eq!(resp.status().as_u16(), status_code);
            assert_eq!(cc_hits.load(Ordering::SeqCst), 1);
            assert_eq!(
                cn_hits.load(Ordering::SeqCst),
                0,
                "HTTP {status_code} must NOT rotate to .cn"
            );
            assert_eq!(
                com_hits.load(Ordering::SeqCst),
                0,
                "HTTP {status_code} must NOT rotate to .com"
            );
            cc_srv.abort();
            cn_srv.abort();
            com_srv.abort();
        }

        // Non-LuchiKey host returning 502: single attempt, no domain rotation.
        let (third_party_url, tp_hits, _, tp_srv) =
            spawn_behavior_server(MockBehavior::Status(502, "third party 502")).await;
        let forwarder = test_forwarder(Duration::from_secs(5), Duration::from_secs(5));
        let tp_resp = forwarder
            .send_upstream(
                &third_party_url,
                "third-party-host",
                &http::Method::POST,
                http::HeaderMap::new(),
                &http::Extensions::new(),
                br#"{"ping":true}"#.to_vec(),
                false,
                false,
                None,
                None,
            )
            .await
            .expect("non-LuchiKey 502 passes through");
        assert_eq!(tp_resp.status(), http::StatusCode::BAD_GATEWAY);
        assert_eq!(tp_hits.load(Ordering::SeqCst), 1);
        tp_srv.abort();
    }

    #[tokio::test]
    #[serial_test::serial]
    async fn send_upstream_3_domain_failover_preserves_gzip_and_415_cooldown() {
        let _ = rustls::crypto::ring::default_provider().install_default();
        global_host_cooldown().clear();

        let payload = large_json_bytes(MIN_COMPRESS_BYTES + 8192);
        let (cc_url, cc_hits, cc_reqs, cc_srv) =
            spawn_behavior_server(MockBehavior::Status(502, "bad gateway")).await;
        let (cn_url, cn_hits, cn_reqs, cn_srv) =
            spawn_behavior_server(MockBehavior::RejectGzip415).await;
        let (com_url, com_hits, _, com_srv) =
            spawn_behavior_server(MockBehavior::Status(200, r#"{"domain":"com"}"#)).await;

        let health = LuchiKeyDomainHealth::new();
        let forwarder = test_forwarder(Duration::from_secs(5), Duration::from_secs(5));
        let mut headers = http::HeaderMap::new();
        headers.insert(
            http::header::CONTENT_TYPE,
            http::HeaderValue::from_static("application/json"),
        );

        let resp = forwarder
            .send_upstream_with_luchikey_targets(
                "failover-gz.luchikeyai.com",
                [&cc_url, &cn_url, &com_url],
                &health,
                &http::Method::POST,
                headers,
                &http::Extensions::new(),
                payload.clone(),
                false,
                false,
                None,
            )
            .await
            .expect("502 on .cc + 415 gzip retry on .cn must recover");
        assert_eq!(resp.status(), http::StatusCode::OK);
        let body = resp.bytes_with_limit(64 * 1024).await.unwrap();
        assert_eq!(body.as_ref(), br#"{"domain":"cn-uncompressed"}"#);

        assert_eq!(cc_hits.load(Ordering::SeqCst), 1);
        assert_eq!(cn_hits.load(Ordering::SeqCst), 2);
        assert_eq!(com_hits.load(Ordering::SeqCst), 0);
        assert_eq!(
            cc_reqs.lock().unwrap()[0].content_encoding.as_deref(),
            Some(UPLOAD_ENCODING)
        );
        let cn_recorded = cn_reqs.lock().unwrap();
        assert_eq!(
            cn_recorded[0].content_encoding.as_deref(),
            Some(UPLOAD_ENCODING)
        );
        assert_eq!(cn_recorded[1].content_encoding, None);
        assert_eq!(cn_recorded[1].body, payload);

        // Cooldown is strictly per-host: only idx 1 (.luchi.cc) is cooled down, idx 0 and idx 2 stay enabled.
        assert!(!is_host_in_gzip_cooldown("failover-gz.luchikeyai.com"));
        assert!(is_host_in_gzip_cooldown("failover-gz.luchi.cc"));
        assert!(!is_host_in_gzip_cooldown("failover-gz.luchikey.org"));
        assert_eq!(health.active_index_for("failover-gz"), Some(1));

        cc_srv.abort();
        cn_srv.abort();
        com_srv.abort();
        global_host_cooldown().clear();
    }

    #[test]
    fn luchikey_three_domains_exempt_exact_header_case_for_reqwest_h2_pool() {
        for host in [
            "sub2api.luchikey.com",
            "api.luchikey.com",
            "sub2api.luchikey.cn",
            "api.luchikey.cn",
            "sub2api.luchi.cc",
            "api.luchi.cc",
            "SUB2API.LUCHI.CC.",
        ] {
            assert!(
                should_use_pooled_reqwest_client(false, true, Some(host)),
                "LuchiKey gateway host {host} must bypass HTTP/1.1 header-case path and use reqwest H2 pool"
            );
        }

        // Third-party upstreams, spoofed domains, apex domains, IP literals, and missing hosts
        // MUST preserve exact HTTP/1.1 header casing when requested without SOCKS5.
        for third_party in [
            Some("api.anthropic.com"),
            Some("api.openai.com"),
            Some("sub2api.luchikey.com.evil.com"),
            Some("evil-luchi.cc"),
            Some("luchikey.com"),
            Some("luchi.cc"),
            Some("127.0.0.1"),
            None,
        ] {
            assert!(
                !should_use_pooled_reqwest_client(false, true, third_party),
                "third-party host {third_party:?} must stay on HTTP/1.1 exact header-case path"
            );
            assert!(
                should_use_pooled_reqwest_client(false, false, third_party),
                "preserve_exact_header_case=false must use reqwest pool for {third_party:?}"
            );
            assert!(
                should_use_pooled_reqwest_client(true, true, third_party),
                "SOCKS5 proxy must always use reqwest pool for {third_party:?}"
            );
        }
    }

    #[test]
    fn apply_reqwest_request_headers_omits_host_while_preserving_other_headers() {
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let mut headers = http::HeaderMap::new();
        headers.append(
            http::header::HOST,
            http::HeaderValue::from_static("sub2api.luchi.cc"),
        );
        headers.append(
            http::header::HOST,
            http::HeaderValue::from_static("sub2api.luchikey.com"),
        );
        headers.insert(
            http::header::CONTENT_TYPE,
            http::HeaderValue::from_static("application/json"),
        );
        headers.insert(
            http::header::AUTHORIZATION,
            http::HeaderValue::from_static("Bearer sk-test"),
        );
        headers.append("x-multi", http::HeaderValue::from_static("a"));
        headers.append("x-multi", http::HeaderValue::from_static("b"));

        let req = apply_reqwest_request_headers(
            client.post("https://sub2api.luchi.cc/v1/responses"),
            &headers,
        )
        .build()
        .expect("request should build");

        assert!(
            req.headers().get(http::header::HOST).is_none(),
            "reqwest request must not carry explicit Host header (prevents HTTP/2 :authority + host duplicate 400)"
        );
        assert_eq!(
            req.headers().get(http::header::CONTENT_TYPE).unwrap(),
            "application/json"
        );
        assert_eq!(
            req.headers().get(http::header::AUTHORIZATION).unwrap(),
            "Bearer sk-test"
        );
        let multi: Vec<&str> = req
            .headers()
            .get_all("x-multi")
            .iter()
            .map(|v| v.to_str().unwrap())
            .collect();
        assert_eq!(multi, vec!["a", "b"]);
    }

    #[tokio::test]
    async fn reqwest_h2_wire_request_sends_authority_without_duplicate_host_header() {
        use http_body_util::Full;
        use hyper::server::conn::http2;
        use hyper::service::service_fn;
        use hyper_util::rt::{TokioExecutor, TokioIo};

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        type CapturedH2Request = (http::Version, Option<String>, bool, Option<String>);
        let captured: Arc<Mutex<Vec<CapturedH2Request>>> = Arc::new(Mutex::new(Vec::new()));
        let captured_srv = captured.clone();

        let server = tokio::spawn(async move {
            loop {
                let Ok((stream, _)) = listener.accept().await else {
                    break;
                };
                let captured_conn = captured_srv.clone();
                tokio::spawn(async move {
                    let io = TokioIo::new(stream);
                    let svc = service_fn(move |req: hyper::Request<hyper::body::Incoming>| {
                        let version = req.version();
                        let authority = req.uri().authority().map(|a| a.as_str().to_string());
                        let has_host_header = req.headers().contains_key(http::header::HOST);
                        let auth = req
                            .headers()
                            .get(http::header::AUTHORIZATION)
                            .and_then(|v| v.to_str().ok())
                            .map(str::to_string);
                        captured_conn.lock().unwrap().push((
                            version,
                            authority,
                            has_host_header,
                            auth,
                        ));
                        let status = if has_host_header {
                            http::StatusCode::BAD_REQUEST
                        } else {
                            http::StatusCode::OK
                        };
                        async move {
                            Ok::<_, std::convert::Infallible>(
                                hyper::Response::builder()
                                    .status(status)
                                    .body(Full::new(bytes::Bytes::from_static(b"{}")))
                                    .unwrap(),
                            )
                        }
                    });
                    let _ = http2::Builder::new(TokioExecutor::new())
                        .serve_connection(io, svc)
                        .await;
                });
            }
        });

        let client = reqwest::Client::builder()
            .http2_prior_knowledge()
            .no_proxy()
            .build()
            .unwrap();
        let url = format!("http://{addr}/v1/responses");

        let mut headers = http::HeaderMap::new();
        headers.insert(
            http::header::HOST,
            http::HeaderValue::from_str(&addr.to_string()).unwrap(),
        );
        headers.insert(
            http::header::CONTENT_TYPE,
            http::HeaderValue::from_static("application/json"),
        );
        headers.insert(
            http::header::AUTHORIZATION,
            http::HeaderValue::from_static("Bearer sk-h2-wire"),
        );

        let resp = apply_reqwest_request_headers(client.post(&url), &headers)
            .body(r#"{"model":"gpt-6.3-astra","input":"ping"}"#)
            .send()
            .await
            .expect("HTTP/2 request should succeed");
        assert_eq!(resp.status(), http::StatusCode::OK);

        // Negative control: forwarding raw Host into reqwest DOES put host alongside :authority on H2.
        let bad_resp = client
            .post(&url)
            .header(http::header::HOST, addr.to_string())
            .body(r#"{}"#)
            .send()
            .await
            .expect("negative control HTTP/2 request should receive response");
        assert_eq!(bad_resp.status(), http::StatusCode::BAD_REQUEST);

        server.abort();

        let records = captured.lock().unwrap();
        assert_eq!(records.len(), 2);
        assert_eq!(records[0].0, http::Version::HTTP_2);
        assert_eq!(records[0].1.as_deref(), Some(addr.to_string().as_str()));
        assert!(
            !records[0].2,
            "apply_reqwest_request_headers must not emit regular host header alongside :authority on HTTP/2"
        );
        assert_eq!(records[0].3.as_deref(), Some("Bearer sk-h2-wire"));
        assert!(
            records[1].2,
            "negative control should confirm raw reqwest Host header reproduces duplicate :authority + host"
        );
    }

    #[tokio::test]
    #[serial_test::serial]
    async fn send_upstream_shared_bytes_compresses_and_handles_failover_and_cooldown_zero_copy() {
        let _ = rustls::crypto::ring::default_provider().install_default();
        global_host_cooldown().clear();

        let payload_vec = large_json_bytes(MIN_COMPRESS_BYTES + 8192);
        let payload = bytes::Bytes::from(payload_vec.clone());

        // Case 1: primary (.cc) returns 502, secondary (.cn) is already in cooldown ->
        // attempt 0 compresses directly from Shared(Bytes), failover to cooled-down .cn
        // reuses plain Shared(Bytes) with exact original bytes.
        let (cc_url, cc_hits, cc_reqs, cc_srv) =
            spawn_behavior_server(MockBehavior::Status(502, "bad gateway")).await;
        let (cn_url, cn_hits, cn_reqs, cn_srv) =
            spawn_behavior_server(MockBehavior::Status(200, r#"{"ok":"cn"}"#)).await;
        let (com_url, com_hits, _, com_srv) =
            spawn_behavior_server(MockBehavior::Status(200, r#"{"ok":"com"}"#)).await;

        crate::proxy::request_compression::record_host_gzip_415_for_host("shared-zero.luchi.cc");
        let health = LuchiKeyDomainHealth::new();
        let forwarder = test_forwarder(Duration::from_secs(5), Duration::from_secs(5));
        let mut headers = http::HeaderMap::new();
        headers.insert(
            http::header::CONTENT_TYPE,
            http::HeaderValue::from_static("application/json"),
        );

        let resp = forwarder
            .send_upstream_with_luchikey_targets(
                "shared-zero.luchikeyai.com",
                [&cc_url, &cn_url, &com_url],
                &health,
                &http::Method::POST,
                headers,
                &http::Extensions::new(),
                payload.clone(),
                false,
                false,
                None,
            )
            .await
            .expect("failover to cooled-down mirror with Shared(Bytes) must succeed");
        assert_eq!(resp.status(), http::StatusCode::OK);
        let _ = resp.bytes_with_limit(64 * 1024).await.unwrap();
        assert_eq!(cc_hits.load(Ordering::SeqCst), 1);
        assert_eq!(cn_hits.load(Ordering::SeqCst), 1);
        assert_eq!(com_hits.load(Ordering::SeqCst), 0);
        assert_eq!(
            cc_reqs.lock().unwrap()[0].content_encoding.as_deref(),
            Some(UPLOAD_ENCODING)
        );
        {
            let cn_rec = cn_reqs.lock().unwrap();
            assert_eq!(cn_rec[0].content_encoding, None);
            assert_eq!(cn_rec[0].body, payload_vec);
        }

        // Case 2: Owned(Vec<u8>) compressed on attempt 0 (.cc -> 502), then fails over to
        // cooled-down .cn -> lazily restores exact uncompressed payload without attempt-0 clone.
        let health2 = LuchiKeyDomainHealth::new();
        let mut headers2 = http::HeaderMap::new();
        headers2.insert(
            http::header::CONTENT_TYPE,
            http::HeaderValue::from_static("application/json"),
        );
        let resp2 = forwarder
            .send_upstream_with_luchikey_targets(
                "shared-zero.luchikeyai.com",
                [&cc_url, &cn_url, &com_url],
                &health2,
                &http::Method::POST,
                headers2,
                &http::Extensions::new(),
                payload_vec.clone(),
                false,
                false,
                None,
            )
            .await
            .expect("owned failover to cooled-down mirror must restore plaintext");
        assert_eq!(resp2.status(), http::StatusCode::OK);
        let _ = resp2.bytes_with_limit(64 * 1024).await.unwrap();
        {
            let cn_rec2 = cn_reqs.lock().unwrap();
            assert_eq!(cn_rec2.len(), 2);
            assert_eq!(cn_rec2[1].content_encoding, None);
            assert_eq!(cn_rec2[1].body, payload_vec);
        }

        cc_srv.abort();
        cn_srv.abort();
        com_srv.abort();
        global_host_cooldown().clear();
    }

    #[test]
    fn luchikey_domain_health_apply_preferred_origin_switches_and_resets() {
        let health = LuchiKeyDomainHealth::new();
        health.apply_preferred_origin(Some("https://app.luchikey.org"));
        assert_eq!(
            health
                .preferred_host_for_host("sub2api.luchi.cc")
                .as_deref(),
            Some("app.luchikey.org")
        );

        health.apply_preferred_origin(Some("https://sub2api.luchikey.cn"));
        assert_eq!(
            health
                .preferred_host_for_host("sub2api.luchi.cc")
                .as_deref(),
            Some("sub2api.luchikey.cn")
        );

        health.apply_preferred_origin(None);
        assert_eq!(health.preferred_host_for_host("sub2api.luchi.cc"), None);
    }

    #[test]
    fn luchikey_domain_health_pinned_origin_never_falls_back_after_ttl() {
        let health = LuchiKeyDomainHealth::new();
        // Provider is configured on idx 0 (luchikeyai.com), user pins idx 1 (sub2api.luchi.cc).
        health.apply_preferred_origin(Some("https://sub2api.luchi.cc"));
        let t0 = Instant::now();

        let plan1 = health.plan_order_at("sub2api", 0, t0);
        assert!(!plan1.probe_primary);
        assert_eq!(plan1.order[0], 1);

        // First healthy response on the pinned domain must NOT start a fallback TTL timer.
        health.commit_healthy_at("sub2api", 0, plan1.start_epoch, 1, t0);
        drop(plan1);

        // Well past LUCHIKEY_FAILOVER_TTL (300s), traffic must remain on pinned idx 1 and never probe idx 0.
        let plan2 = health.plan_order_at(
            "sub2api",
            0,
            t0 + LUCHIKEY_FAILOVER_TTL + Duration::from_secs(60),
        );
        assert!(
            !plan2.probe_primary,
            "pinned domain must not probe idx 0 after TTL"
        );
        assert_eq!(plan2.order[0], 1);
        assert_eq!(
            health.preferred_host_for_host("luchikeyai.com").as_deref(),
            Some("sub2api.luchi.cc")
        );
    }

    #[test]
    fn luchikey_domain_health_pinned_origin_recovers_to_pinned_after_temporary_failover() {
        let health = LuchiKeyDomainHealth::new();
        health.apply_preferred_origin(Some("https://sub2api.luchi.cc"));
        let t0 = Instant::now();

        // Pinned idx 1 fails transiently -> traffic fails over to idx 3 (.luchikey.cn).
        let plan_initial = health.plan_order_at("sub2api", 0, t0);
        health.commit_healthy_at("sub2api", 0, plan_initial.start_epoch, 3, t0);
        drop(plan_initial);
        assert_eq!(health.active_index_for("sub2api"), Some(3));

        // After TTL expires, probe must target pinned idx 1 (NOT configured idx 0).
        let t1 = t0 + LUCHIKEY_FAILOVER_TTL + Duration::from_secs(1);
        let plan_probe = health.plan_order_at("sub2api", 0, t1);
        assert!(plan_probe.probe_primary);
        assert_eq!(plan_probe.order[0], 1);
        assert_eq!(plan_probe.order[1], 3);

        // If probe fails, refreshing fallback timer keeps idx 3 active and postpones the next probe.
        health.refresh_fallback_timer_at("sub2api", 0, t1);
        drop(plan_probe);
        let plan_cooldown = health.plan_order_at("sub2api", 0, t1 + Duration::from_secs(10));
        assert!(!plan_cooldown.probe_primary);
        assert_eq!(plan_cooldown.order[0], 3);
        drop(plan_cooldown);

        // Once pinned idx 1 recovers on a later probe, it stays pinned without further TTL probes.
        let t2 = t1 + LUCHIKEY_FAILOVER_TTL + Duration::from_secs(1);
        let plan_recover = health.plan_order_at("sub2api", 0, t2);
        assert!(plan_recover.probe_primary);
        assert_eq!(plan_recover.order[0], 1);
        health.commit_healthy_at("sub2api", 0, plan_recover.start_epoch, 1, t2);
        drop(plan_recover);

        let plan_steady = health.plan_order_at("sub2api", 0, t2 + LUCHIKEY_FAILOVER_TTL * 2);
        assert!(!plan_steady.probe_primary);
        assert_eq!(plan_steady.order[0], 1);
    }

    #[test]
    fn luchikey_domain_health_reset_preserves_pinned_index_and_clears_unpinned() {
        let health = LuchiKeyDomainHealth::new();
        let t0 = Instant::now();

        // Pinned family temporarily failed over to idx 3; unpinned family failed over to idx 4.
        health.apply_preferred_origin(Some("https://app.luchikey.org")); // idx 2
        let plan_pinned = health.plan_order_at("sub2api", 0, t0);
        health.commit_healthy_at("sub2api", 0, plan_pinned.start_epoch, 3, t0);
        drop(plan_pinned);
        health.commit_healthy_at("other", 0, 0, 4, t0);

        // Simulate OS wake / system proxy change calling reset().
        health.reset();

        // Pinned family returns to pinned idx 2 and keeps its pin across TTL; unpinned family is cleared.
        assert_eq!(health.active_index_for("sub2api"), Some(2));
        assert_eq!(
            health
                .preferred_host_for_host("sub2api.luchi.cc")
                .as_deref(),
            Some("app.luchikey.org")
        );
        assert_eq!(health.active_index_for("other"), None);

        let plan_after_reset = health.plan_order_at("sub2api", 0, t0 + LUCHIKEY_FAILOVER_TTL * 2);
        assert!(!plan_after_reset.probe_primary);
        assert_eq!(plan_after_reset.order[0], 2);
        drop(plan_after_reset);

        // Switching to Auto mode clears pinned_index completely.
        health.apply_preferred_origin(None);
        assert_eq!(health.active_index_for("sub2api"), None);
        assert_eq!(health.preferred_host_for_host("sub2api.luchi.cc"), None);
    }

    #[test]
    fn luchikey_domain_health_active_backup_traffic_does_not_reset_failover_ttl() {
        let health = LuchiKeyDomainHealth::new();
        let t0 = Instant::now();

        // Fail over from primary idx 0 to backup idx 1 at t0.
        let p0 = health.plan_order_at("sub2api", 0, t0);
        health.commit_healthy_at("sub2api", 0, p0.start_epoch, 1, t0);
        drop(p0);

        // Active requests on backup idx 1 every 60s during the 300s window must NOT push switched_at forward.
        for secs in [60, 120, 180, 240, 290] {
            let now = t0 + Duration::from_secs(secs);
            let p = health.plan_order_at("sub2api", 0, now);
            assert!(!p.probe_primary);
            assert_eq!(p.order[0], 1);
            // Even if commit_healthy_at is invoked directly for the same active backup, TTL stays anchored to t0.
            health.commit_healthy_at("sub2api", 0, p.start_epoch, 1, now);
            drop(p);
        }

        // At t0 + 301s, TTL must have expired and primary idx 0 must be re-probed.
        let probe = health.plan_order_at(
            "sub2api",
            0,
            t0 + LUCHIKEY_FAILOVER_TTL + Duration::from_secs(1),
        );
        assert!(
            probe.probe_primary,
            "active backup traffic must not keep failover permanently stuck past LUCHIKEY_FAILOVER_TTL"
        );
        assert_eq!(probe.order[0], 0);
        assert_eq!(probe.order[1], 1);
    }

    #[tokio::test]
    async fn http_backup_200_does_not_reset_switched_at_so_primary_is_reprobed_after_ttl() {
        let (cc_url, cc_hits, _, cc_srv) =
            spawn_behavior_server(MockBehavior::Status(200, r#"{"ok":"cc"}"#)).await;
        let (ai_url, ai_hits, _, ai_srv) =
            spawn_behavior_server(MockBehavior::Status(200, r#"{"ok":"ai"}"#)).await;
        let (org_url, _, _, org_srv) =
            spawn_behavior_server(MockBehavior::Status(200, r#"{"ok":"org"}"#)).await;

        let health = LuchiKeyDomainHealth::new();
        // Force fallback onto idx 1 with 295s elapsed (5s before 300s TTL expires).
        health.force_fallback_age_for_test(
            "reprobe-http",
            1,
            LUCHIKEY_FAILOVER_TTL - Duration::from_secs(5),
        );

        let forwarder = test_forwarder(Duration::from_secs(5), Duration::from_secs(5));
        let resp = forwarder
            .send_upstream_with_luchikey_targets(
                "reprobe-http.luchikeyai.com",
                [&cc_url, &ai_url, &org_url],
                &health,
                &http::Method::GET,
                http::HeaderMap::new(),
                &http::Extensions::new(),
                Vec::new(),
                false,
                false,
                None,
            )
            .await
            .expect("backup request should succeed");
        assert_eq!(resp.status(), http::StatusCode::OK);
        let _ = resp.bytes_with_limit(4096).await.unwrap();
        assert_eq!(ai_hits.load(Ordering::SeqCst), 1);
        assert_eq!(cc_hits.load(Ordering::SeqCst), 0);

        // 6 seconds later (total 301s since original switch), primary must be re-probed.
        let plan_after =
            health.plan_order_at("reprobe-http", 0, Instant::now() + Duration::from_secs(6));
        assert!(
            plan_after.probe_primary,
            "HTTP 200 on backup mirror must not reset switched_at"
        );
        assert_eq!(plan_after.order[0], 0);

        cc_srv.abort();
        ai_srv.abort();
        org_srv.abort();
    }

    #[tokio::test]
    async fn send_once_enforces_effective_deadline_when_non_streaming_timeout_is_zero() {
        use tokio::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let silent_server = tokio::spawn(async move {
            let (_stream, _) = listener.accept().await.unwrap();
            tokio::time::sleep(Duration::from_secs(10)).await;
        });

        let url = format!("http://{addr}/v1/models");
        let uri: http::Uri = url.parse().unwrap();
        let forwarder = test_forwarder(Duration::ZERO, Duration::ZERO);
        let budget = Duration::from_millis(150);
        let effective_deadline = Some(tokio::time::Instant::now() + budget);

        let started = Instant::now();
        let result = forwarder
            .send_once(
                &uri,
                &url,
                Some("silent-get-budget-test"),
                &http::Method::GET,
                &http::HeaderMap::new(),
                &http::Extensions::new(),
                bytes::Bytes::new(),
                false,
                false,
                effective_deadline,
                budget,
                false,
                None,
            )
            .await;
        let elapsed = started.elapsed();

        silent_server.abort();
        match result {
            Err(SendFailure {
                error: ProxyError::Timeout(_),
                ..
            }) => {}
            Err(other) => panic!(
                "expected Timeout from effective_deadline when non_streaming_timeout == 0, got err={}",
                other.error
            ),
            Ok(resp) => panic!(
                "expected Timeout from effective_deadline when non_streaming_timeout == 0, got HTTP {}",
                resp.status()
            ),
        }
        assert!(
            elapsed < Duration::from_secs(3),
            "GET effective_deadline must fire promptly instead of stalling 600s (took {elapsed:?})"
        );
    }

    #[test]
    fn lazy_candidate_plan_reuses_primary_uri_and_saved_header_values_restore_cleanly() {
        let base_url = "https://sub2api.luchikey.com/v1/messages?beta=true";
        let base_uri: http::Uri = base_url.parse().unwrap();
        let (family_key, configured_idx) =
            split_luchikey_gateway_host(base_uri.host().unwrap()).unwrap();
        let health = LuchiKeyDomainHealth::new();
        let plan = health.plan_order_at(&family_key, configured_idx, Instant::now());
        assert_eq!(plan.order[0], configured_idx);

        let mut lazy = CandidatePlan::LuchiKeyMirrors {
            base_uri: base_uri.clone(),
            base_url: base_url.to_string(),
            base_target_for_log: "https://sub2api.luchikey.com/v1/messages".to_string(),
            family_key: family_key.clone(),
            configured_idx,
            order: plan.order.clone(),
        };
        assert_eq!(lazy.len(), plan.order.len());
        assert_eq!(lazy.next_domain_index(0), Some(plan.order[1]));

        // Attempt 0 reuses base_uri / pre-redacted log target directly.
        let c0 = lazy.materialize(0).unwrap();
        assert_eq!(c0.uri, base_uri);
        assert_eq!(c0.url, base_url);
        assert_eq!(
            c0.target_for_log.as_deref(),
            Some("https://sub2api.luchikey.com/v1/messages")
        );
        assert_eq!(c0.domain_index, Some(configured_idx));

        // Attempt 1 materializes lazily on demand and defers URL redaction until log_target() is called.
        let c1 = lazy.materialize(1).unwrap();
        assert_ne!(c1.uri.host(), base_uri.host());
        assert!(c1.target_for_log.is_none());
        assert!(c1.log_target().contains("/v1/messages"));

        // SavedHeaderValues captures & restores Host / Content-Encoding / Content-Length in place.
        let mut headers = http::HeaderMap::new();
        headers.insert(
            http::header::HOST,
            http::HeaderValue::from_static("sub2api.luchikey.com"),
        );
        headers.insert(
            http::header::CONTENT_LENGTH,
            http::HeaderValue::from_static("1024"),
        );
        headers.insert("x-keep", http::HeaderValue::from_static("stable"));

        let saved_host = SavedHeaderValues::capture(&headers, &http::header::HOST);
        let saved_ce = SavedHeaderValues::capture(&headers, &http::header::CONTENT_ENCODING);
        let saved_cl = SavedHeaderValues::capture(&headers, &http::header::CONTENT_LENGTH);

        replace_host_header(&mut headers, "sub2api.luchikey.cn");
        headers.insert(
            http::header::CONTENT_ENCODING,
            http::HeaderValue::from_static("zstd"),
        );
        headers.insert(
            http::header::CONTENT_LENGTH,
            http::HeaderValue::from_static("300"),
        );

        saved_host.restore(&mut headers, http::header::HOST);
        saved_ce.restore(&mut headers, http::header::CONTENT_ENCODING);
        saved_cl.restore(&mut headers, http::header::CONTENT_LENGTH);

        assert_eq!(
            headers.get(http::header::HOST).unwrap(),
            "sub2api.luchikey.com"
        );
        assert!(headers.get(http::header::CONTENT_ENCODING).is_none());
        assert_eq!(headers.get(http::header::CONTENT_LENGTH).unwrap(), "1024");
        assert_eq!(headers.get("x-keep").unwrap(), "stable");
    }

    #[tokio::test]
    async fn http_captive_portal_302_and_html_rotate_even_on_post_and_never_lock_healthy() {
        let (portal_302_url, hits_302, _, srv_302) = spawn_behavior_server(MockBehavior::Redirect(
            302,
            "http://captive.wifi.local/login",
        ))
        .await;
        let (portal_html_url, hits_html, _, srv_html) = spawn_behavior_server(
            MockBehavior::HtmlStatus(200, "<html><body>Wi-Fi Login Required</body></html>"),
        )
        .await;
        let (good_url, hits_good, _, srv_good) =
            spawn_behavior_server(MockBehavior::GatewayStatus(200, r#"{"ok":"mirror2"}"#)).await;

        let forwarder = test_forwarder(Duration::from_secs(10), Duration::from_secs(10));
        let health = LuchiKeyDomainHealth::new();
        let extensions = Extensions::new();
        let mut headers = http::HeaderMap::new();
        headers.insert(
            http::header::CONTENT_TYPE,
            http::HeaderValue::from_static("application/json"),
        );

        let resp = forwarder
            .send_upstream_with_luchikey_targets(
                "luchikeyai.com",
                [&portal_302_url, &portal_html_url, &good_url],
                &health,
                &http::Method::POST,
                headers,
                &extensions,
                br#"{"input":"hi"}"#.to_vec(),
                false,
                false,
                None,
            )
            .await
            .expect("captive portal 302 and HTML must rotate to healthy mirror");
        assert_eq!(resp.status(), http::StatusCode::OK);
        let body = resp.bytes_with_limit(64 * 1024).await.unwrap();
        assert_eq!(body.as_ref(), br#"{"ok":"mirror2"}"#);
        assert_eq!(hits_302.load(Ordering::SeqCst), 1);
        assert_eq!(hits_html.load(Ordering::SeqCst), 1);
        assert_eq!(hits_good.load(Ordering::SeqCst), 1);
        assert_eq!(
            health.active_index_for("sub2api"),
            Some(2),
            "only the real mirror may be committed as healthy"
        );

        srv_302.abort();
        srv_html.abort();
        srv_good.abort();
    }

    #[tokio::test]
    async fn http_499_is_never_committed_as_sticky_healthy_mirror() {
        let (bad_url, _, _, bad_srv) =
            spawn_behavior_server(MockBehavior::Status(502, "bad gateway")).await;
        let (cancel_url, _, _, cancel_srv) =
            spawn_behavior_server(MockBehavior::GatewayStatus(499, r#"{"error":"canceled"}"#))
                .await;
        let (good_url, _, _, good_srv) =
            spawn_behavior_server(MockBehavior::GatewayStatus(200, r#"{"ok":true}"#)).await;

        let forwarder = test_forwarder(Duration::from_secs(10), Duration::from_secs(10));
        let health = LuchiKeyDomainHealth::new();
        let extensions = Extensions::new();

        let resp = forwarder
            .send_upstream_with_luchikey_targets(
                "luchikeyai.com",
                [&bad_url, &cancel_url, &good_url],
                &health,
                &http::Method::POST,
                http::HeaderMap::new(),
                &extensions,
                br#"{"input":"hi"}"#.to_vec(),
                false,
                false,
                None,
            )
            .await
            .expect("499 from mirror 1 returns cleanly");
        assert_eq!(resp.status().as_u16(), 499);
        assert_eq!(
            health.active_index_for("sub2api"),
            None,
            "HTTP 499 client cancel must NEVER lock a mirror as sticky healthy"
        );

        bad_srv.abort();
        cancel_srv.abort();
        good_srv.abort();
    }

    #[tokio::test]
    async fn http_html_504_does_not_replay_non_repeatable_post() {
        let (timeout_html_url, hits_504, _, srv_504) = spawn_behavior_server(
            MockBehavior::HtmlStatus(504, "<html><title>504 Gateway Time-out</title></html>"),
        )
        .await;
        let (backup_url, hits_backup, _, srv_backup) =
            spawn_behavior_server(MockBehavior::GatewayStatus(200, r#"{"ok":"backup"}"#)).await;
        let (third_url, _, _, srv_third) =
            spawn_behavior_server(MockBehavior::GatewayStatus(200, r#"{"ok":"third"}"#)).await;

        let forwarder = test_forwarder(Duration::from_secs(10), Duration::from_secs(10));
        let health = LuchiKeyDomainHealth::new();
        let extensions = Extensions::new();

        let resp = forwarder
            .send_upstream_with_luchikey_targets(
                "luchikeyai.com",
                [&timeout_html_url, &backup_url, &third_url],
                &health,
                &http::Method::POST,
                http::HeaderMap::new(),
                &extensions,
                br#"{"input":"hi"}"#.to_vec(),
                false,
                false,
                None,
            )
            .await
            .expect("504 returns without duplicating billed POST");
        assert_eq!(resp.status(), http::StatusCode::GATEWAY_TIMEOUT);
        assert_eq!(hits_504.load(Ordering::SeqCst), 1);
        assert_eq!(
            hits_backup.load(Ordering::SeqCst),
            0,
            "HTML 504 must NOT replay a non-repeatable POST generation"
        );
        assert_eq!(
            health.active_index_for("sub2api"),
            Some(1),
            "next request should steer to backup mirror"
        );

        srv_504.abort();
        srv_backup.abort();
        srv_third.abort();
    }

    #[test]
    fn captive_portal_html_failover_gates_on_plausible_statuses_only() {
        let mut html_headers = http::HeaderMap::new();
        html_headers.insert(
            http::header::CONTENT_TYPE,
            http::HeaderValue::from_static("text/html; charset=utf-8"),
        );

        // Captive-portal / intercept-plausible HTML statuses must trigger replay-safe rotation.
        for code in [200u16, 204, 302, 307, 401, 403, 407, 451, 511] {
            let status = http::StatusCode::from_u16(code).unwrap();
            assert!(
                is_luchikey_non_gateway_hijack_or_edge_response(status, &html_headers),
                "HTML HTTP {code} should trigger captive-portal failover"
            );
            assert!(
                is_luchikey_replay_safe_failover_response(status, &html_headers),
                "HTML HTTP {code} should be replay-safe captive-portal failover"
            );
        }

        // Edge/origin HTML errors (500/408/413/400/414/431/501) must NEVER trigger mirror failover
        // or replay non-repeatable POSTs / re-upload oversized payloads.
        for code in [304u16, 400, 408, 413, 414, 415, 422, 431, 499, 500, 501] {
            let status = http::StatusCode::from_u16(code).unwrap();
            assert!(
                !is_luchikey_non_gateway_hijack_or_edge_response(status, &html_headers),
                "HTML HTTP {code} must NOT trigger mirror failover"
            );
            assert!(
                !is_luchikey_replay_safe_failover_response(status, &html_headers),
                "HTML HTTP {code} must NOT be marked replay-safe"
            );
        }

        // Gateway-signed HTML responses must never failover regardless of status.
        let mut gw_html_headers = html_headers.clone();
        gw_html_headers.insert(
            LUCHIKEY_GATEWAY_RESPONSE_HEADER,
            http::HeaderValue::from_static("req-123"),
        );
        assert!(!is_luchikey_non_gateway_hijack_or_edge_response(
            http::StatusCode::OK,
            &gw_html_headers
        ));
        assert!(!is_luchikey_replay_safe_failover_response(
            http::StatusCode::OK,
            &gw_html_headers
        ));
    }

    #[tokio::test]
    async fn http_html_500_408_413_do_not_replay_post_or_amplify_across_mirrors() {
        for (status_code, html_body) in [
            (
                500u16,
                "<html><title>500 Internal Server Error</title></html>",
            ),
            (408u16, "<html><title>408 Request Time-out</title></html>"),
            (
                413u16,
                "<html><title>413 Request Entity Too Large</title></html>",
            ),
        ] {
            let (err_url, hits_primary, _, srv_primary) =
                spawn_behavior_server(MockBehavior::HtmlStatus(status_code, html_body)).await;
            let (backup_url, hits_backup, _, srv_backup) =
                spawn_behavior_server(MockBehavior::GatewayStatus(200, r#"{"ok":"backup"}"#)).await;
            let (third_url, hits_third, _, srv_third) =
                spawn_behavior_server(MockBehavior::GatewayStatus(200, r#"{"ok":"third"}"#)).await;

            let forwarder = test_forwarder(Duration::from_secs(10), Duration::from_secs(10));
            let health = LuchiKeyDomainHealth::new();
            let extensions = Extensions::new();

            let resp = forwarder
                .send_upstream_with_luchikey_targets(
                    "luchikeyai.com",
                    [&err_url, &backup_url, &third_url],
                    &health,
                    &http::Method::POST,
                    http::HeaderMap::new(),
                    &extensions,
                    br#"{"input":"billed-generation"}"#.to_vec(),
                    false,
                    false,
                    None,
                )
                .await
                .expect("non-failover HTML error should return directly");
            assert_eq!(resp.status().as_u16(), status_code);
            assert_eq!(hits_primary.load(Ordering::SeqCst), 1);
            assert_eq!(
                hits_backup.load(Ordering::SeqCst),
                0,
                "HTML HTTP {status_code} must NOT replay POST onto backup mirror"
            );
            assert_eq!(
                hits_third.load(Ordering::SeqCst),
                0,
                "HTML HTTP {status_code} must NOT amplify onto third mirror"
            );
            assert_eq!(
                health.active_index_for("sub2api"),
                None,
                "HTML HTTP {status_code} must not lock sticky mirror"
            );

            srv_primary.abort();
            srv_backup.abort();
            srv_third.abort();
        }
    }

    #[tokio::test]
    async fn http_captive_portal_511_html_rotates_to_healthy_mirror() {
        let (portal_511_url, hits_511, _, srv_511) = spawn_behavior_server(
            MockBehavior::HtmlStatus(511, "<html><body>Network Auth Required</body></html>"),
        )
        .await;
        let (good_url, hits_good, _, srv_good) =
            spawn_behavior_server(MockBehavior::GatewayStatus(200, r#"{"ok":"mirror1"}"#)).await;
        let (third_url, _, _, srv_third) =
            spawn_behavior_server(MockBehavior::GatewayStatus(200, r#"{"ok":"mirror2"}"#)).await;

        let forwarder = test_forwarder(Duration::from_secs(10), Duration::from_secs(10));
        let health = LuchiKeyDomainHealth::new();
        let extensions = Extensions::new();

        let resp = forwarder
            .send_upstream_with_luchikey_targets(
                "luchikeyai.com",
                [&portal_511_url, &good_url, &third_url],
                &health,
                &http::Method::POST,
                http::HeaderMap::new(),
                &extensions,
                br#"{"input":"hi"}"#.to_vec(),
                false,
                false,
                None,
            )
            .await
            .expect("511 captive portal HTML must rotate to healthy mirror");
        assert_eq!(resp.status(), http::StatusCode::OK);
        assert_eq!(hits_511.load(Ordering::SeqCst), 1);
        assert_eq!(hits_good.load(Ordering::SeqCst), 1);
        assert_eq!(health.active_index_for("sub2api"), Some(1));

        srv_511.abort();
        srv_good.abort();
        srv_third.abort();
    }

    #[test]
    fn luchikey_domain_health_bidirectional_sync_helpers_and_listener_avoid_loops() {
        let health = LuchiKeyDomainHealth::new();
        let observed = Arc::new(Mutex::new(Vec::<String>::new()));
        let observed_cb = Arc::clone(&observed);
        health.register_sub2api_switch_listener(Arc::new(move |origin| {
            observed_cb.lock().unwrap().push(origin.to_string());
        }));

        let t0 = Instant::now();
        // External cold-start probe winner updates proxy health WITHOUT firing switch listener.
        assert!(health.sync_external_healthy_origin(
            Some("https://sub2api.luchi.cc"),
            "https://app.luchikey.org",
            t0,
        ));
        assert_eq!(
            health.active_origin_for_sub2api().as_deref(),
            Some("https://app.luchikey.org")
        );
        assert!(
            observed.lock().unwrap().is_empty(),
            "external sync must not echo back to listeners"
        );

        // External failure advances past failing mirror to next candidate (.luchikey.cn, idx 3).
        let next = health.sync_external_failed_origin("https://app.luchikey.org", t0);
        assert_eq!(next.as_deref(), Some("https://sub2api.luchikey.cn"));
        assert_eq!(
            health.active_origin_for_sub2api().as_deref(),
            Some("https://sub2api.luchikey.cn")
        );

        // Proxy-initiated failover commits a new mirror and notifies registered listener.
        let plan = health.plan_order_at("sub2api", 0, t0);
        health.commit_healthy_at("sub2api", 0, plan.start_epoch, 1, t0);
        drop(plan);
        assert_eq!(
            observed.lock().unwrap().as_slice(),
            &["https://sub2api.luchi.cc".to_string()]
        );

        // User-pinned mirror cannot be overridden by external auto-probe or external failures.
        health.apply_preferred_origin(Some("https://sub2api.luchikey.com"));
        assert!(health.is_pinned_for_family("sub2api"));
        assert!(!health.sync_external_healthy_origin(
            Some("https://sub2api.luchi.cc"),
            "https://app.luchikey.org",
            t0,
        ));
        assert_eq!(
            health.sync_external_failed_origin("https://sub2api.luchikey.com", t0),
            None
        );
        assert_eq!(
            health.active_origin_for_sub2api().as_deref(),
            Some("https://sub2api.luchikey.com")
        );
    }

    async fn spawn_zstd_400_server(
        reject_body: &'static str,
    ) -> (String, Arc<Mutex<Vec<bool>>>, tokio::task::JoinHandle<()>) {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let seen_compressed = Arc::new(Mutex::new(Vec::new()));
        let seen_clone = Arc::clone(&seen_compressed);
        let handle = tokio::spawn(async move {
            while let Ok((mut stream, _)) = listener.accept().await {
                let seen_inner = Arc::clone(&seen_clone);
                tokio::spawn(async move {
                    let mut buf = Vec::new();
                    let mut tmp = [0u8; 8192];
                    let header_end = loop {
                        let Ok(n) = stream.read(&mut tmp).await else {
                            return;
                        };
                        if n == 0 {
                            return;
                        }
                        buf.extend_from_slice(&tmp[..n]);
                        if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                            break pos + 4;
                        }
                    };
                    let header_str = String::from_utf8_lossy(&buf[..header_end]).to_string();
                    let mut content_len = 0usize;
                    let mut is_zstd = false;
                    for line in header_str.lines().skip(1) {
                        if let Some((k, v)) = line.split_once(':') {
                            if k.eq_ignore_ascii_case("content-length") {
                                content_len = v.trim().parse().unwrap_or(0);
                            } else if k.eq_ignore_ascii_case("content-encoding")
                                && v.trim().eq_ignore_ascii_case(UPLOAD_ENCODING)
                            {
                                is_zstd = true;
                            }
                        }
                    }
                    while buf.len() < header_end + content_len {
                        let Ok(n) = stream.read(&mut tmp).await else {
                            return;
                        };
                        if n == 0 {
                            break;
                        }
                        buf.extend_from_slice(&tmp[..n]);
                    }
                    seen_inner.lock().unwrap().push(is_zstd);
                    let (status, body) = if is_zstd {
                        ("HTTP/1.1 400 Bad Request", reject_body)
                    } else {
                        ("HTTP/1.1 200 OK", r#"{"ok":true}"#)
                    };
                    let resp = format!(
                        "{status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    );
                    let _ = stream.write_all(resp.as_bytes()).await;
                });
            }
        });
        (
            format!("http://{addr}/v1/responses"),
            seen_compressed,
            handle,
        )
    }

    #[tokio::test]
    #[serial_test::serial]
    async fn send_upstream_zstd_400_rejection_retries_uncompressed_and_cools_down() {
        let _ = rustls::crypto::ring::default_provider().install_default();
        global_host_cooldown().clear();
        let test_host = "retry400-zstd.luchi.cc";
        let payload = large_json_bytes(MIN_COMPRESS_BYTES + 8192);
        let (url, seen, server) =
            spawn_zstd_400_server(r#"{"error":{"message":"failed to decompress zstd body"}}"#)
                .await;
        let forwarder = test_forwarder(Duration::from_secs(10), Duration::from_secs(10));
        let host_authority = url
            .strip_prefix("http://")
            .unwrap()
            .split('/')
            .next()
            .unwrap();
        let mut h = http::HeaderMap::new();
        h.insert(
            http::header::HOST,
            http::HeaderValue::from_str(host_authority).unwrap(),
        );
        h.insert(
            http::header::CONTENT_TYPE,
            http::HeaderValue::from_static("application/json"),
        );

        let resp = forwarder
            .send_upstream_with_policy_host(
                &url,
                test_host,
                &http::Method::POST,
                h,
                &http::Extensions::new(),
                payload,
                false,
                false,
                None,
                Some(test_host),
            )
            .await
            .expect("zstd 400 rejection must retry uncompressed");
        assert_eq!(resp.status(), http::StatusCode::OK);
        assert_eq!(*seen.lock().unwrap(), vec![true, false]);
        assert!(is_host_in_gzip_cooldown(test_host));
        server.abort();
    }

    #[tokio::test]
    #[serial_test::serial]
    async fn send_upstream_normal_400_does_not_retry_or_cool_down() {
        let _ = rustls::crypto::ring::default_provider().install_default();
        global_host_cooldown().clear();
        let test_host = "normal400-zstd.luchi.cc";
        let payload = large_json_bytes(MIN_COMPRESS_BYTES + 8192);
        let err_json = r#"{"error":{"message":"invalid model parameter"}}"#;
        let (url, seen, server) = spawn_zstd_400_server(err_json).await;
        let forwarder = test_forwarder(Duration::from_secs(10), Duration::from_secs(10));
        let host_authority = url
            .strip_prefix("http://")
            .unwrap()
            .split('/')
            .next()
            .unwrap();
        let mut h = http::HeaderMap::new();
        h.insert(
            http::header::HOST,
            http::HeaderValue::from_str(host_authority).unwrap(),
        );
        h.insert(
            http::header::CONTENT_TYPE,
            http::HeaderValue::from_static("application/json"),
        );

        let resp = forwarder
            .send_upstream_with_policy_host(
                &url,
                test_host,
                &http::Method::POST,
                h,
                &http::Extensions::new(),
                payload,
                false,
                false,
                None,
                Some(test_host),
            )
            .await
            .expect("normal 400 should be returned without transport error");
        assert_eq!(resp.status(), http::StatusCode::BAD_REQUEST);
        let body = resp.bytes_with_limit(64 * 1024).await.unwrap();
        assert_eq!(body.as_ref(), err_json.as_bytes());
        assert_eq!(*seen.lock().unwrap(), vec![true]);
        assert!(!is_host_in_gzip_cooldown(test_host));
        server.abort();
    }

    #[tokio::test]
    #[serial_test::serial]
    async fn send_upstream_large_400_preserves_prefix_and_strips_stale_headers() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let _ = rustls::crypto::ring::default_provider().install_default();
        global_host_cooldown().clear();
        let test_host = "large400-zstd.luchi.cc";
        let payload = large_json_bytes(MIN_COMPRESS_BYTES + 8192);

        // Return an >64 KiB 400 body with Content-Length + Content-Encoding: gzip headers
        // (compressed payload itself >64 KiB) to verify prefix preservation + header stripping.
        let mut plain_err = Vec::with_capacity(140 * 1024);
        plain_err.extend_from_slice(b"diagnostic-400-000000-detail\n");
        let mut rng_state: u64 = 0xd1b5_4a32_d192_ed03;
        while plain_err.len() < 128 * 1024 {
            rng_state ^= rng_state << 13;
            rng_state ^= rng_state >> 7;
            rng_state ^= rng_state << 17;
            plain_err.push(b'!' + ((rng_state % 94) as u8));
        }
        let mut encoder = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
        std::io::Write::write_all(&mut encoder, &plain_err).unwrap();
        let gzip_err = encoder.finish().unwrap();
        assert!(gzip_err.len() > 64 * 1024);
        let gzip_err = Arc::new(gzip_err);

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let seen_compressed = Arc::new(Mutex::new(Vec::new()));
        let seen_clone = Arc::clone(&seen_compressed);
        let body_clone = Arc::clone(&gzip_err);
        let server = tokio::spawn(async move {
            while let Ok((mut stream, _)) = listener.accept().await {
                let seen_inner = Arc::clone(&seen_clone);
                let body_inner = Arc::clone(&body_clone);
                tokio::spawn(async move {
                    let mut buf = Vec::new();
                    let mut tmp = [0u8; 8192];
                    let header_end = loop {
                        let Ok(n) = stream.read(&mut tmp).await else {
                            return;
                        };
                        if n == 0 {
                            return;
                        }
                        buf.extend_from_slice(&tmp[..n]);
                        if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                            break pos + 4;
                        }
                    };
                    let header_str = String::from_utf8_lossy(&buf[..header_end]).to_string();
                    let mut content_len = 0usize;
                    let mut is_zstd = false;
                    for line in header_str.lines().skip(1) {
                        if let Some((k, v)) = line.split_once(':') {
                            if k.eq_ignore_ascii_case("content-length") {
                                content_len = v.trim().parse().unwrap_or(0);
                            } else if k.eq_ignore_ascii_case("content-encoding")
                                && v.trim().eq_ignore_ascii_case(UPLOAD_ENCODING)
                            {
                                is_zstd = true;
                            }
                        }
                    }
                    while buf.len() < header_end + content_len {
                        let Ok(n) = stream.read(&mut tmp).await else {
                            return;
                        };
                        if n == 0 {
                            break;
                        }
                        buf.extend_from_slice(&tmp[..n]);
                    }
                    seen_inner.lock().unwrap().push(is_zstd);
                    let resp_head = format!(
                        "HTTP/1.1 400 Bad Request\r\nContent-Type: text/plain\r\nContent-Encoding: gzip\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        body_inner.len()
                    );
                    let _ = stream.write_all(resp_head.as_bytes()).await;
                    let _ = stream.write_all(&body_inner).await;
                });
            }
        });

        let url = format!("http://{addr}/v1/responses");
        let forwarder = test_forwarder(Duration::from_secs(10), Duration::from_secs(10));
        let mut h = http::HeaderMap::new();
        h.insert(
            http::header::HOST,
            http::HeaderValue::from_str(&addr.to_string()).unwrap(),
        );
        h.insert(
            http::header::CONTENT_TYPE,
            http::HeaderValue::from_static("application/json"),
        );

        let resp = forwarder
            .send_upstream_with_policy_host(
                &url,
                test_host,
                &http::Method::POST,
                h,
                &http::Extensions::new(),
                payload,
                false,
                false,
                None,
                Some(test_host),
            )
            .await
            .expect("large 400 should be returned without transport error");
        assert_eq!(resp.status(), http::StatusCode::BAD_REQUEST);
        assert!(
            resp.headers().get(http::header::CONTENT_ENCODING).is_none(),
            "stale content-encoding must be stripped when 400 body is truncated/replaced"
        );
        assert!(
            resp.headers().get(http::header::CONTENT_LENGTH).is_none(),
            "stale content-length must be stripped when 400 body is truncated/replaced"
        );
        let body = resp.bytes_with_limit(128 * 1024).await.unwrap();
        assert!(!body.is_empty(), "400 diagnostic prefix must not be wiped");
        assert!(body.starts_with(b"diagnostic-400-000000-detail\n"));
        assert_eq!(*seen_compressed.lock().unwrap(), vec![true]);
        assert!(!is_host_in_gzip_cooldown(test_host));
        server.abort();
    }

    #[test]
    fn prefer_next_mirror_respects_pin_and_defers_listener_until_healthy_commit() {
        let health = LuchiKeyDomainHealth::new();
        let observed = Arc::new(Mutex::new(Vec::<String>::new()));
        let observed_cb = Arc::clone(&observed);
        health.register_sub2api_switch_listener(Arc::new(move |origin| {
            observed_cb.lock().unwrap().push(origin.to_string());
        }));

        let t0 = Instant::now();
        // 1. Pinned mirror must NOT be overridden or broadcast by tentative avoidance.
        health.apply_preferred_origin(Some("https://sub2api.luchikey.com")); // idx 4
        let pinned_plan = health.plan_order_at("sub2api", 0, t0);
        health.prefer_next_mirror_at("sub2api", 0, pinned_plan.start_epoch, 1, t0);
        drop(pinned_plan);
        assert_eq!(health.active_index_for("sub2api"), Some(4));
        assert!(observed.lock().unwrap().is_empty());

        // 2. Unpinned mirror steers next request to idx 1, sets TTL timer, and does NOT notify
        //    listeners until a verified healthy response commits it.
        health.apply_preferred_origin(None);
        let plan0 = health.plan_order_at("sub2api", 0, t0);
        health.prefer_next_mirror_at("sub2api", 0, plan0.start_epoch, 1, t0);
        drop(plan0);
        assert_eq!(health.active_index_for("sub2api"), Some(1));
        assert!(
            observed.lock().unwrap().is_empty(),
            "unprobed tentative mirror switch must not broadcast to global listeners"
        );

        // Primary must be scheduled for re-probe after LUCHIKEY_FAILOVER_TTL.
        let expired_plan = health.plan_order_at(
            "sub2api",
            0,
            t0 + LUCHIKEY_FAILOVER_TTL + Duration::from_secs(1),
        );
        assert!(expired_plan.probe_primary);
        assert_eq!(expired_plan.order[0], 0);
        drop(expired_plan);

        // Once the steered mirror returns a verified healthy response, listeners ARE notified.
        let plan1 = health.plan_order_at("sub2api", 0, t0 + Duration::from_secs(1));
        assert!(plan1.pending_healthy_notify);
        health.commit_healthy_at(
            "sub2api",
            0,
            plan1.start_epoch,
            1,
            t0 + Duration::from_secs(1),
        );
        drop(plan1);
        assert_eq!(
            observed.lock().unwrap().as_slice(),
            &["https://sub2api.luchi.cc".to_string()]
        );

        // Subsequent commits on the same already-verified mirror do not duplicate notifications.
        let plan2 = health.plan_order_at("sub2api", 0, t0 + Duration::from_secs(2));
        assert!(!plan2.pending_healthy_notify);
        health.commit_healthy_at(
            "sub2api",
            0,
            plan2.start_epoch,
            1,
            t0 + Duration::from_secs(2),
        );
        drop(plan2);
        assert_eq!(observed.lock().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn http_attempt0_connect_failure_awaits_race_promotes_winner_and_syncs_epoch() {
        let closed_0 = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let closed_0_url = format!("http://{}/v1/responses", closed_0.local_addr().unwrap());
        drop(closed_0);

        // Mirror 1 is healthy (200), Mirror 2 returns non-gateway 502; the racer picks Mirror 2
        // AND commits Mirror 2 (advancing health epoch). Attempt 1 jumps directly to Mirror 2,
        // sees 502, fails over to Mirror 1, and MUST still commit Mirror 1 via synced epoch!
        let (mirror1_url, hits_m1, _, srv_m1) =
            spawn_behavior_server(MockBehavior::GatewayStatus(200, r#"{"ok":"mirror1"}"#)).await;
        let (mirror2_url, hits_m2, _, srv_m2) =
            spawn_behavior_server(MockBehavior::Status(502, "bad gateway")).await;

        let forwarder = test_forwarder(Duration::from_secs(10), Duration::from_secs(10));
        let health = Arc::new(LuchiKeyDomainHealth::new());
        let health_for_race = Arc::clone(&health);
        let race_calls = Arc::new(Mutex::new(Vec::new()));
        let race_calls_cb = Arc::clone(&race_calls);

        let resp = forwarder
            .send_upstream_with_luchikey_targets_and_racer(
                "luchikeyai.com",
                [&closed_0_url, &mirror1_url, &mirror2_url],
                &health,
                &http::Method::POST,
                http::HeaderMap::new(),
                &Extensions::new(),
                br#"{"input":"hi"}"#.to_vec(),
                false,
                false,
                None,
                Some(
                    move |family: String, cfg: usize, failed: usize, budget: Duration| {
                        let health_for_race = Arc::clone(&health_for_race);
                        let race_calls_cb = Arc::clone(&race_calls_cb);
                        async move {
                            race_calls_cb.lock().unwrap().push((
                                family.clone(),
                                cfg,
                                failed,
                                budget,
                            ));
                            // Simulate race committing mirror 2 (bumping epoch from 0 -> 1).
                            let epoch = health_for_race.epoch_for_family(&family);
                            health_for_race.commit_healthy_at(
                                &family,
                                cfg,
                                epoch,
                                2,
                                Instant::now(),
                            );
                            Some(2)
                        }
                    },
                ),
            )
            .await
            .expect("failover must succeed on mirror 1 after promoted mirror 2 returns 502");

        assert_eq!(resp.status(), http::StatusCode::OK);
        let calls = race_calls.lock().unwrap();
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0].0, "sub2api");
        assert_eq!(calls[0].2, 0);
        assert!(calls[0].3 <= HTTP_ATTEMPT0_MIRROR_RACE_BUDGET);
        // Promoted mirror 2 was tried before mirror 1, then mirror 1 succeeded and committed.
        assert_eq!(hits_m2.load(Ordering::SeqCst), 1);
        assert_eq!(hits_m1.load(Ordering::SeqCst), 1);
        assert_eq!(
            health.active_index_for("sub2api"),
            Some(1),
            "synced start_epoch must allow mirror 1 commit after race bumped epoch to mirror 2"
        );

        srv_m1.abort();
        srv_m2.abort();
    }
}
