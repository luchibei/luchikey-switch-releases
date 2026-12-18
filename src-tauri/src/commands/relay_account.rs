//! LuchiKey 版：中转站账号的命令（实现见 `crate::relay_account`）。
//!
//! 出错时返回结构化的 `RelayError`（`{kind, reason?, status?, retryAfter?, message}`），
//! 前端按 `kind` 给出本地化提示。令牌从不经过这里返回给前端。

use std::sync::Arc;

use tauri::State;

use crate::relay_account::qr::QrMatrix;
use crate::relay_account::types::{
    CaptchaChallenge, CreateKeyInput, DashboardStats, KeyTestResult, KeyUsage, LoginAgreement,
    RedeemResult, RelayApiKey, RelayGroup, UsageTrend,
};
use crate::relay_account::{
    AccountStatus, BindEmailInput, BrowserAuthMode, CallArgs, ChangePasswordInput, LoginInput,
    LoginOutcome, LogoutOutcome, McpConsentDecideInput, McpConsentOutcome, McpConsentPreview,
    RegisterInput, RelayAccount, RelayError, ResetPasswordInput, SignedOutOutcome,
    StudioOpenOutcome, StudioTarget,
};

pub struct RelayAccountState(pub Result<Arc<RelayAccount>, RelayError>);

impl RelayAccountState {
    fn account(&self) -> Result<&Arc<RelayAccount>, RelayError> {
        self.0.as_ref().map_err(Clone::clone)
    }

    pub(crate) fn effective_origin_opt(&self) -> Option<String> {
        self.0
            .as_ref()
            .ok()
            .map(|account| account.effective_origin().to_string())
    }

    #[allow(dead_code)]
    pub(crate) fn reset_fallback(&self) {
        if let Ok(account) = &self.0 {
            account.reset_fallback();
        }
    }
}

/// 当前账号状态（第一次调用时恢复上次记住的登录，不联网）
#[tauri::command]
pub async fn relay_account_status(
    state: State<'_, RelayAccountState>,
) -> Result<AccountStatus, RelayError> {
    state.account()?.status_result().await
}

/// 手动切换或重置中转站网关域名端点（`origin = None` 恢复自动选优）
#[tauri::command]
pub async fn relay_set_preferred_origin(
    state: State<'_, RelayAccountState>,
    origin: Option<String>,
) -> Result<AccountStatus, RelayError> {
    let account = state.account()?;
    let applied = account.set_preferred_origin(origin.as_deref())?;
    let normalized = origin
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|_| applied.clone());

    let mut current_settings = crate::settings::get_settings();
    current_settings.relay_preferred_origin = normalized.clone();
    if let Err(err) = crate::settings::update_settings(current_settings) {
        log::warn!("failed to persist relay_preferred_origin: {err}");
    }

    crate::proxy::forwarder::global_luchikey_domain_health()
        .apply_preferred_origin(normalized.as_deref());

    if normalized.is_none() {
        account.ensure_preferred_origin().await;
    }

    account.status_result().await
}

/// 登录前要勾选同意的协议（和网页版登录页同一份）
#[tauri::command]
pub async fn relay_login_agreement(
    state: State<'_, RelayAccountState>,
) -> Result<LoginAgreement, RelayError> {
    state.account()?.login_agreement().await
}

/// 换一张登录用的图形验证码
#[tauri::command]
pub async fn relay_auth_captcha(
    state: State<'_, RelayAccountState>,
) -> Result<CaptchaChallenge, RelayError> {
    state.account()?.captcha().await
}

#[tauri::command]
pub async fn relay_auth_login(
    state: State<'_, RelayAccountState>,
    input: LoginInput,
) -> Result<LoginOutcome, RelayError> {
    state.account()?.login(input).await
}

#[tauri::command]
pub async fn relay_auth_login_2fa(
    state: State<'_, RelayAccountState>,
    code: String,
) -> Result<LoginOutcome, RelayError> {
    state.account()?.login_two_factor(&code).await
}

/// 退出登录；已配置给工具的 Key 不受影响
#[tauri::command]
pub async fn relay_auth_logout(
    state: State<'_, RelayAccountState>,
) -> Result<LogoutOutcome, RelayError> {
    Ok(state.account()?.logout().await)
}

/// 通过系统浏览器完成 OAuth / Passkey / 外部人机验证登录，回调换取令牌并写入凭据库
#[tauri::command]
pub async fn relay_browser_auth_start(
    app: tauri::AppHandle,
    state: State<'_, RelayAccountState>,
    mode: BrowserAuthMode,
    provider: Option<String>,
) -> Result<AccountStatus, RelayError> {
    let result = state
        .account()?
        .login_via_browser(&app, mode, provider.as_deref())
        .await;
    if result.is_ok() {
        use tauri::Manager;
        if let Some(window) = app.get_webview_window("main") {
            crate::tray::reveal_main_window(&window, "browser_auth");
        }
    }
    result
}

/// 取消当前等待中的浏览器登录流程
#[tauri::command]
pub fn relay_browser_auth_cancel() -> Result<(), RelayError> {
    let _ = crate::relay_account::cancel_browser_auth();
    Ok(())
}

#[tauri::command]
pub async fn relay_dashboard(
    state: State<'_, RelayAccountState>,
) -> Result<DashboardStats, RelayError> {
    state.account()?.dashboard().await
}

/// 网页控制台里的其他用户操作（签到、充值、订单、改 Key……）：按名字调用白名单里的接口，
/// 参数在 Rust 里检查（见 `relay_account/endpoints.rs`），回网关给的 `data`
#[tauri::command]
pub async fn relay_call(
    state: State<'_, RelayAccountState>,
    endpoint: String,
    args: Option<CallArgs>,
) -> Result<serde_json::Value, RelayError> {
    state
        .account()?
        .call(&endpoint, args.unwrap_or_default())
        .await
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
    state.account()?.usage_trend().await
}

#[tauri::command]
pub async fn relay_keys_list(
    state: State<'_, RelayAccountState>,
) -> Result<Vec<RelayApiKey>, RelayError> {
    state.account()?.keys().await
}

#[tauri::command]
pub async fn relay_keys_usage(
    state: State<'_, RelayAccountState>,
    ids: Vec<i64>,
) -> Result<Vec<KeyUsage>, RelayError> {
    state.account()?.keys_usage(&ids).await
}

#[tauri::command]
pub async fn relay_groups_list(
    state: State<'_, RelayAccountState>,
) -> Result<Vec<RelayGroup>, RelayError> {
    state.account()?.groups().await
}

#[tauri::command]
pub async fn relay_key_create(
    state: State<'_, RelayAccountState>,
    input: CreateKeyInput,
) -> Result<RelayApiKey, RelayError> {
    state.account()?.create_key(&input).await
}

#[tauri::command]
pub async fn relay_key_delete(
    state: State<'_, RelayAccountState>,
    id: i64,
) -> Result<(), RelayError> {
    state.account()?.delete_key(id).await
}

/// 测一把 Key 连不连得通（按 ID）：Key 在 Rust 里查、在 Rust 里用，这里只回结果
/// （通不通、状态码、耗时、模型数或失败的类别），不把 Key 交给前端
#[tauri::command]
pub async fn relay_key_test(
    state: State<'_, RelayAccountState>,
    id: i64,
) -> Result<KeyTestResult, RelayError> {
    state.account()?.test_key(id).await
}

// 账号与安全（第 4 批）：带密码、重设令牌，或者会让网关作废这个应用登录的几件事。
// 返回 `signedOut: true` 时本机已经忘掉了会话，前端回到登录页。

#[tauri::command]
pub async fn relay_change_password(
    state: State<'_, RelayAccountState>,
    input: ChangePasswordInput,
) -> Result<SignedOutOutcome, RelayError> {
    state.account()?.change_password(input).await
}

#[tauri::command]
pub async fn relay_revoke_all_sessions(
    state: State<'_, RelayAccountState>,
) -> Result<SignedOutOutcome, RelayError> {
    state.account()?.revoke_all_sessions().await
}

#[tauri::command]
pub async fn relay_bind_email(
    state: State<'_, RelayAccountState>,
    input: BindEmailInput,
) -> Result<SignedOutOutcome, RelayError> {
    state.account()?.bind_email(input).await
}

#[tauri::command]
pub async fn relay_delete_passkey(
    state: State<'_, RelayAccountState>,
    id: i64,
    password: String,
) -> Result<(), RelayError> {
    state.account()?.delete_passkey(id, password).await
}

/// 注册：成功后直接登录（和登录一样记住刷新令牌）
#[tauri::command]
pub async fn relay_register(
    state: State<'_, RelayAccountState>,
    input: RegisterInput,
) -> Result<LoginOutcome, RelayError> {
    state.account()?.register(input).await
}

/// 用邮件里的链接重设密码
#[tauri::command]
pub async fn relay_reset_password(
    state: State<'_, RelayAccountState>,
    input: ResetPasswordInput,
) -> Result<SignedOutOutcome, RelayError> {
    state.account()?.reset_password(input).await
}

#[tauri::command]
pub async fn relay_redeem(
    state: State<'_, RelayAccountState>,
    code: String,
) -> Result<RedeemResult, RelayError> {
    state.account()?.redeem(&code).await
}

#[tauri::command]
pub async fn relay_open_studio(
    app: tauri::AppHandle,
    state: State<'_, RelayAccountState>,
    target: StudioTarget,
) -> Result<StudioOpenOutcome, RelayError> {
    state.account()?.open_studio(&app, target).await
}

#[tauri::command]
pub async fn relay_mcp_consent_open(
    state: State<'_, RelayAccountState>,
    link: String,
) -> Result<McpConsentPreview, RelayError> {
    state.account()?.mcp_consent_open(&link).await
}

#[tauri::command]
pub async fn relay_mcp_consent_decide(
    state: State<'_, RelayAccountState>,
    input: McpConsentDecideInput,
) -> Result<McpConsentOutcome, RelayError> {
    state.account()?.mcp_consent_decide(input).await
}

#[tauri::command]
pub fn relay_take_pending_mcp_authorize_link() -> Option<String> {
    crate::relay_account::take_pending_mcp_authorize_link()
}

#[tauri::command]
pub fn relay_has_pending_mcp_authorize_link() -> bool {
    crate::relay_account::has_pending_mcp_authorize_link()
}

/// 导出的 CSV 最多多少字节（约 30 万行用量明细）
const MAX_CSV_BYTES: usize = 64 * 1024 * 1024;
/// 默认文件名最长多少字
const MAX_CSV_NAME_CHARS: usize = 80;

/// 保存对话框里的默认文件名：只留字母、数字、`-`、`_`、`.`，不以 `.` 开头，结尾是 `.{extension}`
fn plain_file_name(name: &str, extension: &str, fallback: &str) -> String {
    let kept: String = name
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
        .collect();
    let trimmed = kept.trim_start_matches('.');
    let suffix = format!(".{extension}");
    // 只剩 ASCII：按字节切不会切坏字符
    let stem = if trimmed.to_ascii_lowercase().ends_with(&suffix) {
        &trimmed[..trimmed.len() - suffix.len()]
    } else {
        trimmed
    };
    let stem: String = stem
        .chars()
        .take(MAX_CSV_NAME_CHARS - suffix.len())
        .collect();
    if stem.is_empty() {
        format!("{fallback}{suffix}")
    } else {
        format!("{stem}{suffix}")
    }
}

fn csv_file_name(name: &str) -> String {
    plain_file_name(name, "csv", "usage")
}

fn txt_file_name(name: &str) -> String {
    plain_file_name(name, "txt", "luchikey")
}

/// 弹出保存对话框、写入用户选的文件：路径只能是用户在对话框里选的。用户取消时返回 `None`。
async fn save_with_dialog<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    file_name: String,
    filter: (&'static str, &'static str),
    content: String,
    private: bool,
) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;

    let picked = tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .add_filter(filter.0, &[filter.1])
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
    let path_str = path.to_string_lossy().into_owned();
    tauri::async_runtime::spawn_blocking(move || {
        if private {
            crate::config::write_text_file_private(&path, &content)
        } else {
            crate::config::write_text_file(&path, &content)
        }
    })
    .await
    .map_err(|e| format!("保存文件任务执行失败: {e}"))?
    .map_err(|e| e.to_string())?;
    Ok(Some(path_str))
}

/// 用量明细导出成 CSV：由后端弹出保存对话框并写入，路径只能是用户在对话框里选的。
/// 用户取消时返回 `None`，否则返回保存的路径。
#[tauri::command]
pub async fn relay_save_csv<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    default_name: String,
    content: String,
) -> Result<Option<String>, String> {
    if content.len() > MAX_CSV_BYTES {
        return Err("导出的内容太大".to_string());
    }
    save_with_dialog(
        app,
        csv_file_name(&default_name),
        ("CSV", "csv"),
        content,
        false,
    )
    .await
}

/// 文本文件最多多大（两步验证的恢复码只有几百字节）
const MAX_TEXT_BYTES: usize = 64 * 1024;

/// 两步验证的恢复码存成 TXT（用户点了「保存为 TXT」）：同 `relay_save_csv`，Unix 下按仅本人可读（0600）保存，内容不进日志。
#[tauri::command]
pub async fn relay_save_text<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    default_name: String,
    content: String,
) -> Result<Option<String>, String> {
    if content.len() > MAX_TEXT_BYTES {
        return Err("要保存的内容太大".to_string());
    }
    save_with_dialog(
        app,
        txt_file_name(&default_name),
        ("TXT", "txt"),
        content,
        true,
    )
    .await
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

    #[test]
    fn txt_file_names_are_plain_and_end_in_txt() {
        assert_eq!(
            txt_file_name("luchikey-2fa-recovery-codes.txt"),
            "luchikey-2fa-recovery-codes.txt"
        );
        assert_eq!(txt_file_name("codes.TXT"), "codes.txt");
        assert_eq!(txt_file_name("../x"), "x.txt");
        assert_eq!(txt_file_name("恢复码"), "luchikey.txt");
    }
}
