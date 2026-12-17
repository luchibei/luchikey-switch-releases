//! LuchiKey 版：把直连中转站的老 Codex 配置升级到 WebSocket。
//!
//! v1.0.37 起，新写的配置默认带 `supports_websockets = true`（见 `codex_direct::plan`），本地
//! 路由在启动接上时也会重写；只有一直直连、没再切换过供应商的老用户，`config.toml` 里没有
//! 这一项，还在走 HTTP。
//!
//! 不能直接补上：网络悄悄拦住 WebSocket（不回应也不断开）时，Codex 每开一个会话都要先等
//! 7 次、共约 112 秒才退回 HTTP（0.130、0.167 实测一致）。所以先用这份配置自己的地址和 Key、
//! 按 Codex 自己的选路连一次，收发都通才写，而且只补这一个键；连不通什么都不改。
//!
//! 反过来，新写的配置默认就开着 WebSocket，写的时候并不知道这个网络放不放行。所以每次直连
//! 写入后、以及软件启动后，[`watch`] 在后台用同样的办法核对一次：确实被拦住才去掉这个键，
//! 让 Codex 直接走 HTTP；换到放行的网络后再自己加回来。

use std::future::Future;
use std::sync::OnceLock;
use std::time::Duration;

use serde::Serialize;
use tokio::sync::Notify;

use crate::app_config::AppType;
use crate::codex_config::{
    active_provider_str, extract_codex_auth_api_key, extract_codex_experimental_bearer_token,
    get_codex_config_path,
};
use crate::database::Database;
use crate::error::AppError;
use crate::live::engine::LiveFile;
use crate::live::patch::toml::TomlPatch;
use crate::live::patch::KeyPath;
use crate::mode::controller::{app_mode_view, lock_settled};
use crate::mode::current;
use crate::mode::operation::{AppWrite, FileChange};
use crate::mode::state::{op, PendingTarget};
use crate::provider::Provider;
use crate::proxy::request_compression::is_luchikey_gateway_host;
use crate::proxy::ws::{
    answers_plain_http, provider_supports_native_responses_ws, try_codex_handshake,
    HandshakeFailure,
};
use crate::store::AppState;

use super::codex_direct::{off_runtime, read_config_text};

const SUPPORTS_WEBSOCKETS: &str = "supports_websockets";

/// 试连的上限。Codex 自己每次等 15 秒；这里有人在界面上等着，正常网络一两秒内就有结果。
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(10);

/// 这一项是本模块因为网络拦截去掉的，不是用户没升级：网络放行后自己加回来。
const TURNED_OFF_BY_US: &str = "codex_ws_off_network_filtered";
/// 启动后等网络和 VPN 都起来再核对。
const CHECK_AFTER_START: Duration = Duration::from_secs(20);
/// 连着切几家，只核对最后停下的那家。
const CHECK_AFTER_WRITE: Duration = Duration::from_secs(2);

/// Codex 现在用的这份配置和 WebSocket 的关系。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum CodexWsState {
    /// 不是中转站、走不了 WebSocket，或者读不懂配置：不提示。
    NotApplicable,
    /// 用户自己写了 `supports_websockets = false`：尊重，不提示。
    Off,
    /// 直连中转站的老配置，可以升级。
    Upgradable,
    /// 也能升级，但是本模块因为这个网络拦 WebSocket 才关掉的：留着入口，不主动劝。
    /// 只有 [`state_of`] 会给出，其余判断一律按 `Upgradable`。
    Blocked,
    On,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(
    tag = "status",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum CodexWsUpgrade {
    Upgraded {
        latency_ms: u64,
    },
    /// 试连没通过，配置原样未动。
    Kept {
        reason: String,
    },
    /// 已经不需要升级（试连期间切换了供应商、改了配置等），什么都没写。
    Unneeded,
}

/// 试连和写入针对的那张表。写入前要和试连时的完全一样。含 Key，不派生 `Debug`。
#[derive(Clone, PartialEq, Eq)]
struct Target {
    provider_id: String,
    table_id: String,
    base_url: String,
    api_key: String,
}

/// 看 live 里正在用的那张表。`provider` 是直连指针指着的那家。`Upgradable` 一定带目标；`On` 在
/// 能试连时带目标。
fn inspect(provider: &Provider, live: &str) -> (CodexWsState, Option<Target>) {
    const NO: (CodexWsState, Option<Target>) = (CodexWsState::NotApplicable, None);
    let Ok(doc) = live.parse::<toml::Value>() else {
        return NO;
    };
    let Some(table_id) = doc.get("model_provider").and_then(toml::Value::as_str) else {
        return NO;
    };
    let Some(table) = doc
        .get("model_providers")
        .and_then(|providers| providers.get(table_id))
        .and_then(toml::Value::as_table)
    else {
        return NO;
    };
    if !matches!(
        active_provider_str(&doc, "wire_api"),
        None | Some("responses")
    ) {
        return NO;
    }
    let Some(base_url) = table.get("base_url").and_then(toml::Value::as_str) else {
        return NO;
    };
    let on_gateway = url::Url::parse(base_url.trim()).is_ok_and(|url| {
        url.scheme() == "https" && url.host_str().is_some_and(is_luchikey_gateway_host)
    });
    if !on_gateway {
        return NO;
    }
    let target = extract_codex_experimental_bearer_token(live)
        .or_else(|| {
            provider
                .settings_config
                .get("auth")
                .and_then(extract_codex_auth_api_key)
        })
        .map(|api_key| Target {
            provider_id: provider.id.clone(),
            table_id: table_id.to_string(),
            base_url: base_url.trim().to_string(),
            api_key,
        });
    match table.get(SUPPORTS_WEBSOCKETS) {
        Some(toml::Value::Boolean(true)) => (CodexWsState::On, target),
        Some(_) => (CodexWsState::Off, None),
        // 行里写了 `false`、要转换格式等，都在这里挡住：和切换供应商时用的是同一个判断。
        // 没有 Key 就没法试连，也不提示。
        None if target.is_some() && provider_supports_native_responses_ws(provider) => {
            (CodexWsState::Upgradable, target)
        }
        None => NO,
    }
}

/// 直连模式下的状态和升级目标；不在直连模式时为 `None`。
fn direct_state(db: &Database) -> Result<Option<(CodexWsState, Option<Target>)>, AppError> {
    if current::is_proxy(&AppType::Codex) {
        return Ok(None);
    }
    Ok(Some(match current::direct_provider(db, &AppType::Codex)? {
        Some(provider) => inspect(&provider, &read_config_text()),
        None => (CodexWsState::NotApplicable, None),
    }))
}

/// 首页 Codex 卡片用：要不要显示 WS 标记或升级按钮。读文件和数据库，在阻塞线程里调。
pub fn state_of(state: &AppState) -> Result<CodexWsState, String> {
    if let Some((found, _)) = direct_state(&state.db).map_err(|error| error.to_string())? {
        return Ok(
            if found == CodexWsState::Upgradable && turned_off_by_us(state)? {
                CodexWsState::Blocked
            } else {
                found
            },
        );
    }
    // 本地路由：客户端配置由路由那家决定，条件和 `codex_direct::plan` 写代理表时一致。
    if app_mode_view(state, &AppType::Codex)?.mode != "route" {
        return Ok(CodexWsState::NotApplicable);
    }
    let route =
        current::provider_in_use(&state.db, &AppType::Codex).map_err(|error| error.to_string())?;
    Ok(match route {
        Some(route) if provider_supports_native_responses_ws(&route) => CodexWsState::On,
        _ => CodexWsState::NotApplicable,
    })
}

/// 先试连，通了再写。
pub async fn upgrade(state: &AppState) -> Result<CodexWsUpgrade, String> {
    upgrade_with(state, |base_url, api_key| async move {
        try_codex_handshake(&base_url, &api_key, HANDSHAKE_TIMEOUT).await
    })
    .await
}

async fn read_direct_state(
    state: &AppState,
) -> Result<Option<(CodexWsState, Option<Target>)>, String> {
    let db = state.db.clone();
    off_runtime(move || direct_state(&db))
        .await
        .and_then(|found| found)
        .map_err(|error| error.to_string())
}

async fn upgrade_with<F, Fut>(state: &AppState, handshake: F) -> Result<CodexWsUpgrade, String>
where
    F: FnOnce(String, String) -> Fut,
    Fut: Future<Output = Result<u64, HandshakeFailure>>,
{
    let Some((CodexWsState::Upgradable, Some(target))) = read_direct_state(state).await? else {
        return Ok(CodexWsUpgrade::Unneeded);
    };

    // 试连要等网络，不拿切换锁：这期间用户照常可以切换供应商。
    let latency_ms = match handshake(target.base_url.clone(), target.api_key.clone()).await {
        Ok(latency_ms) => latency_ms,
        Err(failure) => {
            return Ok(CodexWsUpgrade::Kept {
                reason: failure.reason,
            })
        }
    };

    if !write(state, target, true).await? {
        return Ok(CodexWsUpgrade::Unneeded);
    }
    if turned_off_by_us(state)? {
        remember_turned_off(state, false)?;
    }
    Ok(CodexWsUpgrade::Upgraded { latency_ms })
}

fn turned_off_by_us(state: &AppState) -> Result<bool, String> {
    state
        .db
        .get_bool_flag(TURNED_OFF_BY_US)
        .map_err(|error| error.to_string())
}

fn remember_turned_off(state: &AppState, off: bool) -> Result<(), String> {
    state
        .db
        .set_setting(TURNED_OFF_BY_US, if off { "true" } else { "false" })
        .map_err(|error| error.to_string())
}

fn check_requested() -> &'static Notify {
    static REQUESTED: OnceLock<Notify> = OnceLock::new();
    REQUESTED.get_or_init(Notify::new)
}

/// 直连配置刚写完：请 [`watch`] 核对一次。没有人在等（测试、命令行）时什么都不发生。
pub(super) fn request_check() {
    check_requested().notify_one();
}

/// 后台一直跑：启动后核对一次，之后每次直连写入再核对。改了配置就调 `changed`。
pub async fn watch(state: AppState, changed: impl Fn()) {
    tokio::time::sleep(CHECK_AFTER_START).await;
    loop {
        match settle(&state).await {
            Ok(true) => changed(),
            Ok(false) => {}
            Err(error) => log::warn!("核对 Codex WebSocket 失败，配置未动: {error}"),
        }
        check_requested().notified().await;
        tokio::time::sleep(CHECK_AFTER_WRITE).await;
    }
}

async fn settle(state: &AppState) -> Result<bool, String> {
    settle_with(
        state,
        |base_url, api_key| async move {
            try_codex_handshake(&base_url, &api_key, HANDSHAKE_TIMEOUT).await
        },
        |base_url| async move { answers_plain_http(&base_url, HANDSHAKE_TIMEOUT).await },
    )
    .await
}

/// 开着但被网络拦住就去掉；之前是因为被拦去掉的、现在通了就加回来。返回改没改配置。
/// 拒绝连接、Key 不对、断网这些都不算被拦：走 HTTP 一样会遇到，去掉没有好处。
async fn settle_with<F, Fut, G, Got>(
    state: &AppState,
    handshake: F,
    answers_http: G,
) -> Result<bool, String>
where
    F: Fn(String, String) -> Fut,
    Fut: Future<Output = Result<u64, HandshakeFailure>>,
    G: FnOnce(String) -> Got,
    Got: Future<Output = bool>,
{
    let Some((found, Some(target))) = read_direct_state(state).await? else {
        return Ok(false);
    };
    match found {
        CodexWsState::On => {
            // 试两次，再确认同一条路上普通请求有回应：一次丢包、网关正在重启都不算数。
            for _ in 0..2 {
                match handshake(target.base_url.clone(), target.api_key.clone()).await {
                    Err(failure) if failure.filtered => {}
                    _ => return Ok(false),
                }
            }
            if !answers_http(target.base_url.clone()).await {
                return Ok(false);
            }
            let written = write(state, target, false).await?;
            if written {
                remember_turned_off(state, true)?;
                log::warn!("当前网络拦截 WebSocket，Codex 已改为直接走 HTTP");
            }
            Ok(written)
        }
        CodexWsState::Upgradable if turned_off_by_us(state)? => Ok(matches!(
            upgrade_with(state, handshake).await?,
            CodexWsUpgrade::Upgraded { .. }
        )),
        _ => Ok(false),
    }
}

/// 拿切换锁，只加上（`on`）或去掉 `supports_websockets = true` 这一个键，其余字节不动。
/// 现在的状态和目标与试连时不同就不写，返回 `false`。
async fn write(state: &AppState, probed: Target, on: bool) -> Result<bool, String> {
    let _guard = lock_settled(state, &AppType::Codex)
        .await
        .map_err(|error| error.to_string())?;
    let db = state.db.clone();
    off_runtime(move || write_locked(&db, &probed, on))
        .await
        .and_then(|written| written)
        .map_err(|error| error.to_string())
}

fn write_locked(db: &Database, probed: &Target, on: bool) -> Result<bool, AppError> {
    let write = AppWrite::begin(db, AppType::Codex.as_str())?;
    let expected = if on {
        CodexWsState::Upgradable
    } else {
        CodexWsState::On
    };
    if !matches!(
        direct_state(db)?,
        Some((found, Some(now))) if found == expected && now == *probed
    ) {
        return Ok(false);
    }
    let key = KeyPath::new(&["model_providers", &probed.table_id, SUPPORTS_WEBSOCKETS]);
    // `seed` 只在缺这个键时写，`remove_if` 只在值还是 `true` 时删：读完到写之间用户自己写了
    // `false`，两样都不会盖掉。
    let patch = if on {
        TomlPatch {
            seed: vec![(key, toml_edit::value(true))],
            ..TomlPatch::default()
        }
    } else {
        TomlPatch {
            remove_if: vec![(key, vec![toml_edit::Value::from(true)])],
            ..TomlPatch::default()
        }
    };
    write.run(
        op::APPLY,
        &[FileChange {
            file: LiveFile::private(get_codex_config_path()),
            patch: &patch,
        }],
        PendingTarget::default(),
    )?;
    Ok(true)
}

#[cfg(test)]
#[path = "codex_ws_upgrade_tests.rs"]
mod tests;
