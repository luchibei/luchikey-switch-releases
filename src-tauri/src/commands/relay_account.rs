//! LuchiKey 版：中转站账号的命令（实现见 `crate::relay_account`）。
//!
//! 出错时返回结构化的 `RelayError`（`{kind, reason?, status?, retryAfter?, message}`），
//! 前端按 `kind` 给出本地化提示。令牌从不经过这里返回给前端。

use std::collections::{BTreeMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
#[cfg(test)]
use std::time::Instant;

use serde::Serialize;
use tauri::{Manager, State};

use crate::relay_account::qr::QrMatrix;
use crate::relay_account::types::{
    CaptchaChallenge, CreateKeyInput, DashboardStats, KeyTestResult, KeyUsage, LoginAgreement,
    RedeemResult, RelayApiKey, RelayGroup, UsageTrend,
};
use crate::relay_account::{
    validate_usage_export_query, AccountStatus, BindEmailInput, BrowserAuthMode, CallArgs,
    ChangePasswordInput, LoginInput, LoginOutcome, LoginWithCodeInput, LoginWithCodeOutcome,
    LogoutOutcome, McpConsentDecideInput, McpConsentOutcome, McpConsentPreview, RegisterInput,
    RelayAccount, RelayError, RelayErrorKind, ResetPasswordInput, SignedOutOutcome,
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

/// 将 Auto 模式探测到的最优网关同步到推理域健康表，但不写入 `pinned_index`，
/// 避免破坏 H1 自动恢复（TTL 探测主域）与网络恢复重置语义。
#[cfg(test)]
fn sync_auto_probe_winner(
    health: &crate::proxy::forwarder::LuchiKeyDomainHealth,
    default_primary: Option<&str>,
    winner: &str,
    now: Instant,
) {
    let _ = health.sync_external_healthy_origin(default_primary, winner, now);
}

fn persist_relay_preferred_origin(origin: Option<String>) {
    if let Err(err) = crate::settings::mutate_settings(|settings| {
        settings.relay_preferred_origin = origin;
    }) {
        log::warn!("failed to persist relay_preferred_origin: {err}");
    }
}

/// 手动切换或重置中转站网关域名端点（`origin = None` 恢复自动选优）
#[tauri::command]
pub async fn relay_set_preferred_origin(
    app: tauri::AppHandle,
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

    persist_relay_preferred_origin(normalized.clone());

    crate::proxy::ws::clear_ws_filtered_network();
    crate::app_update::clear_last_check_hit_origin();

    // `account.set_preferred_origin(...)` 已通过共享健康表双向桥接完成 `switch_preferred_origin`
    // （包含固定态同步、驱逐旧镜像空闲连接池与新域预热）；切回 Auto 模式时再异步竞速探出最优镜像，
    // 胜出结果同样经由 `commit_sticky_route` 自动同步到代理健康表。
    if normalized.is_none() {
        account.ensure_preferred_origin().await;
    }

    if let Some(app_state) = app.try_state::<crate::store::AppState>() {
        app_state
            .db
            .advance_route_revision(&crate::app_config::AppType::Codex);
    }

    Ok(account.status_result_or_origin_snapshot().await)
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

async fn clear_console_if_needed(app: &tauri::AppHandle, account: &RelayAccount) {
    let app = app.clone();
    if let Err(err) = account
        .run_pending_console_clear(|| async move {
            tauri::async_runtime::spawn_blocking(move || {
                crate::relay_console::clear_data(&app, None)
            })
            .await
            .map_err(|e| format!("join error: {e}"))?
        })
        .await
    {
        log::warn!("[relay_console] failed to clear console data on account change: {err}");
    }
}

#[tauri::command]
pub async fn relay_auth_login(
    app: tauri::AppHandle,
    state: State<'_, RelayAccountState>,
    input: LoginInput,
) -> Result<LoginOutcome, RelayError> {
    let account = state.account()?;
    let res = account.login(input).await;
    if res.is_ok() {
        clear_console_if_needed(&app, account).await;
    }
    res
}

/// 邮箱验证码登录（支持已有账号登录、2FA 接续与新邮箱创建确认）
#[tauri::command]
pub async fn relay_login_with_code(
    app: tauri::AppHandle,
    state: State<'_, RelayAccountState>,
    input: LoginWithCodeInput,
) -> Result<LoginWithCodeOutcome, RelayError> {
    let account = state.account()?;
    let res = account.login_with_code(input).await;
    if res.is_ok() {
        clear_console_if_needed(&app, account).await;
    }
    res
}

#[tauri::command]
pub async fn relay_auth_login_2fa(
    app: tauri::AppHandle,
    state: State<'_, RelayAccountState>,
    code: String,
) -> Result<LoginOutcome, RelayError> {
    let account = state.account()?;
    let res = account.login_two_factor(&code).await;
    if res.is_ok() {
        clear_console_if_needed(&app, account).await;
    }
    res
}

/// 退出登录；已配置给工具的 Key 不受影响
#[tauri::command]
pub async fn relay_auth_logout(
    app: tauri::AppHandle,
    state: State<'_, RelayAccountState>,
) -> Result<LogoutOutcome, RelayError> {
    let account = state.account()?;
    let outcome = account.logout().await;
    clear_console_if_needed(&app, account).await;
    Ok(outcome)
}

/// 通过系统浏览器完成 OAuth / Passkey / 外部人机验证登录，回调换取令牌并写入凭据库
#[tauri::command]
pub async fn relay_browser_auth_start(
    app: tauri::AppHandle,
    state: State<'_, RelayAccountState>,
    mode: BrowserAuthMode,
    provider: Option<String>,
) -> Result<AccountStatus, RelayError> {
    let account = state.account()?;
    let result = account
        .login_via_browser(&app, mode, provider.as_deref())
        .await;
    if result.is_ok() {
        clear_console_if_needed(&app, account).await;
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
    webview: tauri::Webview,
    state: State<'_, RelayAccountState>,
) -> Result<DashboardStats, RelayError> {
    let account = state.account()?;
    if webview.label() == crate::tray_panel::PANEL_LABEL {
        account.dashboard_read_only_no_logout().await
    } else {
        account.dashboard().await
    }
}

/// 托盘面板专用的只读活跃订阅查询：固定调用白名单里的只读 `subscriptions.list`（软鉴权无登出路径），
/// 返回与 `subscriptionsApi.list()` 一致的解包 JSON 载荷，避免将通用 `relay_call` 暴露给 `tray-panel`，
/// 且后台轮询遇到 401 时绝不静默清除主应用会话。
#[tauri::command]
pub async fn relay_tray_subscriptions_summary(
    state: State<'_, RelayAccountState>,
) -> Result<serde_json::Value, RelayError> {
    state
        .account()?
        .call_read_only_soft_auth("subscriptions.list", CallArgs::default())
        .await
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
    app: tauri::AppHandle,
    state: State<'_, RelayAccountState>,
    input: ChangePasswordInput,
) -> Result<SignedOutOutcome, RelayError> {
    let account = state.account()?;
    let res = account.change_password(input).await;
    if res.as_ref().is_ok_and(|o| o.signed_out) {
        clear_console_if_needed(&app, account).await;
    }
    res
}

#[tauri::command]
pub async fn relay_revoke_all_sessions(
    app: tauri::AppHandle,
    state: State<'_, RelayAccountState>,
) -> Result<SignedOutOutcome, RelayError> {
    let account = state.account()?;
    let res = account.revoke_all_sessions().await;
    if res.as_ref().is_ok_and(|o| o.signed_out) {
        clear_console_if_needed(&app, account).await;
    }
    res
}

#[tauri::command]
pub async fn relay_bind_email(
    app: tauri::AppHandle,
    state: State<'_, RelayAccountState>,
    input: BindEmailInput,
) -> Result<SignedOutOutcome, RelayError> {
    let account = state.account()?;
    let res = account.bind_email(input).await;
    if res.as_ref().is_ok_and(|o| o.signed_out) {
        clear_console_if_needed(&app, account).await;
    }
    res
}

/// 解绑第三方登录方式；成功后网关作废全部会话，本机同步忘掉匹配的会话。
#[tauri::command]
pub async fn relay_unbind_identity(
    app: tauri::AppHandle,
    state: State<'_, RelayAccountState>,
    provider: String,
) -> Result<SignedOutOutcome, RelayError> {
    let account = state.account()?;
    let res = account.unbind_identity(&provider).await;
    if res.as_ref().is_ok_and(|o| o.signed_out) {
        clear_console_if_needed(&app, account).await;
    }
    res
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
    app: tauri::AppHandle,
    state: State<'_, RelayAccountState>,
    input: RegisterInput,
) -> Result<LoginOutcome, RelayError> {
    let account = state.account()?;
    let res = account.register(input).await;
    if res.is_ok() {
        clear_console_if_needed(&app, account).await;
    }
    res
}

/// 用邮件里的链接重设密码
#[tauri::command]
pub async fn relay_reset_password(
    app: tauri::AppHandle,
    state: State<'_, RelayAccountState>,
    input: ResetPasswordInput,
) -> Result<SignedOutOutcome, RelayError> {
    let account = state.account()?;
    let res = account.reset_password(input).await;
    if res.as_ref().is_ok_and(|o| o.signed_out) {
        clear_console_if_needed(&app, account).await;
    }
    res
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

/// 一键免密打开官方代充商店（换票码仅在 Rust 内消费，失败时自动降级打开普通商店链接）
#[tauri::command]
pub async fn relay_open_shop_sso(
    app: tauri::AppHandle,
    state: State<'_, RelayAccountState>,
    theme: Option<String>,
    lang: Option<String>,
) -> Result<StudioOpenOutcome, RelayError> {
    state
        .account()?
        .open_shop_sso(&app, theme.as_deref(), lang.as_deref())
        .await
}

/// 一键免密在用户默认系统浏览器中打开中转站网页控制台（用于 Passkey / WebAuthn 等需要系统浏览器的页面）。
/// `path` 为可选站内相对路径（如 `/profile`），严格校验防开放重定向；一次性换票码仅在 Rust 内消费。
#[tauri::command]
pub async fn relay_open_console_external(
    app: tauri::AppHandle,
    state: State<'_, RelayAccountState>,
    path: Option<String>,
) -> Result<StudioOpenOutcome, RelayError> {
    state
        .account()?
        .open_console_external(&app, path.as_deref())
        .await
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
/// 发票文件（PDF / OFD / XML）下载上限（10 MiB）
const MAX_INVOICE_FILE_BYTES: usize = 10 * 1024 * 1024;
/// 二进制下载超时（120 秒）
const BINARY_DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(120);
/// 默认文件名最长多少字
const MAX_CSV_NAME_CHARS: usize = 80;
/// 服务端下载默认文件名最长多少字符（允许中文等安全 Unicode 字符）
const MAX_DOWNLOAD_NAME_CHARS: usize = 120;

/// 原生下载保存结果（发票 PDF/原件、用量 CSV 服务端导出）
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SavedFileResult {
    pub saved: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    pub filename: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum InvoiceFileFormat {
    Pdf,
    OfdOrZip,
    Xml,
}

fn mime_essence(content_type: Option<&str>) -> Option<&str> {
    content_type?
        .split(';')
        .next()
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

fn is_forbidden_xml_content_type(content_type: Option<&str>) -> bool {
    mime_essence(content_type).is_some_and(|mime| {
        mime.eq_ignore_ascii_case("text/html")
            || mime.eq_ignore_ascii_case("application/xhtml+xml")
            || mime.eq_ignore_ascii_case("image/svg+xml")
    })
}

/// 允许作为电子发票 XML 根标签的元素名（剥离可选命名空间前缀后大小写不敏感匹配）
const ALLOWED_INVOICE_XML_ROOTS: &[&str] = &[
    "einvoice",
    "einvoicedata",
    "invoice",
    "invoicedata",
    "invoiceinfo",
    "vatinvoice",
    "digitalinvoice",
    "taxinvoice",
    "taxsupervisioninfo",
    "fapiao",
    "fp",
    "fpxx",
    "kp",
    "ofd",
    "business",
    "root",
    "request_common_fpkj",
    "response_common_fpkj",
];

fn is_xml_name_start(b: u8) -> bool {
    b.is_ascii_alphabetic() || b == b'_'
}

fn is_xml_name_char(b: u8) -> bool {
    b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.')
}

fn is_xml_tag_or_attr_name_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.' | b':') || !b.is_ascii()
}

fn is_forbidden_invoice_xml_tag(local_name_lower: &str) -> bool {
    matches!(
        local_name_lower,
        "html"
            | "script"
            | "svg"
            | "iframe"
            | "object"
            | "embed"
            | "foreignobject"
            | "applet"
            | "base"
            | "meta"
            | "link"
    )
}

fn is_inline_event_handler_attr(attr_name_lower: &str) -> bool {
    let local = attr_name_lower
        .rsplit(':')
        .next()
        .unwrap_or(attr_name_lower);
    local.starts_with("on")
        && local.len() >= 3
        && local[2..].bytes().all(|b| b.is_ascii_alphabetic())
}

/// 解码 XML 属性值中的标准预定义命名实体（`&amp;`/`&lt;`/`&gt;`/`&quot;`/`&apos;`）；
/// 拒绝任意数值字符实体（`&#...;` / `&#x...;`）及非标准实体，防止字符实体混淆绕过命名空间或协议检查。
fn decode_safe_xml_attr_value(raw: &str) -> Option<String> {
    if !raw.contains('&') {
        return Some(raw.to_string());
    }
    let mut out = String::with_capacity(raw.len());
    let mut rest = raw;
    while let Some(amp_idx) = rest.find('&') {
        out.push_str(&rest[..amp_idx]);
        let after_amp = &rest[amp_idx + 1..];
        let semi_idx = after_amp.find(';')?;
        let entity = &after_amp[..semi_idx];
        if entity.starts_with('#') {
            return None;
        }
        match entity {
            "amp" => out.push('&'),
            "lt" => out.push('<'),
            "gt" => out.push('>'),
            "quot" => out.push('"'),
            "apos" => out.push('\''),
            _ => return None,
        }
        rest = &after_amp[semi_idx + 1..];
    }
    out.push_str(rest);
    Some(out)
}

fn contains_forbidden_uri_or_namespace(value: &str) -> bool {
    let compact: String = value
        .chars()
        .filter(|c| !c.is_ascii_whitespace() && !c.is_control())
        .map(|c| c.to_ascii_lowercase())
        .collect();
    if compact.starts_with("data:") {
        return true;
    }
    [
        "w3.org/2000/svg",
        "w3.org/1999/xhtml",
        "w3.org/1999/xlink",
        "w3.org/2001/xinclude",
        "w3.org/1999/xsl/transform",
        "javascript:",
        "vbscript:",
    ]
    .iter()
    .any(|needle| compact.contains(needle))
}

/// 剥离可选的前导 `<?xml ...?>` 声明、空白与 `<!-- ... -->` 注释，返回文档根元素起始切片。
/// 显式拒绝 `<?xml-stylesheet`、重复/任意处理指令、`<!DOCTYPE`、`<!ENTITY` 及未闭合注释或声明。
fn strip_invoice_xml_prolog(trimmed: &str) -> Option<&str> {
    let mut rest = trimmed.trim_start();
    if rest.starts_with("<?") {
        let is_xml_decl = rest
            .as_bytes()
            .get(..5)
            .is_some_and(|prefix| prefix.eq_ignore_ascii_case(b"<?xml"))
            && rest.as_bytes().get(5).is_some_and(u8::is_ascii_whitespace);
        if !is_xml_decl {
            return None;
        }
        let decl_end = rest.find("?>")?;
        if rest[2..decl_end].contains('<') {
            return None;
        }
        rest = &rest[decl_end + 2..];
    }

    loop {
        rest = rest.trim_start();
        if let Some(after_comment_open) = rest.strip_prefix("<!--") {
            let comment_end = after_comment_open.find("-->")?;
            rest = &after_comment_open[comment_end + 3..];
        } else {
            break;
        }
    }

    // 根元素前不允许出现 `<?xml-stylesheet`、其他 PI、`<!DOCTYPE`、`<!ENTITY` 等指令。
    if rest.is_empty() || rest.starts_with("<?") || rest.starts_with("<!") {
        return None;
    }
    Some(rest)
}

/// 扫描文档正文，拒绝 `<!DOCTYPE`、`<!ENTITY`、`<?xml-stylesheet`、其他处理指令、
/// SVG/XHTML/XLink 命名空间 URI、命名空间/属性里的数值字符实体混淆（如 `&#x78;html`）、
/// 内联事件处理属性（`on[a-z]+=`）以及任意带或不带命名空间前缀的危险活动标签。
fn contains_forbidden_invoice_xml_construct(after_prolog: &str, full_lower: &str) -> bool {
    for forbidden in [
        "<!doctype",
        "<!entity",
        "<?xml-stylesheet",
        "w3.org/2000/svg",
        "w3.org/1999/xhtml",
        "w3.org/1999/xlink",
        "javascript:",
        "vbscript:",
    ] {
        if full_lower.contains(forbidden) {
            return true;
        }
    }

    if after_prolog.contains("<?") {
        return true;
    }

    let bytes = after_prolog.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] != b'<' {
            i += 1;
            continue;
        }
        if bytes.get(i + 1) == Some(&b'!') {
            if after_prolog[i..].starts_with("<!--") {
                let Some(end_rel) = after_prolog[i + 4..].find("-->") else {
                    return true;
                };
                i = i + 4 + end_rel + 3;
                continue;
            }
            if after_prolog[i..].starts_with("<![CDATA[") {
                let Some(end_rel) = after_prolog[i + 9..].find("]]>") else {
                    return true;
                };
                i = i + 9 + end_rel + 3;
                continue;
            }
            return true;
        }
        if bytes.get(i + 1) == Some(&b'?') {
            return true;
        }

        let is_closing = bytes.get(i + 1) == Some(&b'/');
        let mut j = i + if is_closing { 2 } else { 1 };
        let name_start = j;
        while j < bytes.len() && is_xml_tag_or_attr_name_byte(bytes[j]) {
            j += 1;
        }
        if j == name_start {
            return true;
        }
        let raw_name = &after_prolog[name_start..j];
        let local_name = raw_name.rsplit(':').next().unwrap_or(raw_name);
        if is_forbidden_invoice_xml_tag(&local_name.to_ascii_lowercase()) {
            return true;
        }

        if is_closing {
            while j < bytes.len() && bytes[j].is_ascii_whitespace() {
                j += 1;
            }
            if bytes.get(j) != Some(&b'>') {
                return true;
            }
            i = j + 1;
            continue;
        }

        // 严格解析标签内所有属性（含引号保护，避免属性值里的 `>` 截断扫描）
        loop {
            while j < bytes.len() && bytes[j].is_ascii_whitespace() {
                j += 1;
            }
            if j >= bytes.len() {
                return true;
            }
            if bytes[j] == b'>' {
                i = j + 1;
                break;
            }
            if bytes[j] == b'/' {
                if bytes.get(j + 1) != Some(&b'>') {
                    return true;
                }
                i = j + 2;
                break;
            }

            let attr_start = j;
            while j < bytes.len() && is_xml_tag_or_attr_name_byte(bytes[j]) {
                j += 1;
            }
            if j == attr_start {
                return true;
            }
            let attr_name_lower = after_prolog[attr_start..j].to_ascii_lowercase();
            if is_inline_event_handler_attr(&attr_name_lower) {
                return true;
            }

            while j < bytes.len() && bytes[j].is_ascii_whitespace() {
                j += 1;
            }
            if bytes.get(j) != Some(&b'=') {
                return true;
            }
            j += 1;
            while j < bytes.len() && bytes[j].is_ascii_whitespace() {
                j += 1;
            }
            let quote = match bytes.get(j).copied() {
                Some(q @ (b'"' | b'\'')) => q,
                _ => return true,
            };
            j += 1;
            let val_start = j;
            while j < bytes.len() && bytes[j] != quote {
                if bytes[j] == b'<' {
                    return true;
                }
                j += 1;
            }
            if j >= bytes.len() {
                return true;
            }
            let raw_val = &after_prolog[val_start..j];
            j += 1;

            let is_xmlns = attr_name_lower == "xmlns" || attr_name_lower.starts_with("xmlns:");
            if is_xmlns && raw_val.contains('&') {
                return true;
            }
            let Some(decoded_val) = decode_safe_xml_attr_value(raw_val) else {
                return true;
            };
            if contains_forbidden_uri_or_namespace(&decoded_val) {
                return true;
            }
        }
    }
    false
}

fn starts_with_allowed_invoice_xml_root(after_prolog: &str) -> bool {
    let Some(rest) = after_prolog.strip_prefix('<') else {
        return false;
    };
    let name_len = rest
        .bytes()
        .take_while(|b| is_xml_name_char(*b) || *b == b':')
        .count();
    if name_len == 0 {
        return false;
    }
    let after = rest.as_bytes().get(name_len).copied();
    if !matches!(after, Some(b'>' | b'/' | b' ' | b'\t' | b'\r' | b'\n')) {
        return false;
    }
    let raw_name = &rest[..name_len];
    let local_name = match raw_name.split_once(':') {
        None => {
            if !raw_name
                .as_bytes()
                .first()
                .copied()
                .is_some_and(is_xml_name_start)
            {
                return false;
            }
            raw_name
        }
        Some((prefix, local)) => {
            if prefix.is_empty()
                || local.is_empty()
                || local.contains(':')
                || !prefix
                    .as_bytes()
                    .first()
                    .copied()
                    .is_some_and(is_xml_name_start)
                || !local
                    .as_bytes()
                    .first()
                    .copied()
                    .is_some_and(is_xml_name_start)
            {
                return false;
            }
            local
        }
    };
    ALLOWED_INVOICE_XML_ROOTS
        .iter()
        .any(|allowed| local_name.eq_ignore_ascii_case(allowed))
        && rest[name_len..].contains('>')
}

fn verify_invoice_magic(
    kind: &str,
    bytes: &[u8],
    content_type: Option<&str>,
) -> Result<InvoiceFileFormat, RelayError> {
    let invalid = || {
        RelayError::with_reason(
            RelayErrorKind::UnexpectedResponse,
            "INVOICE_FILE_INVALID_MAGIC",
            "downloaded invoice file has unexpected format",
        )
    };
    if bytes.starts_with(b"%PDF-") {
        return Ok(InvoiceFileFormat::Pdf);
    }
    if kind == "original" {
        if bytes.starts_with(b"PK\x03\x04") {
            return Ok(InvoiceFileFormat::OfdOrZip);
        }
        if is_forbidden_xml_content_type(content_type) {
            return Err(invalid());
        }
        let without_bom = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(bytes);
        if without_bom.contains(&0) {
            return Err(invalid());
        }
        let Ok(text) = std::str::from_utf8(without_bom) else {
            return Err(invalid());
        };
        let trimmed = text.trim_start();
        if trimmed.is_empty() {
            return Err(invalid());
        }
        let Some(after_prolog) = strip_invoice_xml_prolog(trimmed) else {
            return Err(invalid());
        };
        let full_lower = trimmed.to_ascii_lowercase();
        if contains_forbidden_invoice_xml_construct(after_prolog, &full_lower) {
            return Err(invalid());
        }
        if starts_with_allowed_invoice_xml_root(after_prolog) {
            return Ok(InvoiceFileFormat::Xml);
        }
    }
    Err(invalid())
}

/// 校验并清理服务端导出的用量 CSV：
/// 1. 拒绝 `application/json` / `*+json` / HTML / SVG 响应头；
/// 2. 拒绝空正文、非法 UTF-8 或 `{...}` JSON 错误信封；
/// 3. 按 RFC 4180 逐格中和公式注入前缀（`=`、`+`、`-`、`@`、`\t`、`\r`，含前导空白），在单元格前补 `'`。
fn validate_and_sanitize_usage_csv(
    bytes: &[u8],
    content_type: Option<&str>,
) -> Result<Vec<u8>, RelayError> {
    let bad = |msg: &str| RelayError::new(RelayErrorKind::UnexpectedResponse, msg);
    if let Some(mime) = mime_essence(content_type) {
        let lower = mime.to_ascii_lowercase();
        if lower == "application/json"
            || lower == "text/json"
            || lower.ends_with("+json")
            || lower == "text/html"
            || lower == "application/xhtml+xml"
            || lower == "image/svg+xml"
        {
            return Err(bad("usage export returned non-CSV content type"));
        }
    }
    let has_bom = bytes.starts_with(&[0xEF, 0xBB, 0xBF]);
    let body_bytes = if has_bom { &bytes[3..] } else { bytes };
    let text = std::str::from_utf8(body_bytes)
        .map_err(|_| bad("usage export response is not valid UTF-8"))?;
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Err(bad("usage export response is empty"));
    }
    if trimmed.starts_with('{') {
        return Err(bad("usage export returned a JSON object instead of CSV"));
    }

    let sanitized = sanitize_csv_formula_injection(text);
    // 无论上游是否携带 UTF-8 BOM，均统一前置 UTF-8 BOM，确保 Windows Excel 正确按 UTF-8 解码中文列
    let mut out = Vec::with_capacity(sanitized.len() + 3);
    out.extend_from_slice(&[0xEF, 0xBB, 0xBF]);
    out.extend_from_slice(sanitized.as_bytes());
    Ok(out)
}

fn is_csv_formula_trigger(cell: &str) -> bool {
    for ch in cell.chars() {
        match ch {
            '\t' | '\r' => return true,
            ' ' | '\n' => continue,
            '=' | '+' | '-' | '@' => return true,
            _ => return false,
        }
    }
    false
}

fn push_csv_field(out: &mut String, field: &str, was_quoted: bool) {
    let triggered = is_csv_formula_trigger(field);
    let needs_quotes = was_quoted || field.contains([',', '"', '\r', '\n']);
    if needs_quotes {
        out.push('"');
        if triggered {
            out.push('\'');
        }
        for ch in field.chars() {
            if ch == '"' {
                out.push('"');
            }
            out.push(ch);
        }
        out.push('"');
    } else {
        if triggered {
            out.push('\'');
        }
        out.push_str(field);
    }
}

fn sanitize_csv_formula_injection(input: &str) -> String {
    let mut out = String::with_capacity(input.len() + 64);
    let bytes = input.as_bytes();
    let len = bytes.len();
    let mut i = 0usize;

    while i < len {
        // Parse one field
        let (field, was_quoted) = if bytes[i] == b'"' {
            i += 1;
            let mut val = String::new();
            while i < len {
                if bytes[i] == b'"' {
                    if i + 1 < len && bytes[i + 1] == b'"' {
                        val.push('"');
                        i += 2;
                    } else {
                        i += 1;
                        break;
                    }
                } else {
                    let ch = input[i..].chars().next().unwrap();
                    val.push(ch);
                    i += ch.len_utf8();
                }
            }
            (val, true)
        } else {
            let start = i;
            while i < len && !matches!(bytes[i], b',' | b'\r' | b'\n') {
                i += 1;
            }
            (input[start..i].to_string(), false)
        };

        push_csv_field(&mut out, &field, was_quoted);

        if i < len {
            match bytes[i] {
                b',' => {
                    out.push(',');
                    i += 1;
                    // Trailing comma right before EOF/EOL represents an empty final cell
                    if i == len || matches!(bytes[i], b'\r' | b'\n') {
                        // empty field emits nothing; newline will be consumed on next iteration if any
                    }
                }
                b'\r' => {
                    if i + 1 < len && bytes[i + 1] == b'\n' {
                        out.push_str("\r\n");
                        i += 2;
                    } else {
                        out.push('\r');
                        i += 1;
                    }
                }
                b'\n' => {
                    out.push('\n');
                    i += 1;
                }
                _ => {
                    // Malformed trailing chars after closing quote: advance to delimiter safely
                    let start = i;
                    while i < len && !matches!(bytes[i], b',' | b'\r' | b'\n') {
                        i += 1;
                    }
                    out.push_str(&input[start..i]);
                }
            }
        }
    }
    out
}

/// 近期通过 `relay_download_invoice_file` 原子落盘的发票文件路径白名单上限
const MAX_SAVED_INVOICE_PATHS: usize = 64;

fn saved_invoice_paths() -> &'static Mutex<VecDeque<(u64, PathBuf)>> {
    static PATHS: OnceLock<Mutex<VecDeque<(u64, PathBuf)>>> = OnceLock::new();
    PATHS.get_or_init(|| Mutex::new(VecDeque::new()))
}

/// 登出或切号时清空本进程记录的发票落盘白名单，防止跨账号打开上一账号的发票文件。
pub(crate) fn clear_saved_invoice_paths() {
    let mut guard = saved_invoice_paths()
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    guard.clear();
}

fn is_allowed_invoice_open_extension(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| {
            matches!(
                ext.to_ascii_lowercase().as_str(),
                "pdf" | "ofd" | "xml" | "zip"
            )
        })
}

fn normalize_saved_invoice_path(path: &Path) -> PathBuf {
    std::fs::canonicalize(path)
        .map(|p| dunce::simplified(&p).to_path_buf())
        .unwrap_or_else(|_| dunce::simplified(path).to_path_buf())
}

fn record_saved_invoice_path_in(
    store: &Mutex<VecDeque<(u64, PathBuf)>>,
    session_id: u64,
    path: &Path,
) {
    let normalized = normalize_saved_invoice_path(path);
    let mut guard = store
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    if let Some(pos) = guard
        .iter()
        .position(|(sid, existing)| *sid == session_id && existing == &normalized)
    {
        guard.remove(pos);
    }
    if guard.len() >= MAX_SAVED_INVOICE_PATHS {
        guard.pop_front();
    }
    guard.push_back((session_id, normalized));
}

fn resolve_saved_invoice_path_in(
    store: &Mutex<VecDeque<(u64, PathBuf)>>,
    session_id: u64,
    requested: &str,
    reveal: bool,
) -> Result<PathBuf, RelayError> {
    let trimmed = requested.trim();
    if trimmed.is_empty() || trimmed.chars().any(char::is_control) {
        return Err(RelayError::invalid_input("invalid saved invoice file path"));
    }
    let candidate = normalize_saved_invoice_path(Path::new(trimmed));
    let guard = store
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let allowed = guard
        .iter()
        .find(|(sid, recorded)| *sid == session_id && *recorded == candidate)
        .map(|(_, path)| path.clone())
        .ok_or_else(|| {
            RelayError::invalid_input("requested path is not a recently saved invoice file")
        })?;
    drop(guard);
    if !reveal && !is_allowed_invoice_open_extension(&allowed) {
        return Err(RelayError::invalid_input(
            "saved invoice file extension is not allowed to open directly",
        ));
    }
    if !allowed.is_file() {
        return Err(RelayError::with_reason(
            RelayErrorKind::Local,
            "FILE_NOT_FOUND",
            "saved invoice file no longer exists",
        ));
    }
    Ok(allowed)
}

fn is_windows_reserved_stem(stem: &str) -> bool {
    let first_segment = stem.split('.').next().unwrap_or(stem).trim();
    let upper = first_segment.to_ascii_uppercase();
    matches!(
        upper.as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    )
}

/// 清理服务端下发的默认文件名（保留安全 Unicode 字符如中文抬头，剥离路径遍历、非法符号与 Windows 保留名）
fn sanitize_download_filename(raw: Option<&str>, extension: &str, fallback_stem: &str) -> String {
    let suffix = format!(".{extension}");
    let max_stem_chars = MAX_DOWNLOAD_NAME_CHARS.saturating_sub(suffix.chars().count());
    let base = raw
        .and_then(|s| s.rsplit(['/', '\\']).next())
        .unwrap_or_default();
    let cleaned: String = base
        .chars()
        .filter(|&c| {
            !c.is_control() && !matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*')
        })
        .collect();
    let trimmed = cleaned.trim().trim_matches('.');
    // 若已带同后缀（大小写不敏感），先剥掉避免拼成 `.pdf.pdf`
    let stem_raw = if trimmed.len() >= suffix.len()
        && trimmed
            .get(trimmed.len() - suffix.len()..)
            .is_some_and(|tail| tail.eq_ignore_ascii_case(&suffix))
    {
        &trimmed[..trimmed.len() - suffix.len()]
    } else {
        trimmed
    };
    let stem: String = stem_raw
        .trim()
        .trim_end_matches('.')
        .chars()
        .take(max_stem_chars)
        .collect();
    let stem = stem.trim().trim_end_matches('.');
    if stem.is_empty() || is_windows_reserved_stem(stem) {
        format!("{fallback_stem}{suffix}")
    } else {
        format!("{stem}{suffix}")
    }
}

async fn save_bytes_with_dialog<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    file_name: String,
    filter_label: &'static str,
    filter_exts: &'static [&'static str],
    bytes: Vec<u8>,
) -> Result<SavedFileResult, RelayError> {
    use tauri_plugin_dialog::DialogExt;

    let dialog_name = file_name.clone();
    let picked = tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .add_filter(filter_label, filter_exts)
            .set_file_name(&dialog_name)
            .blocking_save_file()
    })
    .await
    .map_err(|e| {
        RelayError::with_reason(
            RelayErrorKind::Local,
            "FILE_SAVE_FAILED",
            format!("failed to open save dialog: {e}"),
        )
    })?;

    let Some(picked) = picked else {
        return Ok(SavedFileResult {
            saved: false,
            path: None,
            filename: file_name,
        });
    };
    let path = picked.into_path().map_err(|e| {
        RelayError::with_reason(
            RelayErrorKind::Local,
            "FILE_SAVE_FAILED",
            format!("invalid save path: {e}"),
        )
    })?;
    let path_str = path.to_string_lossy().into_owned();
    let saved_name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .filter(|n| !n.is_empty())
        .unwrap_or(file_name);

    tauri::async_runtime::spawn_blocking(move || crate::config::atomic_write(&path, &bytes))
        .await
        .map_err(|e| {
            RelayError::with_reason(
                RelayErrorKind::Local,
                "FILE_SAVE_FAILED",
                format!("save file task failed: {e}"),
            )
        })?
        .map_err(|e| {
            RelayError::with_reason(
                RelayErrorKind::Local,
                "FILE_SAVE_FAILED",
                format!("failed to write file: {e}"),
            )
        })?;

    Ok(SavedFileResult {
        saved: true,
        path: Some(path_str),
        filename: saved_name,
    })
}

/// 下载已开具的电子发票文件（PDF 或 OFD/XML 原件），校验魔数后弹出原生保存对话框原子写入。
/// 访问令牌与最大 10 MiB 二进制文件全程留在 Rust，不经由 WebView IPC 传输。
#[tauri::command]
pub async fn relay_download_invoice_file<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    state: State<'_, RelayAccountState>,
    invoice_id: u64,
    kind: String,
) -> Result<SavedFileResult, RelayError> {
    if invoice_id == 0 || invoice_id > i64::MAX as u64 {
        return Err(RelayError::invalid_input("invalid invoice id"));
    }
    let kind = kind.trim();
    if !matches!(kind, "pdf" | "original") {
        return Err(RelayError::invalid_input("invalid invoice file kind"));
    }

    let path = format!("/invoices/{invoice_id}/files/{kind}");
    let account = state.account()?;
    let (resp, session_id) = account
        .authed_binary(
            reqwest::Method::GET,
            &path,
            &[],
            MAX_INVOICE_FILE_BYTES,
            BINARY_DOWNLOAD_TIMEOUT,
        )
        .await?;

    let format = verify_invoice_magic(kind, &resp.bytes, resp.content_type.as_deref())?;
    let (ext, filter_label, filter_exts): (&str, &'static str, &'static [&'static str]) =
        match format {
            InvoiceFileFormat::Pdf => ("pdf", "PDF", &["pdf"]),
            InvoiceFileFormat::OfdOrZip => {
                let is_zip = resp
                    .filename
                    .as_deref()
                    .is_some_and(|n| n.trim().to_ascii_lowercase().ends_with(".zip"));
                if is_zip {
                    ("zip", "ZIP", &["zip"])
                } else {
                    ("ofd", "OFD", &["ofd", "zip"])
                }
            }
            InvoiceFileFormat::Xml => ("xml", "XML", &["xml"]),
        };
    let fallback_stem = if kind == "pdf" {
        format!("invoice-{invoice_id}")
    } else {
        format!("invoice-{invoice_id}-original")
    };
    let filename = sanitize_download_filename(resp.filename.as_deref(), ext, &fallback_stem);

    if account.current_session_id().await.ok() != Some(session_id) {
        return Err(RelayError::session_expired());
    }

    let result =
        save_bytes_with_dialog(app, filename, filter_label, filter_exts, resp.bytes).await?;
    if result.saved {
        if let Some(ref saved_path) = result.path {
            if account.current_session_id().await.ok() == Some(session_id) {
                let path_buf = PathBuf::from(saved_path);
                let _ = tauri::async_runtime::spawn_blocking(move || {
                    record_saved_invoice_path_in(saved_invoice_paths(), session_id, &path_buf);
                })
                .await;
            }
        }
    }
    Ok(result)
}

/// 打开或在文件管理器中显示近期由 `relay_download_invoice_file` 保存的发票文件。
/// 仅放行当前已登录会话登记的落盘路径，直接打开时额外限制 `{pdf,ofd,xml,zip}` 后缀，
/// 并把路径规范化与启动统一放在阻塞线程池，经 `crate::host_open` 兼容 Linux AppImage 环境。
#[tauri::command]
pub async fn relay_open_saved_invoice_file(
    app: tauri::AppHandle,
    state: State<'_, RelayAccountState>,
    path: String,
    reveal: bool,
) -> Result<(), RelayError> {
    let session_id = state.account()?.current_session_id().await?;
    let target = tauri::async_runtime::spawn_blocking(move || {
        resolve_saved_invoice_path_in(saved_invoice_paths(), session_id, &path, reveal)
    })
    .await
    .map_err(|e| {
        RelayError::with_reason(
            RelayErrorKind::Local,
            "FILE_OPEN_FAILED",
            format!("resolve invoice file path task failed: {e}"),
        )
    })??;
    tauri::async_runtime::spawn_blocking(move || {
        if reveal {
            crate::host_open::reveal_path(&app, &target)
        } else {
            crate::host_open::open_path(&app, &target)
        }
    })
    .await
    .map_err(|e| {
        RelayError::with_reason(
            RelayErrorKind::Local,
            "FILE_OPEN_FAILED",
            format!("open invoice file task failed: {e}"),
        )
    })?
    .map_err(|e| {
        RelayError::with_reason(
            RelayErrorKind::Local,
            "FILE_OPEN_FAILED",
            format!("failed to open saved invoice file: {e}"),
        )
    })
}

/// 服务端单请求导出用量 CSV（`GET /api/v1/usage/export`），校验查询白名单、响应格式并中和公式注入后弹出原生保存对话框原子写入。
#[tauri::command]
pub async fn relay_export_usage_csv<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    state: State<'_, RelayAccountState>,
    query: Option<BTreeMap<String, String>>,
) -> Result<SavedFileResult, RelayError> {
    let validated_query = validate_usage_export_query(&query.unwrap_or_default())?;
    let account = state.account()?;
    let (resp, session_id) = account
        .authed_binary(
            reqwest::Method::GET,
            "/usage/export",
            &validated_query,
            MAX_CSV_BYTES,
            BINARY_DOWNLOAD_TIMEOUT,
        )
        .await?;
    let raw_bytes = resp.bytes;
    let content_type = resp.content_type;
    let safe_bytes = tauri::async_runtime::spawn_blocking(move || {
        validate_and_sanitize_usage_csv(&raw_bytes, content_type.as_deref())
    })
    .await
    .map_err(|e| {
        RelayError::with_reason(
            RelayErrorKind::Local,
            "FILE_SAVE_FAILED",
            format!("usage csv validation task failed: {e}"),
        )
    })??;
    let filename = sanitize_download_filename(resp.filename.as_deref(), "csv", "usage");
    if account.current_session_id().await.ok() != Some(session_id) {
        return Err(RelayError::session_expired());
    }
    save_bytes_with_dialog(app, filename, "CSV", &["csv"], safe_bytes).await
}

/// 保存对话框里的默认文件名：只留字母、数字、`-`、`_`、`.`，不以 `.` 开头，排除 Windows 保留名，结尾是 `.{extension}`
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
    let stem = stem.trim_end_matches('.');
    if stem.is_empty() || is_windows_reserved_stem(stem) {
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
        assert_eq!(csv_file_name("CON.csv"), "usage.csv");
        assert_eq!(csv_file_name("nul.backup.csv"), "usage.csv");
        assert_eq!(csv_file_name("COM1"), "usage.csv");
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
        assert_eq!(txt_file_name("PRN.txt"), "luchikey.txt");
    }

    #[test]
    fn verifies_invoice_magic_bytes_strictly() {
        assert_eq!(
            verify_invoice_magic("pdf", b"%PDF-1.7\n...", Some("application/pdf")).unwrap(),
            InvoiceFileFormat::Pdf
        );
        assert!(verify_invoice_magic("pdf", b"PK\x03\x04...", None).is_err());
        assert!(verify_invoice_magic("pdf", b"<?xml version=\"1.0\"?>", None).is_err());
        assert!(verify_invoice_magic("pdf", b"", None).is_err());

        assert_eq!(
            verify_invoice_magic("original", b"%PDF-1.4", Some("application/pdf")).unwrap(),
            InvoiceFileFormat::Pdf
        );
        assert_eq!(
            verify_invoice_magic(
                "original",
                b"PK\x03\x04ofd",
                Some("application/octet-stream")
            )
            .unwrap(),
            InvoiceFileFormat::OfdOrZip
        );
        assert_eq!(
            verify_invoice_magic(
                "original",
                b"\xEF\xBB\xBF  <?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<!-- invoice -->\n<EInvoice/>",
                Some("application/xml"),
            )
            .unwrap(),
            InvoiceFileFormat::Xml
        );
        assert_eq!(
            verify_invoice_magic("original", b"<EInvoice></EInvoice>", Some("text/xml")).unwrap(),
            InvoiceFileFormat::Xml
        );
        assert_eq!(
            verify_invoice_magic("original", b"<inv:Invoice id=\"1\"/>", None).unwrap(),
            InvoiceFileFormat::Xml
        );
        assert_eq!(
            verify_invoice_magic(
                "original",
                b"<!-- header comment -->\r\n<!-- second --><fp><item/></fp>",
                Some("application/xml"),
            )
            .unwrap(),
            InvoiceFileFormat::Xml
        );
        // Legitimate Chinese VAT e-invoice root tags, Chinese child tags, CDATA, and standard `&amp;`
        for valid_xml in [
            "<?xml version=\"1.0\" encoding=\"UTF-8\"?><EInvoiceData xmlns:xsi=\"http://www.w3.org/2001/XMLSchema-instance\"><SellerInformation><销方名称>北京 A &amp; B 科技有限公司</销方名称></SellerInformation></EInvoiceData>",
            "<?xml version=\"1.0\" encoding=\"UTF-8\"?><VatInvoice><Item name=\"A &amp; B\" note=\"MetaData:2026\"/></VatInvoice>",
            "<?xml version=\"1.0\" encoding=\"UTF-8\"?><InvoiceData><Header><![CDATA[备注: 满100>50 & 无脚本]]></Header></InvoiceData>",
            "<?xml version=\"1.0\" encoding=\"UTF-8\"?><InvoiceInfo><Code>0123456789</Code></InvoiceInfo>",
            "<?xml version=\"1.0\" encoding=\"UTF-8\"?><Kp><Fpxx><Zsl>1</Zsl></Fpxx></Kp>",
            "<?xml version=\"1.0\" encoding=\"UTF-8\"?><OFD Version=\"1.1\"/>",
            "<?xml version=\"1.0\" encoding=\"UTF-8\"?><TaxSupervisionInfo><InvoiceNumber>26112000000012345678</InvoiceNumber></TaxSupervisionInfo>",
            "<?xml version=\"1.0\" encoding=\"UTF-8\"?><REQUEST_COMMON_FPKJ class=\"REQUEST_COMMON_FPKJ\"/>",
            "<?xml version=\"1.0\" encoding=\"UTF-8\"?><RESPONSE_COMMON_FPKJ class=\"RESPONSE_COMMON_FPKJ\"/>",
        ] {
            assert_eq!(
                verify_invoice_magic("original", valid_xml.as_bytes(), Some("application/xml"))
                    .unwrap_or_else(|e| panic!("valid Chinese VAT XML rejected: {valid_xml} => {e}")),
                InvoiceFileFormat::Xml
            );
        }
        // Reject HTML, SVG, script, XXE DOCTYPE/ENTITY, xml-stylesheet PI, namespaced active roots,
        // character-entity-encoded xmlns/URI XSS bypasses, inline event handlers,
        // bare <?xml?> without root, unknown roots after <?xml?>, non-UTF-8, and HTML/SVG Content-Type
        for (payload, ct) in [
            (
                b"<?xml version=\"1.0\" encoding=\"UTF-8\"?><EInvoice xmlns:x=\"http://www.w3.org/1999/&#x78;html\"><x:img src=\"x\" onerror=\"alert(1)\"/></EInvoice>"
                    .as_slice(),
                Some("application/xml"),
            ),
            (
                b"<?xml version=\"1.0\" encoding=\"UTF-8\"?><EInvoice xmlns:x=\"http://www.w3.org/1999/&#120;html\"><x:body onload=\"alert(1)\"/></EInvoice>"
                    .as_slice(),
                Some("application/xml"),
            ),
            (
                b"<?xml version=\"1.0\" encoding=\"UTF-8\"?><EInvoice xmlns:x=\"http://www.w3.org/2000/&#x73;vg\"><x:animate/></EInvoice>"
                    .as_slice(),
                Some("application/xml"),
            ),
            (
                b"<?xml version=\"1.0\"?><EInvoice xmlns:x=\"http://www.w3.org/1999/&amp;xhtml\"/>"
                    .as_slice(),
                Some("application/xml"),
            ),
            (
                b"<?xml version=\"1.0\"?><EInvoice title=\">\" xmlns:x=\"http://www.w3.org/1999/&#x78;html\"><x:img/></EInvoice>"
                    .as_slice(),
                Some("application/xml"),
            ),
            (
                b"<?xml version=\"1.0\"?><EInvoice><x:img src=\"x\" onerror=\"alert(1)\"/></EInvoice>"
                    .as_slice(),
                Some("application/xml"),
            ),
            (
                b"<?xml version=\"1.0\"?><EInvoice><item href=\"java&#x73;cript:alert(1)\"/></EInvoice>"
                    .as_slice(),
                Some("application/xml"),
            ),
            (
                b"<?xml version=\"1.0\"?><EInvoice xmlns:xlink=\"http://www.w3.org/1999/xlink\"><a xlink:href=\"https://evil.example\"/></EInvoice>"
                    .as_slice(),
                Some("application/xml"),
            ),
            (
                b"<?xml version=\"1.0\"?><EInvoice><item href=\"data:text/html,&lt;script&gt;alert(1)&lt;/script&gt;\"/></EInvoice>"
                    .as_slice(),
                Some("application/xml"),
            ),
            (b"not-an-invoice".as_slice(), None),
            (b"<?xml version=\"1.0\"?>".as_slice(), Some("application/xml")),
            (
                b"\xEF\xBB\xBF  <?xml version=\"1.0\"?>   ".as_slice(),
                Some("application/xml"),
            ),
            (
                b"<?xml version=\"1.0\"?><arbitrary/>".as_slice(),
                Some("application/xml"),
            ),
            (
                b"<?xml version=\"1.0\"?><s:svg xmlns:s=\"http://www.w3.org/2000/svg\" onload=\"alert(1)\"/>"
                    .as_slice(),
                Some("application/xml"),
            ),
            (
                b"<?xml version=\"1.0\"?><x:html xmlns:x=\"http://www.w3.org/1999/xhtml\"><x:script>alert(1)</x:script></x:html>"
                    .as_slice(),
                Some("application/xml"),
            ),
            (
                b"<?xml version=\"1.0\"?><?xml-stylesheet type=\"text/xsl\" href=\"https://evil.example/p.xsl\"?><EInvoice/>"
                    .as_slice(),
                Some("application/xml"),
            ),
            (
                b"<?xml-stylesheet type=\"text/xsl\" href=\"evil.xsl\"?><EInvoice/>".as_slice(),
                Some("application/xml"),
            ),
            (
                b"<?xml version=\"1.0\"?><EInvoice xmlns:x=\"http://www.w3.org/2000/svg\"><x:rect/></EInvoice>"
                    .as_slice(),
                Some("application/xml"),
            ),
            (
                b"<?xml version=\"1.0\"?><EInvoice><ns:script>1</ns:script></EInvoice>".as_slice(),
                Some("application/xml"),
            ),
            (
                b"<?xml version=\"1.0\"?><!-- unclosed comment <EInvoice/>".as_slice(),
                Some("application/xml"),
            ),
            (
                b"<?xml version=\"1.0\"?><:Invoice/>".as_slice(),
                Some("application/xml"),
            ),
            (
                b"<?xml version=\"1.0\"?><a:b:Invoice/>".as_slice(),
                Some("application/xml"),
            ),
            (
                b"<?xml version=\"1.0\"?><EInvoice>\0</EInvoice>".as_slice(),
                Some("application/xml"),
            ),
            (b"<!DOCTYPE html><html><body>x</body></html>".as_slice(), None),
            (b"<html><script>alert(1)</script></html>".as_slice(), None),
            (b"<SVG onload=alert(1)/>".as_slice(), None),
            (
                b"<?xml version=\"1.0\"?><svg xmlns=\"http://www.w3.org/2000/svg\"/>".as_slice(),
                Some("application/xml"),
            ),
            (
                b"<?xml version=\"1.0\"?><!DOCTYPE x [<!ENTITY a SYSTEM \"file:///etc/passwd\">]><EInvoice/>"
                    .as_slice(),
                Some("application/xml"),
            ),
            (
                b"<?xml version=\"1.0\"?><EInvoice><script>1</script></EInvoice>".as_slice(),
                Some("application/xml"),
            ),
            (
                b"<?xml version=\"1.0\"?><EInvoice/>".as_slice(),
                Some("text/html; charset=utf-8"),
            ),
            (
                b"<?xml version=\"1.0\"?><EInvoice/>".as_slice(),
                Some("image/svg+xml"),
            ),
            (
                b"<?xml version=\"1.0\"?><EInvoice/>".as_slice(),
                Some("application/xhtml+xml"),
            ),
            (b"<unknownRoot/>".as_slice(), Some("application/xml")),
            (b"<?xml version=\"1.0\"?>\xff\xfe".as_slice(), Some("application/xml")),
        ] {
            assert_eq!(
                verify_invoice_magic("original", payload, ct)
                    .unwrap_err()
                    .reason
                    .as_deref(),
                Some("INVOICE_FILE_INVALID_MAGIC"),
                "must reject payload={payload:?} ct={ct:?}"
            );
        }
    }

    #[test]
    fn validates_and_neutralizes_usage_csv_exports() {
        // Reject JSON content type, empty, invalid UTF-8, JSON object envelope
        assert_eq!(
            validate_and_sanitize_usage_csv(b"a,b\n1,2\n", Some("application/json; charset=utf-8"))
                .unwrap_err()
                .kind,
            RelayErrorKind::UnexpectedResponse
        );
        assert_eq!(
            validate_and_sanitize_usage_csv(
                b"{\"code\":500,\"message\":\"err\"}",
                Some("text/plain")
            )
            .unwrap_err()
            .kind,
            RelayErrorKind::UnexpectedResponse
        );
        assert_eq!(
            validate_and_sanitize_usage_csv(b"   \r\n", Some("text/csv"))
                .unwrap_err()
                .kind,
            RelayErrorKind::UnexpectedResponse
        );
        assert_eq!(
            validate_and_sanitize_usage_csv(b"\xff\xfe", Some("text/csv"))
                .unwrap_err()
                .kind,
            RelayErrorKind::UnexpectedResponse
        );

        // Preserve UTF-8 BOM and neutralize RFC 4180 formula-injection cells
        let input = "\u{FEFF}Time,API Key Name,Model,Notes\r\n2026-12-20,=CMD|' /C calc'!A0,gpt-5,\"+1+1, \"\"quoted\"\"\"\r\n2026-12-20,-2+3,@SUM(A1),\"\tsecret\"\r\n2026-12-20,\"\rlead\",normal,\"  =1+1\"\r\n";
        let out =
            validate_and_sanitize_usage_csv(input.as_bytes(), Some("text/csv; charset=utf-8"))
                .unwrap();
        assert!(out.starts_with(&[0xEF, 0xBB, 0xBF]));
        let text = std::str::from_utf8(&out[3..]).unwrap();
        assert_eq!(
            text,
            "Time,API Key Name,Model,Notes\r\n2026-12-20,'=CMD|' /C calc'!A0,gpt-5,\"'+1+1, \"\"quoted\"\"\"\r\n2026-12-20,'-2+3,'@SUM(A1),\"'\tsecret\"\r\n2026-12-20,\"'\rlead\",normal,\"'  =1+1\"\r\n"
        );

        // Input without BOM must still receive a leading UTF-8 BOM for Windows Excel compatibility
        let no_bom_input = "Time,API Key Name,Billing Mode\r\n2026-12-27,主账号密钥,按量计费\r\n";
        let no_bom_out =
            validate_and_sanitize_usage_csv(no_bom_input.as_bytes(), Some("text/csv")).unwrap();
        assert!(no_bom_out.starts_with(&[0xEF, 0xBB, 0xBF]));
        assert_eq!(std::str::from_utf8(&no_bom_out[3..]).unwrap(), no_bom_input);
    }

    #[test]
    fn sanitizes_download_filenames_and_serializes_saved_result() {
        assert_eq!(
            sanitize_download_filename(Some("发票_INV20261220.pdf"), "pdf", "invoice-1"),
            "发票_INV20261220.pdf"
        );
        assert_eq!(
            sanitize_download_filename(Some("../../evil/..\\..\\secret:*.pdf"), "pdf", "invoice-1"),
            "secret.pdf"
        );
        assert_eq!(
            sanitize_download_filename(Some("CON.pdf"), "pdf", "invoice-9"),
            "invoice-9.pdf"
        );
        assert_eq!(
            sanitize_download_filename(Some("CON.txt.pdf"), "pdf", "invoice-9"),
            "invoice-9.pdf"
        );
        assert_eq!(
            sanitize_download_filename(Some("nul.backup.csv"), "csv", "usage"),
            "usage.csv"
        );
        assert_eq!(
            sanitize_download_filename(Some("usage_2026.CSV"), "csv", "usage"),
            "usage_2026.csv"
        );
        assert_eq!(
            sanitize_download_filename(None, "ofd", "invoice-5-original"),
            "invoice-5-original.ofd"
        );

        let cancelled = serde_json::to_value(SavedFileResult {
            saved: false,
            path: None,
            filename: "invoice-1.pdf".into(),
        })
        .unwrap();
        assert_eq!(cancelled["saved"], false);
        assert!(cancelled.get("path").is_none());
        assert_eq!(cancelled["filename"], "invoice-1.pdf");

        let saved = serde_json::to_value(SavedFileResult {
            saved: true,
            path: Some("/tmp/invoice-1.pdf".into()),
            filename: "invoice-1.pdf".into(),
        })
        .unwrap();
        assert_eq!(saved["saved"], true);
        assert_eq!(saved["path"], "/tmp/invoice-1.pdf");
    }

    #[test]
    fn auto_probe_winner_sync_routes_without_pinning() {
        let health = crate::proxy::forwarder::LuchiKeyDomainHealth::new();
        let t0 = Instant::now();

        // Start with a manual pin to .com (idx 4 in unified 5-domain ring).
        health.apply_preferred_origin(Some("https://sub2api.luchikey.com"));
        assert_eq!(health.active_index_for("sub2api"), Some(4));
        health.reset();
        assert_eq!(
            health.active_index_for("sub2api"),
            Some(4),
            "manual pin must survive reset()"
        );

        // Switch to Auto mode: clear pin, then sync a non-primary probe winner (sub2api.luchi.cc, idx 1).
        health.clear_preferred_origin();
        sync_auto_probe_winner(
            &health,
            Some("https://luchikeyai.com"),
            "https://sub2api.luchi.cc",
            t0,
        );
        assert_eq!(health.active_index_for("sub2api"), Some(1));

        // Immediate requests should route to winner first.
        let immediate = health.plan_order_at("sub2api", 0, t0);
        assert_eq!(immediate.order[0], 1);
        assert!(!immediate.probe_primary);
        drop(immediate);

        // After failover TTL, Auto mode must probe primary (idx 0) first (proving pinned_index == None).
        let after_ttl = health.plan_order_at(
            "sub2api",
            0,
            t0 + crate::proxy::forwarder::LUCHIKEY_FAILOVER_TTL,
        );
        assert_eq!(after_ttl.order[0], 0);
        assert!(after_ttl.probe_primary);
        drop(after_ttl);

        // OS resume / proxy reset must clear the unpinned Auto entry.
        health.reset();
        assert_eq!(health.active_index_for("sub2api"), None);
    }

    #[test]
    fn auto_probe_winner_primary_leaves_health_unpinned() {
        let health = crate::proxy::forwarder::LuchiKeyDomainHealth::new();
        let t0 = Instant::now();

        health.apply_preferred_origin(Some("https://app.luchikey.org"));
        assert_eq!(health.active_index_for("sub2api"), Some(2));

        health.clear_preferred_origin();
        sync_auto_probe_winner(
            &health,
            Some("https://luchikeyai.com"),
            "https://luchikeyai.com",
            t0,
        );
        assert_eq!(health.active_index_for("sub2api"), None);
        let plan = health.plan_order_at("sub2api", 0, t0);
        assert_eq!(plan.order[0], 0);
    }

    #[test]
    fn saved_invoice_path_allowlist_scopes_by_session_and_extension() {
        let dir = tempfile::tempdir().unwrap();
        let allowed_file = dir.path().join("invoice-88.pdf");
        let exe_file = dir.path().join("invoice-88.exe");
        let other_file = dir.path().join("other.pdf");
        std::fs::write(&allowed_file, b"%PDF-1.7\n").unwrap();
        std::fs::write(&exe_file, b"MZ").unwrap();
        std::fs::write(&other_file, b"%PDF-1.7\n").unwrap();

        let store = Mutex::new(VecDeque::new());
        record_saved_invoice_path_in(&store, 10, &allowed_file);
        record_saved_invoice_path_in(&store, 10, &exe_file);

        // Matching session + safe extension succeeds for open (!reveal) and reveal
        let resolved = resolve_saved_invoice_path_in(
            &store,
            10,
            allowed_file.to_string_lossy().as_ref(),
            false,
        )
        .expect("recorded file must be allowed for owning session");
        assert_eq!(resolved, normalize_saved_invoice_path(&allowed_file));

        // Different session MUST be rejected (prevents cross-account leak)
        assert!(
            resolve_saved_invoice_path_in(
                &store,
                11,
                allowed_file.to_string_lossy().as_ref(),
                false
            )
            .is_err(),
            "different session must not open another session's invoice"
        );
        assert!(
            resolve_saved_invoice_path_in(
                &store,
                11,
                allowed_file.to_string_lossy().as_ref(),
                true
            )
            .is_err(),
            "different session must not reveal another session's invoice"
        );

        // Unsafe extension MUST be rejected when !reveal, allowed when reveal == true
        assert!(
            resolve_saved_invoice_path_in(&store, 10, exe_file.to_string_lossy().as_ref(), false)
                .is_err(),
            "non-invoice extension must not be executed directly"
        );
        assert!(
            resolve_saved_invoice_path_in(&store, 10, exe_file.to_string_lossy().as_ref(), true)
                .is_ok(),
            "revealing in file manager is allowed for recorded path"
        );

        assert!(
            resolve_saved_invoice_path_in(&store, 10, other_file.to_string_lossy().as_ref(), false)
                .is_err(),
            "unrecorded file must be rejected"
        );
        assert!(resolve_saved_invoice_path_in(&store, 10, "", false).is_err());
        assert!(resolve_saved_invoice_path_in(&store, 10, "foo\nbar", false).is_err());

        // Deleting the recorded file must return FILE_NOT_FOUND
        std::fs::remove_file(&allowed_file).unwrap();
        let err = resolve_saved_invoice_path_in(
            &store,
            10,
            allowed_file.to_string_lossy().as_ref(),
            false,
        )
        .unwrap_err();
        assert_eq!(err.reason.as_deref(), Some("FILE_NOT_FOUND"));
    }

    #[test]
    #[serial_test::serial]
    fn persist_relay_preferred_origin_mutates_atomically_without_clobbering_other_fields() {
        let _home = crate::test_support::TempUserHome::new();
        crate::settings::update_settings(crate::settings::AppSettings {
            language: Some("en".to_string()),
            current_provider_claude: Some("claude-pinned".to_string()),
            ..Default::default()
        })
        .expect("seed settings");

        persist_relay_preferred_origin(Some("https://sub2api.luchikey.cn".to_string()));
        let after = crate::settings::get_settings();
        assert_eq!(
            after.relay_preferred_origin.as_deref(),
            Some("https://sub2api.luchikey.cn")
        );
        assert_eq!(after.language.as_deref(), Some("en"));
        assert_eq!(
            after.current_provider_claude.as_deref(),
            Some("claude-pinned")
        );

        persist_relay_preferred_origin(None);
        let cleared = crate::settings::get_settings();
        assert_eq!(cleared.relay_preferred_origin, None);
        assert_eq!(
            cleared.current_provider_claude.as_deref(),
            Some("claude-pinned")
        );
    }
}
