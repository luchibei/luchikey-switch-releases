//! LuchiKey 版：中转站账号的命令（实现见 `crate::relay_account`）。
//!
//! 出错时返回结构化的 `RelayError`（`{kind, reason?, status?, retryAfter?, message}`），
//! 前端按 `kind` 给出本地化提示。令牌从不经过这里返回给前端。

use std::sync::Arc;

use tauri::State;

use crate::relay_account::qr::QrMatrix;
use crate::relay_account::types::{
    CaptchaChallenge, CreateKeyInput, DashboardStats, KeyUsage, LoginAgreement, RedeemResult,
    RelayApiKey, RelayGroup, UsageTrend,
};
use crate::relay_account::{
    AccountStatus, CallArgs, LoginInput, LoginOutcome, LogoutOutcome, RelayAccount, RelayError,
};

pub struct RelayAccountState(pub Arc<RelayAccount>);

/// 当前账号状态（第一次调用时恢复上次记住的登录，不联网）
#[tauri::command]
pub async fn relay_account_status(
    state: State<'_, RelayAccountState>,
) -> Result<AccountStatus, RelayError> {
    Ok(state.0.status().await)
}

/// 登录前要勾选同意的协议（和网页版登录页同一份）
#[tauri::command]
pub async fn relay_login_agreement(
    state: State<'_, RelayAccountState>,
) -> Result<LoginAgreement, RelayError> {
    state.0.login_agreement().await
}

/// 换一张登录用的图形验证码
#[tauri::command]
pub async fn relay_auth_captcha(
    state: State<'_, RelayAccountState>,
) -> Result<CaptchaChallenge, RelayError> {
    state.0.captcha().await
}

#[tauri::command]
pub async fn relay_auth_login(
    state: State<'_, RelayAccountState>,
    input: LoginInput,
) -> Result<LoginOutcome, RelayError> {
    state.0.login(input).await
}

#[tauri::command]
pub async fn relay_auth_login_2fa(
    state: State<'_, RelayAccountState>,
    code: String,
) -> Result<LoginOutcome, RelayError> {
    state.0.login_two_factor(&code).await
}

/// 退出登录；已配置给工具的 Key 不受影响
#[tauri::command]
pub async fn relay_auth_logout(
    state: State<'_, RelayAccountState>,
) -> Result<LogoutOutcome, RelayError> {
    Ok(state.0.logout().await)
}

#[tauri::command]
pub async fn relay_dashboard(
    state: State<'_, RelayAccountState>,
) -> Result<DashboardStats, RelayError> {
    state.0.dashboard().await
}

/// 网页控制台里的其他用户操作（签到、充值、订单、改 Key……）：按名字调用白名单里的接口，
/// 参数在 Rust 里检查（见 `relay_account/endpoints.rs`），回网关给的 `data`
#[tauri::command]
pub async fn relay_call(
    state: State<'_, RelayAccountState>,
    endpoint: String,
    args: Option<CallArgs>,
) -> Result<serde_json::Value, RelayError> {
    state.0.call(&endpoint, args.unwrap_or_default()).await
}

/// 付款二维码、两步验证密钥的二维码（本机生成，不联网）
#[tauri::command]
pub fn relay_qr(text: String) -> Result<QrMatrix, RelayError> {
    crate::relay_account::qr::qr_matrix(&text)
}

/// 近几天按天的花费（首页「近 7 天花费」图）
#[tauri::command]
pub async fn relay_usage_trend(
    state: State<'_, RelayAccountState>,
) -> Result<UsageTrend, RelayError> {
    state.0.usage_trend().await
}

#[tauri::command]
pub async fn relay_keys_list(
    state: State<'_, RelayAccountState>,
) -> Result<Vec<RelayApiKey>, RelayError> {
    state.0.keys().await
}

#[tauri::command]
pub async fn relay_keys_usage(
    state: State<'_, RelayAccountState>,
    ids: Vec<i64>,
) -> Result<Vec<KeyUsage>, RelayError> {
    state.0.keys_usage(&ids).await
}

#[tauri::command]
pub async fn relay_groups_list(
    state: State<'_, RelayAccountState>,
) -> Result<Vec<RelayGroup>, RelayError> {
    state.0.groups().await
}

#[tauri::command]
pub async fn relay_key_create(
    state: State<'_, RelayAccountState>,
    input: CreateKeyInput,
) -> Result<RelayApiKey, RelayError> {
    state.0.create_key(&input).await
}

#[tauri::command]
pub async fn relay_key_delete(
    state: State<'_, RelayAccountState>,
    id: i64,
) -> Result<(), RelayError> {
    state.0.delete_key(id).await
}

#[tauri::command]
pub async fn relay_redeem(
    state: State<'_, RelayAccountState>,
    code: String,
) -> Result<RedeemResult, RelayError> {
    state.0.redeem(&code).await
}

/// 导出的 CSV 最多多少字节（约 30 万行用量明细）
const MAX_CSV_BYTES: usize = 64 * 1024 * 1024;
/// 默认文件名最长多少字
const MAX_CSV_NAME_CHARS: usize = 80;

/// 保存对话框里的默认文件名：只留字母、数字、`-`、`_`、`.`，不以 `.` 开头，结尾是 `.csv`
fn csv_file_name(name: &str) -> String {
    let kept: String = name
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
        .collect();
    let trimmed = kept.trim_start_matches('.');
    let stem = trimmed
        .strip_suffix(".csv")
        .or_else(|| trimmed.strip_suffix(".CSV"))
        .unwrap_or(trimmed);
    let stem: String = stem.chars().take(MAX_CSV_NAME_CHARS - 4).collect();
    if stem.is_empty() {
        "usage.csv".to_string()
    } else {
        format!("{stem}.csv")
    }
}

/// 用量明细导出成 CSV：由后端弹出保存对话框并写入，路径只能是用户在对话框里选的。
/// 用户取消时返回 `None`，否则返回保存的路径。
#[tauri::command]
pub async fn relay_save_csv<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    default_name: String,
    content: String,
) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;

    if content.len() > MAX_CSV_BYTES {
        return Err("导出的内容太大".to_string());
    }
    let file_name = csv_file_name(&default_name);
    let picked = tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .add_filter("CSV", &["csv"])
            .set_file_name(&file_name)
            .blocking_save_file()
    })
    .await
    .map_err(|e| format!("打开保存对话框失败: {e}"))?;

    let Some(picked) = picked else {
        return Ok(None);
    };
    let path = picked
        .into_path()
        .map_err(|e| format!("无效的保存路径: {e}"))?;
    crate::config::write_text_file(&path, &content).map_err(|e| e.to_string())?;
    Ok(Some(path.to_string_lossy().into_owned()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn csv_file_names_are_plain_and_end_in_csv() {
        assert_eq!(
            csv_file_name("usage_2026-11-18_to_2026-11-24.csv"),
            "usage_2026-11-18_to_2026-11-24.csv"
        );
        assert_eq!(csv_file_name("usage_today"), "usage_today.csv");
        assert_eq!(csv_file_name("../../etc/passwd"), "etcpasswd.csv");
        assert_eq!(csv_file_name(r"C:\Windows\x.CSV"), "CWindowsx.csv");
        assert_eq!(csv_file_name("..."), "usage.csv");
        assert_eq!(csv_file_name("用量"), "usage.csv");
        assert_eq!(csv_file_name(&"a".repeat(200)).len(), MAX_CSV_NAME_CHARS);
    }
}
