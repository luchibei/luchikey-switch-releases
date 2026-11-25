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
