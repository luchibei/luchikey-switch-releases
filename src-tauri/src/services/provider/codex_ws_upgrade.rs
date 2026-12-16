//! LuchiKey 版：把直连中转站的老 Codex 配置升级到 WebSocket。
//!
//! v1.0.37 起，新写的配置默认带 `supports_websockets = true`（见 `codex_direct::plan`），本地
//! 路由在启动接上时也会重写；只有一直直连、没再切换过供应商的老用户，`config.toml` 里没有
//! 这一项，还在走 HTTP。
//!
//! 不能直接补上：网络悄悄拦住 WebSocket（不回应也不断开）时，Codex 每开一个会话都要先等
//! 7 次、共约 112 秒才退回 HTTP（0.130、0.167 实测一致）。所以先用这份配置自己的地址和 Key、
//! 按 Codex 自己的选路连一次，收发都通才写，而且只补这一个键；连不通什么都不改。

use std::future::Future;
use std::time::Duration;

use serde::Serialize;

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
use crate::proxy::ws::{provider_supports_native_responses_ws, try_codex_handshake};
use crate::store::AppState;

use super::codex_direct::{off_runtime, read_config_text};

const SUPPORTS_WEBSOCKETS: &str = "supports_websockets";

/// 试连的上限。Codex 自己每次等 15 秒；这里有人在界面上等着，正常网络一两秒内就有结果。
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(10);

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

/// 看 live 里正在用的那张表。`provider` 是直连指针指着的那家。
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
    match table.get(SUPPORTS_WEBSOCKETS) {
        Some(toml::Value::Boolean(true)) => return (CodexWsState::On, None),
        Some(_) => return (CodexWsState::Off, None),
        None => {}
    }
    // 行里写了 `false`、要转换格式等，都在这里挡住：和切换供应商时用的是同一个判断。
    if !provider_supports_native_responses_ws(provider) {
        return NO;
    }
    let Some(api_key) = extract_codex_experimental_bearer_token(live).or_else(|| {
        provider
            .settings_config
            .get("auth")
            .and_then(extract_codex_auth_api_key)
    }) else {
        return NO;
    };
    (
        CodexWsState::Upgradable,
        Some(Target {
            provider_id: provider.id.clone(),
            table_id: table_id.to_string(),
            base_url: base_url.trim().to_string(),
            api_key,
        }),
    )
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
        return Ok(found);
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

async fn upgrade_with<F, Fut>(state: &AppState, handshake: F) -> Result<CodexWsUpgrade, String>
where
    F: FnOnce(String, String) -> Fut,
    Fut: Future<Output = Result<u64, String>>,
{
    let db = state.db.clone();
    let Some((_, Some(target))) = off_runtime(move || direct_state(&db))
        .await
        .and_then(|found| found)
        .map_err(|error| error.to_string())?
    else {
        return Ok(CodexWsUpgrade::Unneeded);
    };

    // 试连要等网络，不拿切换锁：这期间用户照常可以切换供应商。
    let latency_ms = match handshake(target.base_url.clone(), target.api_key.clone()).await {
        Ok(latency_ms) => latency_ms,
        Err(reason) => return Ok(CodexWsUpgrade::Kept { reason }),
    };

    let _guard = lock_settled(state, &AppType::Codex)
        .await
        .map_err(|error| error.to_string())?;
    let db = state.db.clone();
    let written = off_runtime(move || write(&db, &target))
        .await
        .and_then(|written| written)
        .map_err(|error| error.to_string())?;
    Ok(if written {
        CodexWsUpgrade::Upgraded { latency_ms }
    } else {
        CodexWsUpgrade::Unneeded
    })
}

/// 只补 `supports_websockets = true`，其余字节不动。现在的目标和试连的那个不同就不写。
/// 调用方持有切换锁。
fn write(db: &Database, probed: &Target) -> Result<bool, AppError> {
    let write = AppWrite::begin(db, AppType::Codex.as_str())?;
    if !matches!(direct_state(db)?, Some((_, Some(now))) if now == *probed) {
        return Ok(false);
    }
    let patch = TomlPatch {
        // `seed` 只在缺这个键时写：读完到写之间用户自己写了 `false`，也不会被盖掉。
        seed: vec![(
            KeyPath::new(&["model_providers", &probed.table_id, SUPPORTS_WEBSOCKETS]),
            toml_edit::value(true),
        )],
        ..TomlPatch::default()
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
