//! 熔断器模块
//!
//! 实现熔断器模式，用于防止向不健康的供应商发送请求

use super::log_codes::cb as log_cb;
use super::types::AppProxyConfig;
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Instant;
use tokio::sync::RwLock;

/// 熔断器状态
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CircuitState {
    /// 关闭状态 - 正常工作
    Closed,
    /// 打开状态 - 熔断激活，拒绝请求
    Open,
    /// 半开状态 - 尝试恢复，允许部分请求通过
    HalfOpen,
}

impl std::fmt::Display for CircuitState {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            CircuitState::Closed => write!(f, "closed"),
            CircuitState::Open => write!(f, "open"),
            CircuitState::HalfOpen => write!(f, "half_open"),
        }
    }
}

/// 熔断器配置
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CircuitBreakerConfig {
    /// 失败阈值 - 连续失败多少次后打开熔断器
    pub failure_threshold: u32,
    /// 成功阈值 - 半开状态下成功多少次后关闭熔断器
    pub success_threshold: u32,
    /// 超时时间 - 熔断器打开后多久尝试半开（秒）
    pub timeout_seconds: u64,
    /// 错误率阈值 - 错误率超过此值时打开熔断器 (0.0-1.0)
    pub error_rate_threshold: f64,
    /// 最小请求数 - 计算错误率前的最小请求数
    pub min_requests: u32,
}

impl From<&AppProxyConfig> for CircuitBreakerConfig {
    fn from(config: &AppProxyConfig) -> Self {
        Self {
            failure_threshold: config.circuit_failure_threshold,
            success_threshold: config.circuit_success_threshold,
            timeout_seconds: config.circuit_timeout_seconds as u64,
            error_rate_threshold: config.circuit_error_rate_threshold,
            min_requests: config.circuit_min_requests,
        }
    }
}

impl Default for CircuitBreakerConfig {
    fn default() -> Self {
        Self {
            failure_threshold: 4,
            success_threshold: 2,
            timeout_seconds: 60,
            error_rate_threshold: 0.6,
            min_requests: 10,
        }
    }
}

/// 状态与上次打开时间放在同一把锁下，保证 Open 状态与 `last_opened_at` 原子更新，
/// 杜绝 HalfOpen 探测失败重回 Open 时并发读到新状态 + 过期时间戳而绕过冷却期。
struct CircuitStateInner {
    state: CircuitState,
    last_opened_at: Option<Instant>,
}

/// 熔断器实例
pub struct CircuitBreaker {
    /// 当前状态与上次打开时间
    inner: Arc<RwLock<CircuitStateInner>>,
    /// 连续失败计数
    consecutive_failures: Arc<AtomicU32>,
    /// 连续成功计数（半开状态）
    consecutive_successes: Arc<AtomicU32>,
    /// 总请求计数
    total_requests: Arc<AtomicU32>,
    /// 失败请求计数
    failed_requests: Arc<AtomicU32>,
    /// 配置（支持热更新）
    config: Arc<RwLock<CircuitBreakerConfig>>,
    /// 半开探测名额：高 32 位是第几轮 HalfOpen，低 32 位是这一轮已放出的名额数。
    /// 两者放在一个原子里，归还时才能确认名额属于当前这一轮：上一轮的探测晚到归还，
    /// 不能把这一轮正在进行的探测名额也还掉。
    half_open_slots: Arc<AtomicU64>,
    /// 日志里标明是哪家的熔断器（路由器传 `app_type:provider_id`）
    label: String,
}

/// 熔断器放行结果
///
/// `used_half_open_permit` 表示本次放行是否占用了 HalfOpen 探测名额。
/// 名额释放唯一归 `HalfOpenPermitGuard`（Drop 时按轮次归还）；调用方仍应在请求结束后
/// 把 `used_half_open_permit` 传给 `record_success` / `record_failure`，用于驱动
/// HalfOpen 状态机迁移（忽略非探测并发请求的陈旧回报）。
#[derive(Debug, Clone, Copy)]
pub struct AllowResult {
    pub allowed: bool,
    pub used_half_open_permit: bool,
    /// 名额属于第几轮 HalfOpen（只在 `used_half_open_permit` 时有意义）
    pub(crate) half_open_round: u32,
}

/// 持有一个 HalfOpen 探测名额，drop 时归还。
///
/// 名额若只靠请求结束时的 `record_*` 归还，请求中途被丢弃（客户端断开取消了 future、
/// panic）就永远还不回来：计数卡在上限，这家一直停在 HalfOpen、每个请求都被拒绝，
/// 直到重启（#7206 / #9292）。拿到名额后立即交给它，任何退出路径都会归还。
/// 只归还它自己那一轮的名额：熔断器已经进入新一轮 HalfOpen（计数已清零）时什么都不做。
pub struct HalfOpenPermitGuard {
    breaker: Arc<CircuitBreaker>,
    round: u32,
}

impl HalfOpenPermitGuard {
    pub(crate) fn new(breaker: Arc<CircuitBreaker>, round: u32) -> Self {
        Self { breaker, round }
    }
}

impl Drop for HalfOpenPermitGuard {
    fn drop(&mut self) {
        self.breaker.release_half_open_slot(Some(self.round));
    }
}

impl CircuitBreaker {
    /// 创建新的熔断器
    pub fn new(config: CircuitBreakerConfig) -> Self {
        Self {
            inner: Arc::new(RwLock::new(CircuitStateInner {
                state: CircuitState::Closed,
                last_opened_at: None,
            })),
            consecutive_failures: Arc::new(AtomicU32::new(0)),
            consecutive_successes: Arc::new(AtomicU32::new(0)),
            total_requests: Arc::new(AtomicU32::new(0)),
            failed_requests: Arc::new(AtomicU32::new(0)),
            config: Arc::new(RwLock::new(config)),
            half_open_slots: Arc::new(AtomicU64::new(0)),
            label: String::new(),
        }
    }

    /// 设置日志标识，状态变化的日志会带上它，多家同时熔断时才分得清是哪家。
    pub fn with_label(mut self, label: impl Into<String>) -> Self {
        self.label = label.into();
        self
    }

    /// 更新熔断器配置（热更新，不重置状态）
    pub async fn update_config(&self, new_config: CircuitBreakerConfig) {
        *self.config.write().await = new_config;
    }

    /// 判断当前 Provider 是否“可被纳入候选链路”
    ///
    /// 这个方法不会占用 HalfOpen 探测名额，仅用于路由选择阶段的“可用性判断”：
    /// - Closed / HalfOpen：可用（返回 true）
    /// - Open：若超时到达则切到 HalfOpen 并返回 true，否则返回 false
    ///
    /// 注意：真正发起请求前仍需调用 `allow_request()` 来获取 HalfOpen 探测名额，
    /// 并在请求结束后通过 `record_success()` / `record_failure()` 释放。
    pub async fn is_available(&self) -> bool {
        let should_try_half_open = {
            let inner = self.inner.read().await;
            match inner.state {
                CircuitState::Closed | CircuitState::HalfOpen => return true,
                CircuitState::Open => {
                    let config = self.config.read().await;
                    inner.last_opened_at.is_some_and(|opened_at| {
                        opened_at.elapsed().as_secs() >= config.timeout_seconds
                    })
                }
            }
        };

        if should_try_half_open {
            let timeout_seconds = self.config.read().await.timeout_seconds;
            return !matches!(
                self.transition_to_half_open_if_elapsed(timeout_seconds)
                    .await,
                CircuitState::Open
            );
        }

        false
    }

    /// 检查是否允许请求通过
    pub async fn allow_request(&self) -> AllowResult {
        let should_try_half_open = {
            let inner = self.inner.read().await;
            match inner.state {
                CircuitState::Closed => {
                    return AllowResult {
                        allowed: true,
                        used_half_open_permit: false,
                        half_open_round: 0,
                    };
                }
                CircuitState::HalfOpen => {
                    drop(inner);
                    return self.allow_half_open_probe();
                }
                CircuitState::Open => {
                    let config = self.config.read().await;
                    inner.last_opened_at.is_some_and(|opened_at| {
                        opened_at.elapsed().as_secs() >= config.timeout_seconds
                    })
                }
            }
        };

        if should_try_half_open {
            let timeout_seconds = self.config.read().await.timeout_seconds;
            return match self
                .transition_to_half_open_if_elapsed(timeout_seconds)
                .await
            {
                CircuitState::Closed => AllowResult {
                    allowed: true,
                    used_half_open_permit: false,
                    half_open_round: 0,
                },
                CircuitState::HalfOpen => self.allow_half_open_probe(),
                CircuitState::Open => AllowResult {
                    allowed: false,
                    used_half_open_permit: false,
                    half_open_round: 0,
                },
            };
        }

        AllowResult {
            allowed: false,
            used_half_open_permit: false,
            half_open_round: 0,
        }
    }

    /// 记录成功
    ///
    /// 注意：HalfOpen 探测名额由 `HalfOpenPermitGuard::drop` 唯一归还，此处不再调用
    /// `release_half_open_permit()`，避免重复释放；`used_half_open_permit` 仅用于确认
    /// 本次回报来自合法 HalfOpen 探测并驱动状态迁移。
    pub async fn record_success(&self, used_half_open_permit: bool) {
        let state = self.inner.read().await.state;
        let config = self.config.read().await;

        if state == CircuitState::HalfOpen && !used_half_open_permit {
            log::debug!(
                "[{}] 熔断器 [{}] 忽略非 HalfOpen 探测请求的成功回报",
                log_cb::HALF_OPEN_TO_CLOSED,
                self.label
            );
            return;
        }

        // 重置失败计数
        self.consecutive_failures.store(0, Ordering::SeqCst);
        self.total_requests.fetch_add(1, Ordering::SeqCst);

        match state {
            CircuitState::HalfOpen => {
                let successes = self.consecutive_successes.fetch_add(1, Ordering::SeqCst) + 1;

                if successes >= config.success_threshold {
                    drop(config); // 释放读锁再转换状态
                    log::info!(
                        "[{}] 熔断器 [{}] HalfOpen → Closed (恢复正常)",
                        log_cb::HALF_OPEN_TO_CLOSED,
                        self.label
                    );
                    self.transition_to_closed().await;
                }
            }
            CircuitState::Closed => {
                let decay_threshold = config.min_requests.saturating_mul(20).max(200);
                drop(config);
                self.maybe_decay_closed_counters(decay_threshold).await;
            }
            CircuitState::Open => {}
        }
    }

    /// 记录失败
    ///
    /// 注意：HalfOpen 探测名额由 `HalfOpenPermitGuard::drop` 唯一归还，此处不再调用
    /// `release_half_open_permit()`，避免重复释放；`used_half_open_permit` 仅用于确认
    /// 本次回报来自合法 HalfOpen 探测并驱动状态迁移。
    pub async fn record_failure(&self, used_half_open_permit: bool) {
        let state = self.inner.read().await.state;
        let config = self.config.read().await;

        if state == CircuitState::HalfOpen && !used_half_open_permit {
            log::debug!(
                "[{}] 熔断器 [{}] 忽略非 HalfOpen 探测请求的失败回报",
                log_cb::HALF_OPEN_PROBE_FAILED,
                self.label
            );
            return;
        }

        // 更新计数器
        let failures = self.consecutive_failures.fetch_add(1, Ordering::SeqCst) + 1;
        self.total_requests.fetch_add(1, Ordering::SeqCst);
        self.failed_requests.fetch_add(1, Ordering::SeqCst);

        // 重置成功计数
        self.consecutive_successes.store(0, Ordering::SeqCst);

        // 检查是否应该打开熔断器
        match state {
            CircuitState::HalfOpen => {
                // HalfOpen 状态下失败，立即转为 Open
                log::warn!(
                    "[{}] 熔断器 [{}] HalfOpen 探测失败 → Open",
                    log_cb::HALF_OPEN_PROBE_FAILED,
                    self.label
                );
                drop(config);
                self.transition_to_open().await;
            }
            CircuitState::Closed => {
                // 检查连续失败次数
                if failures >= config.failure_threshold {
                    log::warn!(
                        "[{}] 熔断器 [{}] 触发: 连续失败 {failures} 次 → Open",
                        log_cb::TRIGGERED_FAILURES,
                        self.label
                    );
                    drop(config); // 释放读锁再转换状态
                    self.transition_to_open().await;
                } else {
                    // 检查错误率
                    let total = self.total_requests.load(Ordering::SeqCst);
                    let failed = self.failed_requests.load(Ordering::SeqCst);
                    let decay_threshold = config.min_requests.saturating_mul(20).max(200);

                    if total >= config.min_requests {
                        let error_rate = failed as f64 / total as f64;

                        if error_rate >= config.error_rate_threshold {
                            log::warn!(
                                "[{}] 熔断器 [{}] 触发: 错误率 {:.1}% → Open",
                                log_cb::TRIGGERED_ERROR_RATE,
                                self.label,
                                error_rate * 100.0
                            );
                            drop(config); // 释放读锁再转换状态
                            self.transition_to_open().await;
                            return;
                        }
                    }
                    drop(config);
                    self.maybe_decay_closed_counters(decay_threshold).await;
                }
            }
            _ => {}
        }
    }

    async fn maybe_decay_closed_counters(&self, decay_threshold: u32) {
        if self.total_requests.load(Ordering::Acquire) < decay_threshold {
            return;
        }
        let inner = self.inner.write().await;
        if inner.state != CircuitState::Closed {
            return;
        }
        let total = self.total_requests.load(Ordering::SeqCst);
        if total < decay_threshold {
            return;
        }
        let failed = self.failed_requests.load(Ordering::SeqCst);
        self.total_requests
            .store((total / 2).max(1), Ordering::SeqCst);
        self.failed_requests.store(failed / 2, Ordering::SeqCst);
    }

    /// 获取当前状态
    #[cfg(test)]
    pub async fn get_state(&self) -> CircuitState {
        self.inner.read().await.state
    }

    /// 获取统计信息
    #[cfg(test)]
    pub async fn get_stats(&self) -> CircuitBreakerStats {
        CircuitBreakerStats {
            state: self.inner.read().await.state,
            consecutive_failures: self.consecutive_failures.load(Ordering::SeqCst),
            consecutive_successes: self.consecutive_successes.load(Ordering::SeqCst),
            total_requests: self.total_requests.load(Ordering::SeqCst),
            failed_requests: self.failed_requests.load(Ordering::SeqCst),
        }
    }

    /// 重置熔断器（手动恢复）
    #[cfg(test)]
    pub async fn reset(&self) {
        log::info!(
            "[{}] 熔断器 [{}] 手动重置 → Closed",
            log_cb::MANUAL_RESET,
            self.label
        );
        self.transition_to_closed().await;
    }

    fn allow_half_open_probe(&self) -> AllowResult {
        // 半开状态限流：只允许有限请求通过进行探测
        let max_half_open_requests = 1u32;
        let previous = self.half_open_slots.fetch_add(1, Ordering::SeqCst);
        let (round, current) = split_half_open_slots(previous);

        if current < max_half_open_requests {
            AllowResult {
                allowed: true,
                used_half_open_permit: true,
                half_open_round: round,
            }
        } else {
            // 超过限额，回退计数，拒绝请求
            self.release_half_open_slot(Some(round));
            AllowResult {
                allowed: false,
                used_half_open_permit: false,
                half_open_round: 0,
            }
        }
    }

    /// 仅释放 HalfOpen permit，不影响健康统计
    ///
    /// 用于整流器等场景：请求结果不应计入 Provider 健康度，
    /// 但仍需释放占用的探测名额，避免 HalfOpen 状态卡死
    #[allow(dead_code)]
    pub fn release_half_open_permit(&self) {
        self.release_half_open_slot(None);
    }

    /// 归还一个名额。`round` 给定时只在仍是那一轮时归还；计数已为 0 时不动。
    fn release_half_open_slot(&self, round: Option<u32>) {
        let _ = self
            .half_open_slots
            .fetch_update(Ordering::SeqCst, Ordering::SeqCst, |slots| {
                let (current_round, count) = split_half_open_slots(slots);
                if count == 0 || round.is_some_and(|round| round != current_round) {
                    None
                } else {
                    Some(slots - 1)
                }
            });
    }

    /// 转换到打开状态
    async fn transition_to_open(&self) {
        let mut inner = self.inner.write().await;
        inner.last_opened_at = Some(Instant::now());
        inner.state = CircuitState::Open;
        self.consecutive_failures.store(0, Ordering::SeqCst);
        self.consecutive_successes.store(0, Ordering::SeqCst);
    }

    /// 在写锁下二次校验冷却期已过，才将 Open 转为 HalfOpen，避免过期读绕过新一轮冷却。
    async fn transition_to_half_open_if_elapsed(&self, timeout_seconds: u64) -> CircuitState {
        let mut inner = self.inner.write().await;
        if inner.state != CircuitState::Open {
            return inner.state;
        }
        let elapsed = inner
            .last_opened_at
            .is_some_and(|opened_at| opened_at.elapsed().as_secs() >= timeout_seconds);
        if !elapsed {
            return CircuitState::Open;
        }

        log::info!(
            "[{}] 熔断器 [{}] Open → HalfOpen (超时恢复)",
            log_cb::OPEN_TO_HALF_OPEN,
            self.label
        );
        self.enter_half_open_locked(&mut inner);
        CircuitState::HalfOpen
    }

    /// 转换到半开状态
    #[cfg(test)]
    async fn transition_to_half_open(&self) {
        let mut inner = self.inner.write().await;
        if inner.state != CircuitState::Open {
            return;
        }

        self.enter_half_open_locked(&mut inner);
    }

    fn enter_half_open_locked(&self, inner: &mut CircuitStateInner) {
        inner.state = CircuitState::HalfOpen;
        self.consecutive_successes.store(0, Ordering::SeqCst);
        // 进入新一轮：轮次加一、名额计数清零（上一轮没还的名额就此作废）
        let _ = self
            .half_open_slots
            .fetch_update(Ordering::SeqCst, Ordering::SeqCst, |slots| {
                let (round, _) = split_half_open_slots(slots);
                Some(u64::from(round.wrapping_add(1)) << 32)
            });
    }

    /// 转换到关闭状态
    async fn transition_to_closed(&self) {
        let mut inner = self.inner.write().await;
        inner.state = CircuitState::Closed;
        self.consecutive_failures.store(0, Ordering::SeqCst);
        self.consecutive_successes.store(0, Ordering::SeqCst);
        // 重置计数器
        self.total_requests.store(0, Ordering::SeqCst);
        self.failed_requests.store(0, Ordering::SeqCst);
    }
}

/// 拆出 `half_open_slots` 的（轮次，已放出名额数）。
fn split_half_open_slots(slots: u64) -> (u32, u32) {
    ((slots >> 32) as u32, slots as u32)
}

/// 熔断器统计信息
#[cfg(test)]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CircuitBreakerStats {
    pub state: CircuitState,
    pub consecutive_failures: u32,
    pub consecutive_successes: u32,
    pub total_requests: u32,
    pub failed_requests: u32,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn test_circuit_breaker_closed_to_open() {
        let config = CircuitBreakerConfig {
            failure_threshold: 3,
            ..Default::default()
        };
        let breaker = CircuitBreaker::new(config);

        // 初始状态应该是关闭
        assert_eq!(breaker.get_state().await, CircuitState::Closed);
        assert!(breaker.allow_request().await.allowed);

        // 记录 3 次失败
        for _ in 0..3 {
            breaker.record_failure(false).await;
        }

        // 应该转换到打开状态
        assert_eq!(breaker.get_state().await, CircuitState::Open);
        assert!(!breaker.allow_request().await.allowed);
    }

    #[tokio::test]
    async fn test_circuit_breaker_half_open_to_closed() {
        let config = CircuitBreakerConfig {
            failure_threshold: 2,
            success_threshold: 2,
            ..Default::default()
        };
        let breaker = Arc::new(CircuitBreaker::new(config));

        // 打开熔断器
        breaker.record_failure(false).await;
        breaker.record_failure(false).await;
        assert_eq!(breaker.get_state().await, CircuitState::Open);

        // 手动转换到半开状态
        breaker.transition_to_half_open().await;
        assert_eq!(breaker.get_state().await, CircuitState::HalfOpen);

        // 持 HalfOpen 探测许可连续 2 次成功（名额由 HalfOpenPermitGuard 唯一归还）
        let first = breaker.allow_request().await;
        assert!(first.allowed && first.used_half_open_permit);
        {
            let _guard = HalfOpenPermitGuard::new(breaker.clone(), first.half_open_round);
            breaker.record_success(first.used_half_open_permit).await;
            // record_success 不应提前归还名额：guard 仍存活时并发探测必须被拒绝
            assert!(!breaker.allow_request().await.allowed);
        }

        let second = breaker.allow_request().await;
        assert!(second.allowed && second.used_half_open_permit);
        {
            let _guard = HalfOpenPermitGuard::new(breaker.clone(), second.half_open_round);
            breaker.record_success(second.used_half_open_permit).await;
        }

        // 应该转换到关闭状态
        assert_eq!(breaker.get_state().await, CircuitState::Closed);
    }

    #[tokio::test]
    async fn test_circuit_breaker_half_open_failure_reopens_without_double_release() {
        let config = CircuitBreakerConfig {
            failure_threshold: 2,
            success_threshold: 2,
            timeout_seconds: 60,
            ..Default::default()
        };
        let breaker = Arc::new(CircuitBreaker::new(config));

        breaker.record_failure(false).await;
        breaker.record_failure(false).await;
        assert_eq!(breaker.get_state().await, CircuitState::Open);

        breaker.transition_to_half_open().await;
        assert_eq!(breaker.get_state().await, CircuitState::HalfOpen);

        let probe = breaker.allow_request().await;
        assert!(probe.allowed && probe.used_half_open_permit);
        let (_, in_flight_before) =
            split_half_open_slots(breaker.half_open_slots.load(Ordering::SeqCst));
        assert_eq!(in_flight_before, 1);

        {
            let _guard = HalfOpenPermitGuard::new(breaker.clone(), probe.half_open_round);
            breaker.record_failure(probe.used_half_open_permit).await;
            // 状态已立即重回 Open，且 record_failure 未提前扣减名额
            assert_eq!(breaker.get_state().await, CircuitState::Open);
            let (_, in_flight_after_record) =
                split_half_open_slots(breaker.half_open_slots.load(Ordering::SeqCst));
            assert_eq!(in_flight_after_record, 1);
        }

        // guard Drop 后名额归零，无双重扣减
        let (_, in_flight_after_drop) =
            split_half_open_slots(breaker.half_open_slots.load(Ordering::SeqCst));
        assert_eq!(in_flight_after_drop, 0);
        assert!(!breaker.allow_request().await.allowed);
    }

    #[tokio::test]
    async fn stale_non_probe_outcome_does_not_poison_half_open() {
        let config = CircuitBreakerConfig {
            failure_threshold: 2,
            success_threshold: 2,
            ..Default::default()
        };
        let breaker = CircuitBreaker::new(config);

        breaker.record_failure(false).await;
        breaker.record_failure(false).await;
        breaker.transition_to_half_open().await;
        assert_eq!(breaker.get_state().await, CircuitState::HalfOpen);

        // 旧并发请求在切到 HalfOpen 后才返回的成败（未持 permit）不应污染状态
        breaker.record_failure(false).await;
        assert_eq!(breaker.get_state().await, CircuitState::HalfOpen);

        breaker.record_success(false).await;
        breaker.record_success(false).await;
        assert_eq!(breaker.get_state().await, CircuitState::HalfOpen);

        let stats = breaker.get_stats().await;
        assert_eq!(stats.consecutive_successes, 0);
    }

    #[tokio::test]
    async fn closed_counters_decay_after_window() {
        let config = CircuitBreakerConfig {
            failure_threshold: 100,
            min_requests: 5,
            error_rate_threshold: 0.9,
            ..Default::default()
        };
        let breaker = CircuitBreaker::new(config);

        for _ in 0..199 {
            breaker.record_success(false).await;
        }
        assert_eq!(breaker.get_stats().await.total_requests, 199);

        // 第 200 次触发半衰期折半（200 -> 100）
        breaker.record_success(false).await;
        assert_eq!(breaker.get_stats().await.total_requests, 100);
    }

    #[tokio::test]
    async fn test_half_open_transition_does_not_reset_inflight_permit() {
        let config = CircuitBreakerConfig {
            timeout_seconds: 0,
            ..Default::default()
        };
        let breaker = CircuitBreaker::new(config);

        // 进入 Open，然后由于 timeout_seconds=0，allow_request 会立即切换到 HalfOpen 并占用探测名额
        breaker.transition_to_open().await;
        let first = breaker.allow_request().await;
        assert!(first.allowed);
        assert!(first.used_half_open_permit);
        assert_eq!(breaker.get_state().await, CircuitState::HalfOpen);

        // 模拟并发下的“重复 HalfOpen 转换调用”，不应重置 in-flight 计数
        breaker.transition_to_half_open().await;

        // 由于名额仍被占用，第二次请求应被拒绝
        let second = breaker.allow_request().await;
        assert!(!second.allowed);
        assert!(!second.used_half_open_permit);
    }

    #[tokio::test]
    async fn test_circuit_breaker_reset() {
        let config = CircuitBreakerConfig {
            failure_threshold: 2,
            ..Default::default()
        };
        let breaker = CircuitBreaker::new(config);

        // 打开熔断器
        breaker.record_failure(false).await;
        breaker.record_failure(false).await;
        assert_eq!(breaker.get_state().await, CircuitState::Open);

        // 重置
        breaker.reset().await;
        assert_eq!(breaker.get_state().await, CircuitState::Closed);
        assert!(breaker.allow_request().await.allowed);
    }

    #[tokio::test]
    async fn transition_to_open_atomically_refreshes_last_opened_at_against_concurrent_readers() {
        use std::sync::atomic::AtomicBool;
        use std::time::Duration;

        let config = CircuitBreakerConfig {
            failure_threshold: 1,
            success_threshold: 1,
            timeout_seconds: 60,
            ..Default::default()
        };
        let breaker = Arc::new(CircuitBreaker::new(config));

        for _ in 0..50 {
            // 构造一次已过期的 Open → HalfOpen 轮次，并占住唯一的探测名额
            {
                let mut inner = breaker.inner.write().await;
                inner.last_opened_at = Instant::now().checked_sub(Duration::from_secs(120));
                inner.state = CircuitState::Open;
            }
            let probe = breaker.allow_request().await;
            assert!(probe.allowed && probe.used_half_open_permit);
            assert_eq!(breaker.get_state().await, CircuitState::HalfOpen);
            let _permit_guard = HalfOpenPermitGuard::new(breaker.clone(), probe.half_open_round);

            let stop = Arc::new(AtomicBool::new(false));
            let leaked_allow = Arc::new(AtomicBool::new(false));
            let mut readers = Vec::new();
            for _ in 0..4 {
                let b = breaker.clone();
                let stop_flag = stop.clone();
                let leak_flag = leaked_allow.clone();
                readers.push(tokio::spawn(async move {
                    while !stop_flag.load(Ordering::Relaxed) {
                        if b.allow_request().await.allowed {
                            leak_flag.store(true, Ordering::SeqCst);
                        }
                        tokio::task::yield_now().await;
                    }
                }));
            }

            // 探测失败重回 Open：last_opened_at 必须与 Open 原子刷新，
            // 并发 allow_request 不得看到 Open + 过期时间戳而绕过 60s 冷却期。
            breaker.record_failure(probe.used_half_open_permit).await;
            tokio::task::yield_now().await;
            stop.store(true, Ordering::Relaxed);
            for handle in readers {
                handle.await.unwrap();
            }

            assert!(!leaked_allow.load(Ordering::SeqCst));
            assert_eq!(breaker.get_state().await, CircuitState::Open);
            let opened_at = breaker
                .inner
                .read()
                .await
                .last_opened_at
                .expect("last_opened_at must be set on Open");
            assert!(opened_at.elapsed() < Duration::from_secs(5));
            assert!(!breaker.is_available().await);
            assert!(!breaker.allow_request().await.allowed);
        }
    }
}
