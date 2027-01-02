//! 代理服务业务逻辑层
//!
//! 提供代理服务器的启动、停止和配置管理

use crate::app_config::AppType;
use crate::config::{get_claude_settings_path, read_json_file};
use crate::database::Database;
use crate::provider::Provider;
use crate::proxy::failover_switch::HeadlessAppStateHandle;
use crate::proxy::server::{ProxyServer, DEFAULT_GRACEFUL_DRAIN_TIMEOUT};
use crate::proxy::switch_lock::SwitchLockManager;
use crate::proxy::types::*;
use crate::store::{AppState, WeakAppState};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::sync::{Arc, OnceLock, Weak};
use std::time::Duration;
use tauri::Emitter;
use tokio::sync::RwLock;
use tokio::task::JoinHandle;

use crate::live::project::claude::PROXY_TOKEN_PLACEHOLDER;

/// 更新安装前等待活跃代理请求排空的外部控制指令。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ActiveRequestDrainAction {
    /// 取消等待并中止本次安装
    Cancel,
    /// 立即跳过排空等待并继续安装
    Force,
}

/// 活跃代理请求排空等待的进度快照（`update-drain-progress` 事件载荷）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateDrainProgress {
    pub active_requests: u64,
    pub elapsed_secs: u64,
    pub timeout_secs: u64,
}

/// 活跃代理请求排空等待的结束原因。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ActiveRequestDrainOutcome {
    Drained,
    TimedOut { remaining: u64 },
    Forced { remaining: u64 },
    Cancelled { remaining: u64 },
}

async fn wait_for_active_requests_drain_loop<C, Fut, F>(
    max_wait: Duration,
    poll_interval: Duration,
    mut active_count: C,
    mut control_rx: Option<tokio::sync::watch::Receiver<Option<ActiveRequestDrainAction>>>,
    mut on_progress: F,
) -> ActiveRequestDrainOutcome
where
    C: FnMut() -> Fut,
    Fut: std::future::Future<Output = u64>,
    F: FnMut(UpdateDrainProgress),
{
    let started = tokio::time::Instant::now();
    let deadline = started + max_wait;
    let timeout_secs = max_wait.as_secs();
    let mut last_emitted: Option<(u64, u64)> = None;

    loop {
        let active = active_count().await;
        let elapsed_secs = started.elapsed().as_secs().min(timeout_secs);
        // 取消信号优先级最高：即使在预排空阶段或刚归零瞬间收到取消，也绝不继续重启安装。
        if let Some(ActiveRequestDrainAction::Cancel) =
            control_rx.as_ref().and_then(|rx| *rx.borrow())
        {
            return ActiveRequestDrainOutcome::Cancelled { remaining: active };
        }
        if active == 0 {
            if last_emitted.is_some() && last_emitted != Some((0, elapsed_secs)) {
                on_progress(UpdateDrainProgress {
                    active_requests: 0,
                    elapsed_secs,
                    timeout_secs,
                });
            }
            return ActiveRequestDrainOutcome::Drained;
        }

        if let Some(ActiveRequestDrainAction::Force) =
            control_rx.as_ref().and_then(|rx| *rx.borrow())
        {
            return ActiveRequestDrainOutcome::Forced { remaining: active };
        }

        if last_emitted != Some((active, elapsed_secs)) {
            on_progress(UpdateDrainProgress {
                active_requests: active,
                elapsed_secs,
                timeout_secs,
            });
            last_emitted = Some((active, elapsed_secs));
        }

        let now = tokio::time::Instant::now();
        if now >= deadline {
            return ActiveRequestDrainOutcome::TimedOut { remaining: active };
        }
        let sleep_dur = deadline.saturating_duration_since(now).min(poll_interval);
        if let Some(rx) = control_rx.as_mut() {
            tokio::select! {
                changed = rx.changed() => {
                    if changed.is_err() {
                        control_rx = None;
                    }
                }
                _ = tokio::time::sleep(sleep_dur) => {}
            }
        } else {
            tokio::time::sleep(sleep_dur).await;
        }
    }
}

#[derive(Clone)]
pub struct ProxyService {
    db: Arc<Database>,
    server: Arc<RwLock<Option<ProxyServer>>>,
    /// 切换监听地址/端口后进入后台优雅排空的旧服务器任务句柄
    draining_handles: Arc<RwLock<Vec<JoinHandle<()>>>>,
    /// 切换端口/地址后配置回写失败、尚待重试的 CLI 集合
    pending_resync_apps: Arc<RwLock<HashSet<AppType>>>,
    /// AppHandle，用于传递给 ProxyServer 以支持故障转移时的 UI 更新
    app_handle: Arc<RwLock<Option<tauri::AppHandle>>>,
    /// AppState 弱引用：让故障转移路由写回在无桌面 AppHandle 时也能执行，且不形成强引用环
    app_state: Arc<OnceLock<WeakAppState>>,
    switch_locks: SwitchLockManager,
}

#[derive(Clone)]
pub(crate) struct WeakProxyService {
    db: Weak<Database>,
    server: Weak<RwLock<Option<ProxyServer>>>,
    draining_handles: Weak<RwLock<Vec<JoinHandle<()>>>>,
    pending_resync_apps: Weak<RwLock<HashSet<AppType>>>,
    app_handle: Weak<RwLock<Option<tauri::AppHandle>>>,
    app_state: Weak<OnceLock<WeakAppState>>,
    switch_locks: SwitchLockManager,
}

impl WeakProxyService {
    pub(crate) fn upgrade(&self) -> Option<ProxyService> {
        Some(ProxyService {
            db: self.db.upgrade()?,
            server: self.server.upgrade()?,
            draining_handles: self.draining_handles.upgrade()?,
            pending_resync_apps: self.pending_resync_apps.upgrade()?,
            app_handle: self.app_handle.upgrade()?,
            app_state: self.app_state.upgrade()?,
            switch_locks: self.switch_locks.clone(),
        })
    }
}

/// 客户端连接代理用的地址。`host` 是设置里的客户端地址，没设时是监听地址，后者可能是
/// `0.0.0.0` / `::`（监听所有网卡），客户端连不上这个地址，改用本机回环；IPv6 加方括号。
pub(crate) fn proxy_origin(host: &str, listen_port: u16) -> String {
    let host = match host {
        "0.0.0.0" => "127.0.0.1",
        "::" => "::1",
        other => other,
    };
    if host.contains(':') && !host.starts_with('[') {
        format!("http://[{host}]:{listen_port}")
    } else {
        format!("http://{host}:{listen_port}")
    }
}

impl ProxyService {
    pub fn new(db: Arc<Database>) -> Self {
        Self {
            db,
            server: Arc::new(RwLock::new(None)),
            draining_handles: Arc::new(RwLock::new(Vec::new())),
            pending_resync_apps: Arc::new(RwLock::new(HashSet::new())),
            app_handle: Arc::new(RwLock::new(None)),
            app_state: Arc::new(OnceLock::new()),
            switch_locks: SwitchLockManager::new(),
        }
    }

    pub(crate) fn bind_app_state(&self, state: &AppState) {
        let _ = self.app_state.set(WeakAppState::from_state(state));
    }

    fn headless_app_state_handle(&self) -> Option<HeadlessAppStateHandle> {
        let weak_state = self.app_state.get()?.clone();
        let weak_proxy = WeakProxyService {
            db: Arc::downgrade(&self.db),
            server: Arc::downgrade(&self.server),
            draining_handles: Arc::downgrade(&self.draining_handles),
            pending_resync_apps: Arc::downgrade(&self.pending_resync_apps),
            app_handle: Arc::downgrade(&self.app_handle),
            app_state: Arc::downgrade(&self.app_state),
            switch_locks: self.switch_locks.clone(),
        };
        Some(HeadlessAppStateHandle::new(weak_state, weak_proxy))
    }

    /// 设置 AppHandle（在应用初始化时调用）
    pub fn set_app_handle(&self, handle: tauri::AppHandle) {
        futures::executor::block_on(async {
            *self.app_handle.write().await = Some(handle);
        });
    }

    pub(crate) async fn lock_switch_for_app(
        &self,
        app_type: &str,
    ) -> tokio::sync::OwnedMutexGuard<()> {
        self.switch_locks.lock_for_app(app_type).await
    }

    /// 启动代理服务器。成功、失败都让托盘比对一次（图标圆点、问题区、「退出」的后果跟着变）。
    pub async fn start(&self) -> Result<ProxyServerInfo, String> {
        let result = self.start_server().await;
        self.notify_tray().await;
        result
    }

    /// 停止代理服务器。同 [`Self::start`]，结束后让托盘比对一次。
    pub async fn stop(&self) -> Result<(), String> {
        let result = self.stop_server().await;
        self.notify_tray().await;
        result
    }

    /// 托盘在后台线程比对、变了才重建，这里不等它。
    async fn notify_tray(&self) {
        if let Some(handle) = self.app_handle.read().await.as_ref() {
            crate::tray::schedule_tray_status_check(handle);
        }
    }

    async fn start_server(&self) -> Result<ProxyServerInfo, String> {
        // 1. 启动时自动设置 proxy_enabled = true
        let mut global_config = self
            .db
            .get_global_proxy_config()
            .await
            .map_err(|e| format!("获取全局代理配置失败: {e}"))?;

        if !global_config.proxy_enabled {
            global_config.proxy_enabled = true;
            self.db
                .update_global_proxy_config(global_config.clone())
                .await
                .map_err(|e| format!("更新代理总开关失败: {e}"))?;
        }

        // 2. 获取配置
        let config = self
            .db
            .get_listen_config()
            .await
            .map_err(|e| format!("获取代理配置失败: {e}"))?;

        // 3. 持写锁防并发 start() 竞态；若已在运行则直接返回当前状态
        let mut server_guard = self.server.write().await;
        if let Some(server) = server_guard.as_ref() {
            let status = server.get_status().await;
            return Ok(ProxyServerInfo {
                address: status.address,
                port: status.port,
                // 无法精确取回首次启动时间，返回当前时间用于 UI 展示即可
                started_at: chrono::Utc::now().to_rfc3339(),
            });
        }

        // 4. 创建并启动服务器
        let app_handle = self.app_handle.read().await.clone();
        let server = ProxyServer::new_with_failover_state(
            config.clone(),
            self.db.clone(),
            app_handle,
            self.headless_app_state_handle(),
        );
        let info = server.start().await.map_err(|e| e.to_string())?;
        if let Err(e) = self
            .persist_ephemeral_listen_port_if_needed(&config, info.port)
            .await
        {
            let _ = server.stop().await;
            return Err(e);
        }

        // 5. 保存服务器实例
        *server_guard = Some(server);
        drop(server_guard);

        // 非阻塞预热活跃 LuchiKey 上游 TLS + HTTP/2 连接池（HEAD /health，3s 超时）
        self.spawn_luchikey_prewarm();

        log::info!("代理服务器已启动: {}:{}", info.address, info.port);
        Ok(info)
    }

    /// 异步预热当前激活的 LuchiKey 网关主机（仅 `https://*.{luchi.cc,luchikey.cn,luchikey.com}`
    /// 的只读 `HEAD /health`），永不阻塞启动或触发任何计费请求。
    fn spawn_luchikey_prewarm(&self) {
        let db = self.db.clone();
        let Ok(handle) = tokio::runtime::Handle::try_current() else {
            return;
        };
        handle.spawn(async move {
            let urls = db
                .run_blocking(|db| {
                    let mut urls = Vec::new();
                    for app in [
                        AppType::Codex,
                        AppType::Claude,
                        AppType::Gemini,
                        AppType::Agy,
                    ] {
                        let Ok(Some(provider)) = crate::mode::current::provider_in_use(db, &app)
                        else {
                            continue;
                        };
                        if let Some(adapter) = crate::proxy::providers::get_adapter(&app) {
                            if let Ok(base_url) = adapter.extract_base_url(&provider) {
                                urls.push(base_url);
                            }
                        }
                    }
                    Ok(urls)
                })
                .await
                .unwrap_or_default();
            for url in urls {
                crate::proxy::http_client::prewarm_luchikey_origin_url(&url);
            }
        });
    }

    async fn persist_ephemeral_listen_port_if_needed(
        &self,
        config: &ProxyConfig,
        actual_port: u16,
    ) -> Result<(), String> {
        if config.listen_port != 0 {
            return Ok(());
        }

        // 端口是全局字段，不能通过旧接口回写各应用独立的重试和超时配置。
        let mut resolved_config = self
            .db
            .get_global_proxy_config()
            .await
            .map_err(|e| format!("获取全局代理配置失败: {e}"))?;
        resolved_config.listen_port = actual_port;
        self.db
            .update_global_proxy_config(resolved_config)
            .await
            .map_err(|e| format!("保存动态代理端口失败: {e}"))
    }

    /// 各应用是否处于代理模式（读设备本地的模式状态，不读会随云同步的
    /// `proxy_config.enabled`）。
    pub async fn get_takeover_status(&self) -> Result<ProxyTakeoverStatus, String> {
        let [claude, codex, gemini, grokbuild, claude_desktop, agy] =
            crate::mode::current::proxy_flags([
                AppType::Claude,
                AppType::Codex,
                AppType::Gemini,
                AppType::GrokBuild,
                AppType::ClaudeDesktop,
                AppType::Agy,
            ]);
        Ok(ProxyTakeoverStatus {
            claude,
            codex,
            gemini,
            grokbuild,
            claude_desktop,
            agy,
        })
    }

    /// 把代理的上游指向 `provider`（状态面板里的「使用中」）。
    pub(crate) async fn set_active_target(&self, app_type: &AppType, provider: &Provider) {
        if let Some(server) = self.server.read().await.as_ref() {
            server
                .set_active_target(app_type.as_str(), &provider.id, &provider.name)
                .await;
        }
        if let Some(adapter) = crate::proxy::providers::get_adapter(app_type) {
            if let Ok(base_url) = adapter.extract_base_url(provider) {
                crate::proxy::http_client::prewarm_luchikey_origin_url(&base_url);
            }
        }
    }

    pub(crate) async fn emit(&self, event: &str, payload: Value) {
        if let Some(handle) = self.app_handle.read().await.as_ref() {
            if let Err(error) = handle.emit(event, payload) {
                log::warn!("发送事件 {event} 失败: {error}");
            }
        }
    }

    async fn stop_server(&self) -> Result<(), String> {
        if let Some(server) = self.server.write().await.take() {
            server
                .stop()
                .await
                .map_err(|e| format!("停止代理服务器失败: {e}"))?;

            // 停止时设置 proxy_enabled = false
            let mut global_config = self
                .db
                .get_global_proxy_config()
                .await
                .map_err(|e| format!("获取全局代理配置失败: {e}"))?;

            if global_config.proxy_enabled {
                global_config.proxy_enabled = false;
                if let Err(e) = self.db.update_global_proxy_config(global_config).await {
                    log::warn!("更新代理总开关失败: {e}");
                }
            }

            self.pending_resync_apps.write().await.clear();
            self.draining_handles
                .write()
                .await
                .retain(|handle| !handle.is_finished());

            log::info!("代理服务器已停止");
            Ok(())
        } else {
            Err("代理服务器未运行".to_string())
        }
    }

    /// 构造写入 Live 的代理地址（处理 0.0.0.0 / IPv6 等特殊情况）
    pub(crate) async fn build_proxy_urls(&self) -> Result<(String, String), String> {
        let config = self
            .db
            .get_listen_config()
            .await
            .map_err(|e| format!("获取代理配置失败: {e}"))?;

        let mut listen_port = config.listen_port;
        if let Some(server) = self.server.read().await.as_ref() {
            let status = server.get_status().await;
            if status.running {
                listen_port = status.port;
            }
        }
        if listen_port == 0 {
            return Err("代理监听端口为 0，但代理服务器尚未运行，无法生成接管地址".to_string());
        }

        let host = crate::settings::get_proxy_client_host().unwrap_or(config.listen_address);
        let proxy_url = proxy_origin(&host, listen_port);
        let proxy_codex_base_url = format!("{proxy_url}/v1");
        Ok((proxy_url, proxy_codex_base_url))
    }

    /// 客户端文件里有没有接管占位符 `PROXY_MANAGED`（旧版接管的遗留物，或新版接上代理
    /// 时写的契约）。Codex 的官方路由不带占位符，按指向本地代理的地址认。
    pub(crate) fn live_has_proxy_placeholder(&self, app_type: &AppType) -> bool {
        match app_type {
            AppType::Claude => match self.read_claude_live() {
                Ok(config) => Self::is_claude_live_taken_over(&config),
                Err(_) => false,
            },
            AppType::Codex => {
                match self.read_codex_live() {
                    Ok(config) => Self::is_codex_live_taken_over(&config)
                        || config
                            .get("config")
                            .and_then(|v| v.as_str())
                            .is_some_and(|text| {
                                crate::services::provider::codex_direct::routes_official_to_proxy(
                                    &self.db, text,
                                )
                            }),
                    Err(_) => false,
                }
            }
            AppType::Gemini => match self.read_gemini_live() {
                Ok(config) => Self::is_gemini_live_taken_over(&config),
                Err(_) => false,
            },
            AppType::GrokBuild => match self.read_grok_live() {
                Ok(config) => Self::is_grok_live_taken_over(&config),
                Err(_) => false,
            },
            AppType::Agy => Self::read_agy_live().is_some_and(|config| {
                config.pointer("/gateway/apiKey").and_then(Value::as_str)
                    == Some(PROXY_TOKEN_PLACEHOLDER)
            }),
            _ => false,
        }
    }

    /// 一份配置（客户端文件或供应商行）里有没有接管占位符：行里带着它的是旧版接管期间
    /// 被导入的残留，不能照写回 live，否则客户端会一直指着已经不在的本地代理。
    pub(crate) fn config_has_proxy_placeholder(app_type: &AppType, config: &Value) -> bool {
        match app_type {
            AppType::Claude => Self::is_claude_live_taken_over(config),
            AppType::Codex => Self::is_codex_live_taken_over(config),
            AppType::Gemini => Self::is_gemini_live_taken_over(config),
            AppType::GrokBuild => Self::is_grok_live_taken_over(config),
            // agy 的行和 Gemini CLI 同形（`env.GEMINI_API_KEY`）
            AppType::Agy => Self::is_gemini_live_taken_over(config),
            _ => false,
        }
    }

    fn is_claude_live_taken_over(config: &Value) -> bool {
        let env = match config.get("env").and_then(|v| v.as_object()) {
            Some(env) => env,
            None => return false,
        };

        for key in [
            "ANTHROPIC_AUTH_TOKEN",
            "ANTHROPIC_API_KEY",
            "OPENROUTER_API_KEY",
            "OPENAI_API_KEY",
        ] {
            if env.get(key).and_then(|v| v.as_str()) == Some(PROXY_TOKEN_PLACEHOLDER) {
                return true;
            }
        }

        false
    }

    fn codex_live_has_proxy_placeholder(config: &Value) -> bool {
        if config
            .get("auth")
            .and_then(|v| v.as_object())
            .and_then(|auth| auth.get("OPENAI_API_KEY"))
            .and_then(|v| v.as_str())
            == Some(PROXY_TOKEN_PLACEHOLDER)
        {
            return true;
        }

        config
            .get("config")
            .and_then(|v| v.as_str())
            .and_then(crate::codex_config::extract_codex_experimental_bearer_token)
            .as_deref()
            == Some(PROXY_TOKEN_PLACEHOLDER)
    }

    fn is_codex_live_taken_over(config: &Value) -> bool {
        Self::codex_live_has_proxy_placeholder(config)
            || config
                .get("config")
                .and_then(|v| v.as_str())
                .is_some_and(crate::codex_config::codex_config_has_official_proxy_route)
    }

    fn is_gemini_live_taken_over(config: &Value) -> bool {
        let env = match config.get("env").and_then(|v| v.as_object()) {
            Some(env) => env,
            None => return false,
        };
        env.get("GEMINI_API_KEY").and_then(|v| v.as_str()) == Some(PROXY_TOKEN_PLACEHOLDER)
    }

    fn is_grok_live_taken_over(config: &Value) -> bool {
        config
            .get("config")
            .and_then(Value::as_str)
            .is_some_and(|config_toml| {
                crate::grok_config::has_proxy_placeholder(config_toml, PROXY_TOKEN_PLACEHOLDER)
            })
    }

    // ==================== Live 配置读写辅助方法 ====================

    fn read_claude_live(&self) -> Result<Value, String> {
        let path = get_claude_settings_path();
        if !path.exists() {
            return Err("Claude 配置文件不存在".to_string());
        }

        let mut value: Value =
            read_json_file(&path).map_err(|e| format!("读取 Claude 配置失败: {e}"))?;

        if value.is_null() {
            value = json!({});
        }

        if !value.is_object() {
            let kind = match &value {
                Value::Null => "null",
                Value::Bool(_) => "boolean",
                Value::Number(_) => "number",
                Value::String(_) => "string",
                Value::Array(_) => "array",
                Value::Object(_) => "object",
            };
            return Err(format!(
                "Claude 配置文件格式错误：根节点必须是 JSON 对象（当前为 {kind}），路径: {}",
                path.display()
            ));
        }

        Ok(value)
    }

    fn read_codex_live(&self) -> Result<Value, String> {
        crate::codex_config::read_codex_live_settings()
            .map_err(|e| format!("读取 Codex Live 配置失败: {e}"))
    }

    fn read_gemini_live(&self) -> Result<Value, String> {
        use crate::gemini_config::{env_to_json, get_gemini_env_path, read_gemini_env};

        let env_path = get_gemini_env_path();
        if !env_path.exists() {
            return Err("Gemini .env 文件不存在".to_string());
        }

        let env_map = read_gemini_env().map_err(|e| format!("读取 Gemini env 失败: {e}"))?;
        Ok(env_to_json(&env_map))
    }

    /// `~/.gemini/config/config.json`；没有或读不出来都当作没有。
    fn read_agy_live() -> Option<Value> {
        let text = std::fs::read_to_string(crate::agy_config::gateway_config_path()).ok()?;
        serde_json::from_str(&text).ok()
    }

    fn read_grok_live(&self) -> Result<Value, String> {
        crate::grok_config::read_grok_live_settings()
            .map_err(|e| format!("读取 Grok Build 配置失败: {e}"))
    }

    // ==================== 原有方法 ====================

    /// 获取服务器状态
    pub async fn get_status(&self) -> Result<ProxyStatus, String> {
        if let Some(server) = self.server.read().await.as_ref() {
            Ok(server.get_status().await)
        } else {
            // 服务器未运行时返回默认状态
            Ok(ProxyStatus {
                running: false,
                ..Default::default()
            })
        }
    }

    /// 设置页「保存并重启服务」：只写四个全局字段，各应用自己的重试次数和超时不碰。返回代理
    /// 是否因地址或端口变了而重启：重启后调用方要按新地址重写接上代理的客户端
    /// （`mode::controller::resync_route`）。
    pub async fn update_global_config(&self, config: &GlobalProxyConfig) -> Result<bool, String> {
        let previous = self
            .db
            .get_global_proxy_config()
            .await
            .map_err(|e| format!("获取全局代理配置失败: {e}"))?;

        self.db
            .update_global_proxy_config(config.clone())
            .await
            .map_err(|e| format!("保存全局代理配置失败: {e}"))?;

        let require_restart = config.listen_address != previous.listen_address
            || config.listen_port != previous.listen_port;
        self.apply_saved_config(require_restart, previous).await
    }

    /// 让运行中的服务用上刚写进库的配置：地址或端口变了就重启（返回 true），否则实时应用。
    /// 服务没在跑时什么都不做。新地址绑不上就把 `previous` 写回库、按旧地址重新拉起，让
    /// 「保存失败」就是什么都没变：服务停着不管的话，下一次保存会因为没在跑而假成功，
    /// 客户端也还指着旧地址。
    async fn apply_saved_config(
        &self,
        require_restart: bool,
        previous: GlobalProxyConfig,
    ) -> Result<bool, String> {
        let mut server_guard = self.server.write().await;
        if server_guard.is_none() {
            return Ok(false);
        }
        let new_config = self
            .db
            .get_listen_config()
            .await
            .map_err(|e| format!("获取代理配置失败: {e}"))?;

        if !require_restart {
            if let Some(server) = server_guard.as_ref() {
                server.apply_runtime_config(&new_config).await;
                log::info!("代理配置已实时应用，无需重启代理服务器");
            }
            return Ok(false);
        }

        // 双监听优雅切换：先启动新监听，确保新端口立即可用且在途长流不被提前中断。
        // 若新配置与旧配置占用同一端口但换了绑定地址，则退回先停旧监听再启新监听。
        let same_fixed_port_addr_change = new_config.listen_port != 0
            && new_config.listen_port == previous.listen_port
            && new_config.listen_address != previous.listen_address;

        if !same_fixed_port_addr_change {
            match self.start_with(&new_config).await {
                Ok(new_server) => {
                    let old_server = server_guard.replace(new_server);
                    drop(server_guard);
                    if let Some(old_server) = old_server {
                        self.retire_server_gracefully(old_server).await;
                    }
                    log::info!("代理配置已更新，新监听已就绪，旧监听进入后台优雅排空");
                    return Ok(true);
                }
                Err(start_err) => {
                    let error = format!("重启代理服务器失败: {start_err}");
                    log::warn!("{error}，保留原监听并恢复原配置");
                    if let Err(restore_err) = self.db.update_global_proxy_config(previous).await {
                        return Err(format!("{error}；恢复原代理配置失败: {restore_err}"));
                    }
                    return Err(format!("{error}；已保持原配置运行"));
                }
            }
        }

        if let Some(server) = server_guard.take() {
            server
                .stop()
                .await
                .map_err(|e| format!("重启前停止代理服务器失败: {e}"))?;
        }

        let error = match self.start_with(&new_config).await {
            Ok(server) => {
                *server_guard = Some(server);
                log::info!("代理配置已更新，服务器已自动重启应用最新配置");
                return Ok(true);
            }
            Err(error) => format!("重启代理服务器失败: {error}"),
        };

        log::warn!("{error}，恢复原配置并重新启动");
        match self.restore_and_start(previous).await {
            Ok(server) => {
                *server_guard = Some(server);
                Err(format!("{error}；已按原配置重新启动"))
            }
            Err(restore_error) => Err(format!("{error}；恢复原配置也失败: {restore_error}")),
        }
    }

    async fn retire_server_gracefully(&self, server: ProxyServer) {
        if let Some(handle) = server
            .begin_graceful_drain(DEFAULT_GRACEFUL_DRAIN_TIMEOUT)
            .await
        {
            let mut handles = self.draining_handles.write().await;
            handles.retain(|h| !h.is_finished());
            handles.push(handle);
        }
    }

    /// 返回按固定顺序排列、尚待重试回写配置的 CLI 列表。
    pub(crate) async fn pending_resync_apps(&self) -> Vec<AppType> {
        let guard = self.pending_resync_apps.read().await;
        crate::mode::controller::route_mode_apps()
            .filter(|app| guard.contains(app))
            .collect()
    }

    /// 按 CLI 维度更新待回写重试集合：成功的清除，失败的记录。
    pub(crate) async fn update_pending_resync_apps(
        &self,
        succeeded: &[AppType],
        failed: &[AppType],
    ) {
        let mut guard = self.pending_resync_apps.write().await;
        for app in succeeded {
            guard.remove(app);
        }
        for app in failed {
            guard.insert(app.clone());
        }
    }

    /// 清除单个 CLI 的待回写重试标记（如退出代理或手动重连后）。
    pub(crate) async fn clear_pending_resync_app(&self, app: &AppType) {
        self.pending_resync_apps.write().await.remove(app);
    }

    /// 按 `config` 起一个新服务，动态端口回写进库。
    async fn start_with(&self, config: &ProxyConfig) -> Result<ProxyServer, String> {
        let app_handle = self.app_handle.read().await.clone();
        let server = ProxyServer::new_with_failover_state(
            config.clone(),
            self.db.clone(),
            app_handle,
            self.headless_app_state_handle(),
        );
        let info = server.start().await.map_err(|e| e.to_string())?;
        if let Err(e) = self
            .persist_ephemeral_listen_port_if_needed(config, info.port)
            .await
        {
            let _ = server.stop().await;
            return Err(e);
        }
        Ok(server)
    }

    async fn restore_and_start(&self, previous: GlobalProxyConfig) -> Result<ProxyServer, String> {
        self.db
            .update_global_proxy_config(previous)
            .await
            .map_err(|e| format!("恢复原代理配置失败: {e}"))?;
        let config = self
            .db
            .get_listen_config()
            .await
            .map_err(|e| format!("获取代理配置失败: {e}"))?;
        self.start_with(&config).await
    }

    /// 检查服务器是否正在运行
    pub async fn is_running(&self) -> bool {
        self.server.read().await.is_some()
    }

    /// 返回当前在途的本地代理请求总数（HTTP 在途请求数 + WebSocket 在途轮次数；
    /// 空闲 WebSocket 隧道本身不计为在途请求）。
    pub async fn active_request_count(&self) -> u64 {
        let http_active = match self.server.read().await.as_ref() {
            Some(server) => server.get_status().await.active_connections as u64,
            None => 0,
        };
        http_active
            .saturating_sub(crate::proxy::ws::active_ws_tunnels())
            .saturating_add(crate::proxy::ws::active_ws_turns_in_flight())
    }

    /// 轮询等待在途代理请求全部排空（每 200ms 检查一次）：
    /// 在 `max_wait` 内归零返回 `true`，超时仍有在途请求返回 `false`。
    pub async fn wait_for_active_requests_drain(&self, max_wait: Duration) -> bool {
        matches!(
            self.wait_for_active_requests_drain_controlled(max_wait, None, |_| {})
                .await,
            ActiveRequestDrainOutcome::Drained
        )
    }

    /// 可控制、可上报进度的活跃代理请求排空等待：
    /// - 立即检测归零（0ms 返回 `Drained`）；
    /// - 监听 `control_rx` 响应用户取消（`Cancel`）或立即强装（`Force`），无须等下一次轮询；
    /// - 每秒及在途请求数变化时回调 `on_progress` 上报进度。
    pub async fn wait_for_active_requests_drain_controlled<F>(
        &self,
        max_wait: Duration,
        control_rx: Option<tokio::sync::watch::Receiver<Option<ActiveRequestDrainAction>>>,
        on_progress: F,
    ) -> ActiveRequestDrainOutcome
    where
        F: FnMut(UpdateDrainProgress),
    {
        const POLL_INTERVAL: Duration = Duration::from_millis(200);
        wait_for_active_requests_drain_loop(
            max_wait,
            POLL_INTERVAL,
            || self.active_request_count(),
            control_rx,
            on_progress,
        )
        .await
    }

    pub(crate) async fn active_listen_endpoint(&self) -> Option<(String, u16)> {
        let server = self.server.read().await;
        if let Some(server) = server.as_ref() {
            let status = server.get_status().await;
            if status.running && status.port > 0 {
                return Some((status.address, status.port));
            }
        }
        None
    }

    /// 同 [`Self::is_running`]，但不等锁：托盘菜单这种同步路径用。正在启动 / 停止、拿不到锁时
    /// 为 `None`（按「不知道」处理，不报问题）。
    pub fn running_now(&self) -> Option<bool> {
        self.server.try_read().ok().map(|server| server.is_some())
    }

    /// 热更新指定应用的熔断器配置
    pub async fn update_circuit_breaker_config_for_app(
        &self,
        app_type: &AppType,
        config: crate::proxy::CircuitBreakerConfig,
    ) -> Result<(), String> {
        if let Some(server) = self.server.read().await.as_ref() {
            server
                .update_circuit_breaker_config_for_app(app_type, config)
                .await;
            log::info!("已热更新 {app_type} 运行中的熔断器配置");
        } else {
            log::debug!("{app_type} 熔断器配置将在下次代理启动时生效");
        }
        Ok(())
    }

    /// 移出故障转移队列：DB 清掉它的健康状态，运行中的路由也丢掉它的熔断器，
    /// 再加回队列时路由和卡片显示的一样是健康的。
    pub async fn remove_from_failover_queue(
        &self,
        app_type: &AppType,
        provider_id: &str,
    ) -> Result<(), crate::error::AppError> {
        self.db.remove_from_failover_queue(app_type, provider_id)?;
        self.forget_circuit_breakers(app_type, Some(provider_id))
            .await;
        Ok(())
    }

    /// 清掉一个应用的健康状态，DB 和运行中路由的熔断器一起清。
    pub async fn clear_provider_health_for_app(
        &self,
        app_type: &AppType,
    ) -> Result<(), crate::error::AppError> {
        self.db.clear_provider_health_for_app(app_type).await?;
        self.forget_circuit_breakers(app_type, None).await;
        Ok(())
    }

    async fn forget_circuit_breakers(&self, app_type: &AppType, provider_id: Option<&str>) {
        if let Some(server) = self.server.read().await.as_ref() {
            server.forget_circuit_breakers(app_type, provider_id).await;
        }
    }

    #[cfg(test)]
    pub(crate) async fn provider_router(
        &self,
    ) -> Option<Arc<crate::proxy::provider_router::ProviderRouter>> {
        self.server
            .read()
            .await
            .as_ref()
            .map(|server| server.provider_router())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    async fn seed_distinct_app_proxy_configs(db: &Database) -> Vec<Value> {
        let mut configs = Vec::new();
        for (app, retries) in [
            (AppType::Claude, 6),
            (AppType::Codex, 0),
            (AppType::Gemini, 2),
            (AppType::GrokBuild, 3),
        ] {
            let mut config = db.get_proxy_config_for_app(&app).await.unwrap();
            config.enabled = retries % 2 == 0;
            config.auto_failover_enabled = retries % 2 != 0;
            config.max_retries = retries;
            config.streaming_first_byte_timeout = 30 + retries;
            config.streaming_idle_timeout = 90 + retries;
            config.non_streaming_timeout = 300 + retries;
            config.circuit_failure_threshold = 5 + retries;
            configs.push(serde_json::to_value(&config).unwrap());
            db.update_proxy_config_for_app(config).await.unwrap();
        }
        configs
    }

    async fn assert_app_proxy_configs_unchanged(db: &Database, configs: &[Value]) {
        for expected in configs {
            let app: AppType = expected["appType"].as_str().unwrap().parse().unwrap();
            let actual = db.get_proxy_config_for_app(&app).await.unwrap();
            assert_eq!(serde_json::to_value(actual).unwrap(), *expected, "{app}");
        }
    }

    async fn routed(
        router: &crate::proxy::provider_router::ProviderRouter,
        app: &AppType,
    ) -> Vec<String> {
        match router.select_providers(app).await {
            Ok(providers) => providers.into_iter().map(|p| p.id).collect(),
            Err(_) => Vec::new(),
        }
    }

    async fn trip(
        router: &crate::proxy::provider_router::ProviderRouter,
        app: &AppType,
        id: &str,
        threshold: u32,
    ) {
        for _ in 0..threshold {
            router
                .record_result(id, app, false, false, None)
                .await
                .unwrap();
        }
    }

    /// 卡片读 DB 里的健康状态；DB 被清掉后，运行中的路由也必须当这家是健康的。
    #[tokio::test]
    #[serial_test::serial]
    async fn clearing_health_makes_a_tripped_provider_routable_again() {
        let _home = crate::test_support::TempUserHome::new();
        crate::settings::reload_settings().expect("reload settings");
        let db = Arc::new(Database::memory().unwrap());
        let app = AppType::Claude;
        for id in ["a", "b"] {
            db.save_provider(
                &app,
                &Provider::with_id(id.into(), id.into(), json!({}), None),
            )
            .unwrap();
            db.add_to_failover_queue(&app, id).unwrap();
        }
        let mut config = db.get_proxy_config_for_app(&app).await.unwrap();
        config.auto_failover_enabled = true;
        let threshold = config.circuit_failure_threshold;
        db.update_proxy_config_for_app(config).await.unwrap();
        let mut global = db.get_global_proxy_config().await.unwrap();
        global.listen_port = 0;
        db.update_global_proxy_config(global).await.unwrap();

        let service = ProxyService::new(db.clone());
        service.start().await.expect("start proxy");
        let router = service.provider_router().await.expect("running router");
        // 移出队列再加回来：卡片是健康的，路由也要能选到它。
        trip(&router, &app, "b", threshold).await;
        assert_eq!(routed(&router, &app).await, vec!["a"]);
        service.remove_from_failover_queue(&app, "b").await.unwrap();
        db.add_to_failover_queue(&app, "b").unwrap();
        assert_eq!(routed(&router, &app).await, vec!["a", "b"]);

        // 退出路由时整个应用的健康状态清零，熔断器也一起清。
        trip(&router, &app, "a", threshold).await;
        trip(&router, &app, "b", threshold).await;
        assert!(routed(&router, &app).await.is_empty());
        service.clear_provider_health_for_app(&app).await.unwrap();
        assert_eq!(routed(&router, &app).await, vec!["a", "b"]);

        service.stop().await.expect("stop proxy");
    }

    #[tokio::test]
    async fn ephemeral_port_preserves_app_proxy_configs() {
        let db = Arc::new(Database::memory().unwrap());
        let configs = seed_distinct_app_proxy_configs(&db).await;
        let service = ProxyService::new(db.clone());
        let mut config = db.get_listen_config().await.unwrap();
        config.listen_port = 0;
        let mut expected_global = db.get_global_proxy_config().await.unwrap();
        expected_global.listen_port = 23456;

        service
            .persist_ephemeral_listen_port_if_needed(&config, 23456)
            .await
            .unwrap();

        assert_app_proxy_configs_unchanged(&db, &configs).await;
        assert_eq!(
            serde_json::to_value(db.get_global_proxy_config().await.unwrap()).unwrap(),
            serde_json::to_value(expected_global).unwrap()
        );

        config.listen_port = 23456;
        service
            .persist_ephemeral_listen_port_if_needed(&config, 34567)
            .await
            .unwrap();
        assert_eq!(
            db.get_global_proxy_config().await.unwrap().listen_port,
            23456
        );
        assert_app_proxy_configs_unchanged(&db, &configs).await;
    }

    #[tokio::test]
    async fn update_global_config_preserves_app_proxy_configs() {
        let db = Arc::new(Database::memory().unwrap());
        let configs = seed_distinct_app_proxy_configs(&db).await;
        let service = ProxyService::new(db.clone());
        let mut global = db.get_global_proxy_config().await.unwrap();
        global.enable_logging = !global.enable_logging;
        global.listen_port = 23456;

        let restarted = service.update_global_config(&global).await.unwrap();

        assert!(!restarted, "服务没在跑，不该报重启");
        assert_app_proxy_configs_unchanged(&db, &configs).await;
        assert_eq!(
            serde_json::to_value(db.get_global_proxy_config().await.unwrap()).unwrap(),
            serde_json::to_value(global).unwrap()
        );
    }

    /// 新端口绑不上时「保存失败」要等于什么都没变：库里还是旧端口、服务还在旧端口上跑。
    /// 服务停着不管的话，下一次保存会因为「没在跑」直接假成功。
    #[tokio::test]
    async fn failed_restart_restores_previous_config_and_server() {
        let db = Arc::new(Database::memory().unwrap());
        let service = ProxyService::new(db.clone());
        let mut global = db.get_global_proxy_config().await.unwrap();
        global.listen_address = "127.0.0.1".to_string();
        global.listen_port = 0;
        db.update_global_proxy_config(global).await.unwrap();
        let running_port = service.start().await.unwrap().port;
        assert_ne!(running_port, 0);

        // 占住另一个端口，让重启时绑定失败
        let blocker = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let taken_port = blocker.local_addr().unwrap().port();
        let mut attempt = db.get_global_proxy_config().await.unwrap();
        attempt.listen_port = taken_port;

        let error = service
            .update_global_config(&attempt)
            .await
            .expect_err("binding a taken port must fail");
        assert!(error.contains("重启代理服务器失败"), "{error}");

        assert_eq!(
            db.get_global_proxy_config().await.unwrap().listen_port,
            running_port,
            "库里应回到原端口"
        );
        let status = service.get_status().await.unwrap();
        assert!(status.running, "服务应按原配置重新拉起");
        assert_eq!(status.port, running_port);

        // 再保存一次不再假成功：服务在跑，配置没变就实时应用
        let again = db.get_global_proxy_config().await.unwrap();
        assert!(!service.update_global_config(&again).await.unwrap());
        assert!(service.is_running().await);
        service.stop().await.unwrap();
        drop(blocker);
    }

    #[tokio::test]
    async fn pending_resync_tracks_per_cli_and_clears_independently() {
        let db = Arc::new(Database::memory().unwrap());
        let service = ProxyService::new(db);

        assert!(service.pending_resync_apps().await.is_empty());

        // claude 成功、codex 与 gemini 失败
        service
            .update_pending_resync_apps(&[AppType::Claude], &[AppType::Codex, AppType::Gemini])
            .await;
        assert_eq!(
            service.pending_resync_apps().await,
            vec![AppType::Codex, AppType::Gemini]
        );

        // 重试时 codex 修复成功、gemini 仍失败
        service
            .update_pending_resync_apps(&[AppType::Codex], &[AppType::Gemini])
            .await;
        assert_eq!(service.pending_resync_apps().await, vec![AppType::Gemini]);

        // gemini 退出代理或重试成功后清空，不残留脏状态
        service.clear_pending_resync_app(&AppType::Gemini).await;
        assert!(service.pending_resync_apps().await.is_empty());
    }

    /// 切换本地代理端口时采用双监听优雅排空：持续超过 3 秒的在途流必须完整收到结束事件，
    /// 同时新端口立即可处理新请求。
    #[tokio::test]
    #[serial_test::serial]
    async fn port_change_drains_long_inflight_stream_beyond_3s_while_new_port_serves() {
        use axum::{body::Body, routing::post, Router};

        let _home = crate::test_support::TempUserHome::new();
        crate::settings::reload_settings().expect("reload settings");

        // 启动本地慢流上游：立即发首块，3.6 秒后发结束块（超过旧版 3 秒硬截断窗口）
        let (started_tx, started_rx) = tokio::sync::oneshot::channel::<()>();
        let started_tx = Arc::new(tokio::sync::Mutex::new(Some(started_tx)));
        let upstream_app = Router::new().route(
            "/v1/messages",
            post(move || {
                let started_tx = Arc::clone(&started_tx);
                async move {
                    let stream = async_stream::stream! {
                        yield Ok::<bytes::Bytes, std::io::Error>(bytes::Bytes::from_static(b"data: {\"type\":\"start\"}\n\n"));
                        if let Some(tx) = started_tx.lock().await.take() {
                            let _ = tx.send(());
                        }
                        tokio::time::sleep(std::time::Duration::from_millis(3600)).await;
                        yield Ok::<bytes::Bytes, std::io::Error>(bytes::Bytes::from_static(b"data: {\"type\":\"done\"}\n\n"));
                    };
                    axum::response::Response::builder()
                        .status(200)
                        .header("content-type", "text/event-stream")
                        .body(Body::from_stream(stream))
                        .unwrap()
                }
            }),
        );
        let upstream_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let upstream_port = upstream_listener.local_addr().unwrap().port();
        let upstream_handle = tokio::spawn(async move {
            let _ = axum::serve(upstream_listener, upstream_app).await;
        });

        let db = Arc::new(Database::memory().unwrap());
        let provider = Provider::with_id(
            "slow-claude".into(),
            "Slow Claude".into(),
            json!({
                "env": {
                    "ANTHROPIC_BASE_URL": format!("http://127.0.0.1:{upstream_port}"),
                    "ANTHROPIC_AUTH_TOKEN": "test-key"
                }
            }),
            None,
        );
        db.save_provider(&AppType::Claude, &provider).unwrap();
        db.set_current_provider(&AppType::Claude, "slow-claude")
            .unwrap();

        let mut global = db.get_global_proxy_config().await.unwrap();
        global.listen_address = "127.0.0.1".to_string();
        global.listen_port = 0;
        db.update_global_proxy_config(global).await.unwrap();

        let service = ProxyService::new(db.clone());
        let old_port = service.start().await.expect("start proxy").port;

        // 发起一条持续 3.6 秒的流式请求到旧端口
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let old_url = format!("http://127.0.0.1:{old_port}/v1/messages");
        let inflight = tokio::spawn(async move {
            let resp = client
                .post(old_url)
                .header("content-type", "application/json")
                .body(r#"{"model":"claude-3-7-sonnet","stream":true,"messages":[{"role":"user","content":"hi"}]}"#)
                .send()
                .await
                .expect("send streaming request");
            assert_eq!(resp.status(), reqwest::StatusCode::OK);
            resp.text().await.expect("read full stream body")
        });

        // 等上游确实开始推流后，立刻切换到新端口
        tokio::time::timeout(std::time::Duration::from_secs(5), started_rx)
            .await
            .expect("upstream stream started")
            .expect("oneshot recv");

        let mut next = db.get_global_proxy_config().await.unwrap();
        next.listen_port = 0; // 动态分配一个全新的端口
        let restarted = service
            .update_global_config(&next)
            .await
            .expect("switch to new port");
        assert!(restarted, "端口变化必须触发切换");
        let new_port = service.get_status().await.unwrap().port;
        assert_ne!(new_port, old_port);

        // 新端口立即可用
        let health_client = reqwest::Client::builder().no_proxy().build().unwrap();
        let health_resp = health_client
            .get(format!("http://127.0.0.1:{new_port}/health"))
            .send()
            .await
            .expect("new port health");
        assert_eq!(health_resp.status(), reqwest::StatusCode::OK);

        // 旧端口上持续 3.6 秒的长流必须完整收到结束事件，不被 3 秒硬截断
        let body = tokio::time::timeout(std::time::Duration::from_secs(10), inflight)
            .await
            .expect("inflight stream finished in time")
            .expect("join inflight");
        assert!(
            body.contains("\"type\":\"start\""),
            "missing start event: {body}"
        );
        assert!(
            body.contains("\"type\":\"done\""),
            "long stream was truncated before done event: {body}"
        );

        service.stop().await.unwrap();
        upstream_handle.abort();
    }

    #[tokio::test]
    #[serial_test::serial]
    async fn wait_for_active_requests_drain_observes_inflight_requests_and_timeout() {
        use axum::{body::Body, routing::post, Router};

        let _home = crate::test_support::TempUserHome::new();
        crate::settings::reload_settings().expect("reload settings");

        let db = Arc::new(Database::memory().unwrap());
        let service = ProxyService::new(db.clone());
        // 未启动且无在途请求时立即返回 true
        assert_eq!(service.active_request_count().await, 0);
        assert!(
            service
                .wait_for_active_requests_drain(Duration::from_millis(50))
                .await
        );

        let (started_tx, started_rx) = tokio::sync::oneshot::channel::<()>();
        let (release_tx, release_rx) = tokio::sync::oneshot::channel::<()>();
        let started_tx = Arc::new(tokio::sync::Mutex::new(Some(started_tx)));
        let release_rx = Arc::new(tokio::sync::Mutex::new(Some(release_rx)));
        let upstream_app = Router::new().route(
            "/v1/messages",
            post(move || {
                let started_tx = Arc::clone(&started_tx);
                let release_rx = Arc::clone(&release_rx);
                async move {
                    let stream = async_stream::stream! {
                        yield Ok::<bytes::Bytes, std::io::Error>(bytes::Bytes::from_static(b"data: {\"type\":\"start\"}\n\n"));
                        if let Some(tx) = started_tx.lock().await.take() {
                            let _ = tx.send(());
                        }
                        if let Some(rx) = release_rx.lock().await.take() {
                            let _ = rx.await;
                        }
                        yield Ok::<bytes::Bytes, std::io::Error>(bytes::Bytes::from_static(b"data: {\"type\":\"done\"}\n\n"));
                    };
                    axum::response::Response::builder()
                        .status(200)
                        .header("content-type", "text/event-stream")
                        .body(Body::from_stream(stream))
                        .unwrap()
                }
            }),
        );
        let upstream_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let upstream_port = upstream_listener.local_addr().unwrap().port();
        let upstream_handle = tokio::spawn(async move {
            let _ = axum::serve(upstream_listener, upstream_app).await;
        });

        let provider = Provider::with_id(
            "drain-claude".into(),
            "Drain Claude".into(),
            json!({
                "env": {
                    "ANTHROPIC_BASE_URL": format!("http://127.0.0.1:{upstream_port}"),
                    "ANTHROPIC_AUTH_TOKEN": "test-key"
                }
            }),
            None,
        );
        db.save_provider(&AppType::Claude, &provider).unwrap();
        db.set_current_provider(&AppType::Claude, "drain-claude")
            .unwrap();

        let mut global = db.get_global_proxy_config().await.unwrap();
        global.listen_address = "127.0.0.1".to_string();
        global.listen_port = 0;
        db.update_global_proxy_config(global).await.unwrap();

        let port = service.start().await.expect("start proxy").port;
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let url = format!("http://127.0.0.1:{port}/v1/messages");
        let inflight = tokio::spawn(async move {
            let resp = client
                .post(url)
                .header("content-type", "application/json")
                .body(r#"{"model":"claude-3-7-sonnet","stream":true,"messages":[{"role":"user","content":"hi"}]}"#)
                .send()
                .await
                .expect("send streaming request");
            assert_eq!(resp.status(), reqwest::StatusCode::OK);
            resp.text().await.expect("read body")
        });

        tokio::time::timeout(Duration::from_secs(5), started_rx)
            .await
            .expect("stream started")
            .expect("oneshot recv");

        assert!(
            service.active_request_count().await >= 1,
            "inflight HTTP stream must be reflected in active_request_count"
        );
        // 短超时应返回 false（不强切在途流）
        assert!(
            !service
                .wait_for_active_requests_drain(Duration::from_millis(120))
                .await
        );

        // 放行上游响应后应在上限内顺利排空并返回 true
        let _ = release_tx.send(());
        assert!(
            service
                .wait_for_active_requests_drain(Duration::from_secs(5))
                .await
        );
        let body = inflight.await.expect("join inflight");
        assert!(body.contains("\"type\":\"done\""));
        assert_eq!(service.active_request_count().await, 0);

        service.stop().await.unwrap();
        upstream_handle.abort();
    }

    #[tokio::test]
    #[serial_test::serial]
    async fn active_request_count_excludes_idle_ws_tunnels_and_avoids_double_counting_turns() {
        use axum::{body::Body, routing::post, Router};
        use futures::{SinkExt, StreamExt};
        use tokio_tungstenite::tungstenite::Message as TsMessage;

        let _home = crate::test_support::TempUserHome::new();
        crate::settings::reload_settings().expect("reload settings");

        let db = Arc::new(Database::memory().unwrap());
        let service = ProxyService::new(db.clone());

        // 1. Mock upstream HTTP SSE server (controlled release for concurrent HTTP + WS cases).
        let (http_started_tx, http_started_rx) = tokio::sync::oneshot::channel::<()>();
        let (http_release_tx, http_release_rx) = tokio::sync::oneshot::channel::<()>();
        let http_started_tx = Arc::new(tokio::sync::Mutex::new(Some(http_started_tx)));
        let http_release_rx = Arc::new(tokio::sync::Mutex::new(Some(http_release_rx)));
        let http_upstream_app = Router::new().route(
            "/v1/messages",
            post(move || {
                let started_tx = Arc::clone(&http_started_tx);
                let release_rx = Arc::clone(&http_release_rx);
                async move {
                    let stream = async_stream::stream! {
                        yield Ok::<bytes::Bytes, std::io::Error>(bytes::Bytes::from_static(b"data: {\"type\":\"start\"}\n\n"));
                        if let Some(tx) = started_tx.lock().await.take() {
                            let _ = tx.send(());
                        }
                        if let Some(rx) = release_rx.lock().await.take() {
                            let _ = rx.await;
                        }
                        yield Ok::<bytes::Bytes, std::io::Error>(bytes::Bytes::from_static(b"data: {\"type\":\"done\"}\n\n"));
                    };
                    axum::response::Response::builder()
                        .status(200)
                        .header("content-type", "text/event-stream")
                        .body(Body::from_stream(stream))
                        .unwrap()
                }
            }),
        );
        let http_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let http_port = http_listener.local_addr().unwrap().port();
        let http_upstream_handle = tokio::spawn(async move {
            let _ = axum::serve(http_listener, http_upstream_app).await;
        });

        // 2. Mock upstream Codex Responses WS server (holds each turn open until signaled).
        let (ws_finish_tx, mut ws_finish_rx) = tokio::sync::mpsc::unbounded_channel::<()>();
        let ws_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let ws_port = ws_listener.local_addr().unwrap().port();
        let ws_upstream_handle = tokio::spawn(async move {
            let (stream, _) = ws_listener.accept().await.unwrap();
            let mut ws = tokio_tungstenite::accept_async(stream).await.unwrap();
            loop {
                tokio::select! {
                    frame = ws.next() => match frame {
                        Some(Ok(TsMessage::Text(text))) if text.contains("\"response.create\"") => {
                            let _ = ws
                                .send(TsMessage::Text(r#"{"type":"response.created"}"#.into()))
                                .await;
                        }
                        Some(Ok(TsMessage::Close(_))) | None => break,
                        _ => {}
                    },
                    Some(()) = ws_finish_rx.recv() => {
                        let _ = ws
                            .send(TsMessage::Text(
                                r#"{"type":"response.completed","response":{"id":"resp_ws_1"}}"#.into(),
                            ))
                            .await;
                    }
                }
            }
        });

        let claude_provider = Provider::with_id(
            "ws-s1-claude".into(),
            "WS S1 Claude".into(),
            json!({
                "env": {
                    "ANTHROPIC_BASE_URL": format!("http://127.0.0.1:{http_port}"),
                    "ANTHROPIC_AUTH_TOKEN": "test-key"
                }
            }),
            None,
        );
        db.save_provider(&AppType::Claude, &claude_provider)
            .unwrap();
        db.set_current_provider(&AppType::Claude, "ws-s1-claude")
            .unwrap();

        let codex_provider = Provider::with_id(
            "ws-s1-codex".into(),
            "WS S1 Codex".into(),
            json!({
                "auth": { "OPENAI_API_KEY": "sk-test" },
                "supports_websockets": true,
                "config": format!(
                    "model_provider = \"custom\"\n\n[model_providers.custom]\nbase_url = \"http://127.0.0.1:{ws_port}/v1\"\nwire_api = \"responses\"\nsupports_websockets = true\n"
                )
            }),
            None,
        );
        db.save_provider(&AppType::Codex, &codex_provider).unwrap();
        db.set_current_provider(&AppType::Codex, "ws-s1-codex")
            .unwrap();

        let mut global = db.get_global_proxy_config().await.unwrap();
        global.listen_address = "127.0.0.1".to_string();
        global.listen_port = 0;
        db.update_global_proxy_config(global).await.unwrap();

        let proxy_port = service.start().await.expect("start proxy").port;

        // Open an idle Codex WS tunnel through the local proxy.
        let (mut ws_client, _) =
            tokio_tungstenite::connect_async(format!("ws://127.0.0.1:{proxy_port}/v1/responses"))
                .await
                .expect("connect WS tunnel through proxy");

        // Wait briefly until proxy has registered the tunnel.
        for _ in 0..40 {
            if crate::proxy::ws::active_ws_tunnels() >= 1 {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        assert_eq!(
            crate::proxy::ws::active_ws_tunnels(),
            1,
            "open WS tunnel must be tracked in ACTIVE_WS_TUNNELS"
        );

        // Case 1: Idle WS tunnel -> active_request_count == 0 and drain returns true immediately.
        assert_eq!(
            service.active_request_count().await,
            0,
            "idle WS tunnel must not inflate active_request_count"
        );
        let drain_start = std::time::Instant::now();
        assert!(
            service
                .wait_for_active_requests_drain(Duration::from_millis(500))
                .await,
            "wait_for_active_requests_drain must return true immediately for idle WS tunnel"
        );
        assert!(
            drain_start.elapsed() < Duration::from_millis(150),
            "idle WS tunnel drain took too long: {:?}",
            drain_start.elapsed()
        );

        // Case 2: Active WS turn -> active_request_count == 1 (NOT 2).
        ws_client
            .send(TsMessage::Text(
                r#"{"type":"response.create","model":"gpt-5.4"}"#.into(),
            ))
            .await
            .unwrap();
        let created = tokio::time::timeout(Duration::from_secs(3), ws_client.next())
            .await
            .expect("created frame")
            .expect("ws open")
            .expect("ws ok");
        assert_eq!(
            created,
            TsMessage::Text(r#"{"type":"response.created"}"#.into())
        );
        assert_eq!(
            service.active_request_count().await,
            1,
            "single in-flight WS turn must count as 1, not 2"
        );

        // Finish WS turn -> returns to 0 while tunnel remains open & idle.
        ws_finish_tx.send(()).unwrap();
        let done = tokio::time::timeout(Duration::from_secs(3), ws_client.next())
            .await
            .expect("completed frame")
            .expect("ws open")
            .expect("ws ok");
        assert!(matches!(done, TsMessage::Text(ref t) if t.contains("response.completed")));
        for _ in 0..40 {
            if service.active_request_count().await == 0 {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        assert_eq!(
            service.active_request_count().await,
            0,
            "completed WS turn must drop active_request_count back to 0"
        );

        // Case 3: 1 in-flight HTTP request + 1 idle WS tunnel -> active_request_count == 1.
        let http_client = reqwest::Client::builder().no_proxy().build().unwrap();
        let http_url = format!("http://127.0.0.1:{proxy_port}/v1/messages");
        let http_inflight = tokio::spawn(async move {
            let resp = http_client
                .post(http_url)
                .header("content-type", "application/json")
                .body(r#"{"model":"claude-3-7-sonnet","stream":true,"messages":[{"role":"user","content":"hi"}]}"#)
                .send()
                .await
                .expect("send HTTP stream");
            assert_eq!(resp.status(), reqwest::StatusCode::OK);
            resp.text().await.expect("read HTTP stream")
        });
        tokio::time::timeout(Duration::from_secs(5), http_started_rx)
            .await
            .expect("HTTP stream started")
            .expect("oneshot recv");
        assert_eq!(
            service.active_request_count().await,
            1,
            "1 HTTP inflight + 1 idle WS tunnel must equal 1"
        );

        // Case 4: 1 in-flight HTTP request + 1 active WS turn -> active_request_count == 2.
        ws_client
            .send(TsMessage::Text(
                r#"{"type":"response.create","model":"gpt-5.4"}"#.into(),
            ))
            .await
            .unwrap();
        let created2 = tokio::time::timeout(Duration::from_secs(3), ws_client.next())
            .await
            .expect("second created frame")
            .expect("ws open")
            .expect("ws ok");
        assert_eq!(
            created2,
            TsMessage::Text(r#"{"type":"response.created"}"#.into())
        );
        assert_eq!(
            service.active_request_count().await,
            2,
            "1 HTTP inflight + 1 active WS turn must equal 2"
        );

        // Release both and verify clean drain back to 0.
        ws_finish_tx.send(()).unwrap();
        let _ = tokio::time::timeout(Duration::from_secs(3), ws_client.next()).await;
        let _ = http_release_tx.send(());
        assert!(
            service
                .wait_for_active_requests_drain(Duration::from_secs(5))
                .await
        );
        let body = http_inflight.await.expect("join HTTP inflight");
        assert!(body.contains("\"type\":\"done\""));
        assert_eq!(service.active_request_count().await, 0);

        let _ = ws_client.close(None).await;
        service.stop().await.unwrap();
        http_upstream_handle.abort();
        ws_upstream_handle.abort();
    }

    #[tokio::test]
    async fn controlled_drain_responds_immediately_to_cancel_and_force_and_emits_progress() {
        use std::sync::atomic::{AtomicU64, Ordering};

        // 1. Cancel aborts wait immediately and does not wait for timeout.
        let active = Arc::new(AtomicU64::new(3));
        let (tx, rx) = tokio::sync::watch::channel(None);
        let progress_events = Arc::new(std::sync::Mutex::new(Vec::<UpdateDrainProgress>::new()));
        let progress_cb = Arc::clone(&progress_events);
        let active_clone = Arc::clone(&active);

        let started = std::time::Instant::now();
        let waiter = tokio::spawn(async move {
            wait_for_active_requests_drain_loop(
                Duration::from_secs(90),
                Duration::from_millis(200),
                move || {
                    let count = active_clone.load(Ordering::SeqCst);
                    async move { count }
                },
                Some(rx),
                move |p| {
                    progress_cb.lock().unwrap().push(p);
                },
            )
            .await
        });

        tokio::time::sleep(Duration::from_millis(30)).await;
        tx.send(Some(ActiveRequestDrainAction::Cancel)).unwrap();
        let outcome = waiter.await.unwrap();
        assert_eq!(
            outcome,
            ActiveRequestDrainOutcome::Cancelled { remaining: 3 }
        );
        assert!(
            started.elapsed() < Duration::from_secs(2),
            "cancel must wake immediately, elapsed={:?}",
            started.elapsed()
        );
        let recorded = progress_events.lock().unwrap().clone();
        assert!(!recorded.is_empty(), "must emit initial progress snapshot");
        assert_eq!(recorded[0].active_requests, 3);
        assert_eq!(recorded[0].timeout_secs, 90);
        let json = serde_json::to_value(recorded[0]).unwrap();
        assert_eq!(json["activeRequests"], serde_json::json!(3));
        assert_eq!(json["timeoutSecs"], serde_json::json!(90));
        assert!(json["elapsedSecs"].is_u64());

        // 2. Force exits immediately with Forced { remaining }.
        let (tx_force, rx_force) = tokio::sync::watch::channel(None);
        let started_force = std::time::Instant::now();
        let waiter_force = tokio::spawn(async move {
            wait_for_active_requests_drain_loop(
                Duration::from_secs(90),
                Duration::from_millis(200),
                || async { 2 },
                Some(rx_force),
                |_| {},
            )
            .await
        });
        tokio::time::sleep(Duration::from_millis(30)).await;
        tx_force
            .send(Some(ActiveRequestDrainAction::Force))
            .unwrap();
        assert_eq!(
            waiter_force.await.unwrap(),
            ActiveRequestDrainOutcome::Forced { remaining: 2 }
        );
        assert!(started_force.elapsed() < Duration::from_secs(2));

        // 3. Active count drops to 0 -> emits changed count and final 0 snapshot, returns Drained.
        let count_seq = Arc::new(AtomicU64::new(2));
        let count_seq_reader = Arc::clone(&count_seq);
        let seq_events = Arc::new(std::sync::Mutex::new(Vec::<UpdateDrainProgress>::new()));
        let seq_events_cb = Arc::clone(&seq_events);
        let drain_task = tokio::spawn(async move {
            wait_for_active_requests_drain_loop(
                Duration::from_secs(10),
                Duration::from_millis(20),
                move || {
                    let v = count_seq_reader.load(Ordering::SeqCst);
                    async move { v }
                },
                None,
                move |p| {
                    seq_events_cb.lock().unwrap().push(p);
                },
            )
            .await
        });
        tokio::time::sleep(Duration::from_millis(35)).await;
        count_seq.store(1, Ordering::SeqCst);
        tokio::time::sleep(Duration::from_millis(35)).await;
        count_seq.store(0, Ordering::SeqCst);
        assert_eq!(
            drain_task.await.unwrap(),
            ActiveRequestDrainOutcome::Drained
        );
        let counts: Vec<u64> = seq_events
            .lock()
            .unwrap()
            .iter()
            .map(|p| p.active_requests)
            .collect();
        assert_eq!(counts.first().copied(), Some(2));
        assert!(
            counts.contains(&1),
            "expected intermediate change event: {counts:?}"
        );
        assert_eq!(counts.last().copied(), Some(0));

        // 4. Pre-drain signals sent BEFORE entering wait_for_active_requests_drain_loop must never be lost.
        let (tx_pre_cancel, rx_pre_cancel) = tokio::sync::watch::channel(None);
        tx_pre_cancel
            .send(Some(ActiveRequestDrainAction::Cancel))
            .unwrap();
        // Even when active count is already 0, pre-existing Cancel must win over Drained.
        assert_eq!(
            wait_for_active_requests_drain_loop(
                Duration::from_secs(90),
                Duration::from_millis(200),
                || async { 0 },
                Some(rx_pre_cancel),
                |_| {},
            )
            .await,
            ActiveRequestDrainOutcome::Cancelled { remaining: 0 }
        );

        let (tx_pre_force, rx_pre_force) = tokio::sync::watch::channel(None);
        tx_pre_force
            .send(Some(ActiveRequestDrainAction::Force))
            .unwrap();
        let started_pre_force = std::time::Instant::now();
        assert_eq!(
            wait_for_active_requests_drain_loop(
                Duration::from_secs(90),
                Duration::from_millis(200),
                || async { 4 },
                Some(rx_pre_force),
                |_| {},
            )
            .await,
            ActiveRequestDrainOutcome::Forced { remaining: 4 }
        );
        assert!(started_pre_force.elapsed() < Duration::from_millis(100));
    }
}
