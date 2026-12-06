//! LuchiKey Studio（生图 / 对话）一键免密跳转。
//!
//! 桌面端用自己的会话向网关申请一次性 45 秒 `handoff` 换票码，在系统浏览器里打开
//! `https://image.luchikey.com/?handoff=...` 或 `https://chat.luchikey.com/?handoff=...`。
//!
//! 换票码是强凭证（45 秒内可换出一个完整的网页会话），所以走强类型命令而不是通用
//! `relay_call`：前端拿不到 `code`，日志也绝不打印带 query 的完整链接。

use serde::{Deserialize, Serialize};
use serde_json::json;
use url::Url;

use super::client::ApiRequest;
use super::error::{RelayError, RelayErrorKind};
use super::RelayAccount;

/// 生图工作台 / 对话工作台 / 网页控制台。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum StudioTarget {
    Image,
    Chat,
    Console,
}

impl StudioTarget {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Image => "image",
            Self::Chat => "chat",
            Self::Console => "console",
        }
    }

    pub fn origin(self) -> &'static str {
        match self {
            Self::Image => crate::edition::IMAGE_STUDIO_URL,
            Self::Chat => crate::edition::CHAT_STUDIO_URL,
            Self::Console => crate::edition::HOME_URL,
        }
    }

    fn origin_for_host(self, relay_origin: &str) -> String {
        crate::edition::map_url_for_host(self.origin(), Some(relay_origin))
    }

    fn fallback_url(self, relay_origin: &str) -> String {
        let origin = self.origin_for_host(relay_origin);
        Url::parse(&origin)
            .map(|url| url.to_string())
            .unwrap_or_else(|_| format!("{}/", origin.trim_end_matches('/')))
    }
}

/// 打开工作台的结果：要么带一次性换票码免密登录，要么降级只打开站点首页。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum StudioOpenKind {
    SignedIn,
    Plain,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StudioOpenOutcome {
    pub outcome: StudioOpenKind,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fallback_kind: Option<RelayErrorKind>,
}

/// 网关签发的一次性换票码，手写 `Debug` 绝不打印 `code`。
#[derive(Deserialize)]
struct StudioHandoff {
    code: String,
    #[serde(default)]
    #[allow(dead_code)]
    expires_in: Option<i64>,
}

impl std::fmt::Debug for StudioHandoff {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("StudioHandoff")
            .field("code", &"[redacted]")
            .finish()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum HandoffCodeCheck {
    Valid,
    LooksLikeApiKey,
    Malformed,
}

/// 检查换票码格式：16-128 个 `[A-Za-z0-9_-]`；`sk-` 开头会被工作台误认成 API Key。
fn check_handoff_code(code: &str) -> HandoffCodeCheck {
    let valid_chars = (16..=128).contains(&code.len())
        && code
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
    if !valid_chars {
        return HandoffCodeCheck::Malformed;
    }
    if code.starts_with("sk-") {
        return HandoffCodeCheck::LooksLikeApiKey;
    }
    HandoffCodeCheck::Valid
}

fn build_handoff_url(
    target: StudioTarget,
    code: &str,
    relay_origin: &str,
) -> Result<String, RelayError> {
    let origin = target.origin_for_host(relay_origin);
    let mut url = Url::parse(&origin)
        .map_err(|e| RelayError::new(RelayErrorKind::Local, format!("bad studio origin: {e}")))?;
    url.query_pairs_mut().append_pair("handoff", code);
    Ok(url.to_string())
}

/// 严格校验控制台站内相对跳转路径（防开放重定向）：必须以单个 `/` 开头，不含 `//`、`\` 或控制字符。
pub(crate) fn sanitize_console_next_path(raw: Option<&str>) -> Option<String> {
    let trimmed = raw?.trim();
    if trimmed.is_empty()
        || !trimmed.starts_with('/')
        || trimmed.starts_with("//")
        || trimmed.contains('\\')
        || trimmed.chars().any(char::is_control)
        || trimmed.len() > 512
    {
        return None;
    }
    Some(trimmed.to_string())
}

fn build_console_sso_url(origin: &str, code: &str, next: Option<&str>) -> Result<Url, RelayError> {
    let base = Url::parse(origin)
        .map_err(|e| RelayError::new(RelayErrorKind::Local, format!("bad console origin: {e}")))?;
    let mut url = base.join("/desktop-auth/console").map_err(|e| {
        RelayError::new(RelayErrorKind::Local, format!("bad console sso path: {e}"))
    })?;
    {
        let mut pairs = url.query_pairs_mut();
        pairs.append_pair("code", code);
        if let Some(next_path) = sanitize_console_next_path(next) {
            pairs.append_pair("next", &next_path);
        }
    }
    Ok(url)
}

fn can_fallback_plain(kind: RelayErrorKind) -> bool {
    matches!(
        kind,
        RelayErrorKind::Forbidden
            | RelayErrorKind::NotFound
            | RelayErrorKind::RateLimited
            | RelayErrorKind::Server
            | RelayErrorKind::Timeout
            | RelayErrorKind::UnexpectedResponse
    )
}

impl RelayAccount {
    /// 申请工作台一次性换票码并用系统浏览器打开。
    pub async fn open_studio(
        &self,
        app: &tauri::AppHandle,
        target: StudioTarget,
    ) -> Result<StudioOpenOutcome, RelayError> {
        self.open_studio_with_async(target, |url| {
            let app = app.clone();
            let url = url.to_string();
            async move {
                tokio::task::spawn_blocking(move || crate::host_open::open_url(&app, &url))
                    .await
                    .map_err(|e| e.to_string())?
            }
        })
        .await
    }

    #[cfg(test)]
    pub(crate) async fn open_studio_with<F>(
        &self,
        target: StudioTarget,
        mut open_url: F,
    ) -> Result<StudioOpenOutcome, RelayError>
    where
        F: FnMut(&str) -> Result<(), String>,
    {
        self.open_studio_with_async(target, |url| {
            let result = open_url(url);
            async move { result }
        })
        .await
    }

    async fn open_studio_with_async<F, Fut>(
        &self,
        target: StudioTarget,
        mut open_url: F,
    ) -> Result<StudioOpenOutcome, RelayError>
    where
        F: FnMut(&str) -> Fut,
        Fut: std::future::Future<Output = Result<(), String>>,
    {
        let open_failed = |err: String, relay_origin: &str| {
            // 只记录裸站点地址，绝不带一次性换票码
            let bare = target.fallback_url(relay_origin);
            log::warn!(
                "failed to open studio at {bare}: {}",
                crate::error_for_log(&err)
            );
            RelayError::with_reason(
                RelayErrorKind::Local,
                "STUDIO_OPEN_FAILED",
                format!("failed to open studio at {bare}"),
            )
        };
        if matches!(target, StudioTarget::Console) {
            return Err(RelayError::with_reason(
                RelayErrorKind::InvalidRequest,
                "STUDIO_TARGET_UNSUPPORTED",
                "console target must use relay console window",
            ));
        }
        match self.mint_handoff_code(target).await {
            Ok((code, session_id)) => {
                let active_origin = self.client.effective_origin().to_string();
                // 发码和真正调系统浏览器之间若发生切号或退出，不再用旧账号的一次性链接打开工作台
                let still_same_session = {
                    let state = self.state.lock().await;
                    state
                        .session
                        .as_ref()
                        .is_some_and(|session| session.id() == session_id)
                };
                if !still_same_session {
                    return Err(RelayError::new(
                        RelayErrorKind::SessionExpired,
                        "signed in to another account meanwhile",
                    ));
                }
                let handoff_url = build_handoff_url(target, &code, &active_origin)?;
                let opened = open_url(&handoff_url).await;
                drop(handoff_url);
                drop(code);
                if let Err(err) = opened {
                    return Err(open_failed(err, &active_origin));
                }
                Ok(StudioOpenOutcome {
                    outcome: StudioOpenKind::SignedIn,
                    fallback_kind: None,
                })
            }
            Err(error) if can_fallback_plain(error.kind) => {
                let active_origin = self.client.effective_origin();
                let fallback_url = target.fallback_url(active_origin);
                if let Err(err) = open_url(&fallback_url).await {
                    return Err(open_failed(err, active_origin));
                }
                Ok(StudioOpenOutcome {
                    outcome: StudioOpenKind::Plain,
                    fallback_kind: Some(error.kind),
                })
            }
            Err(error) => Err(error),
        }
    }

    /// 申请控制台一次性免密登录链接（`${HOME_URL}/desktop-auth/console?code=...&next=...`）。
    /// 未登录或网关尚不支持 `console` target 时返回 `None`，由调用方静默降级为原控制台地址。
    pub async fn console_handoff_url(&self, next_path: Option<&str>) -> Option<Url> {
        let (code, session_id) = match self.mint_handoff_code(StudioTarget::Console).await {
            Ok(pair) => pair,
            Err(err) => {
                log::debug!(
                    "console SSO handoff unavailable, falling back to plain console URL: {}",
                    crate::error_for_log(&err.to_string())
                );
                return None;
            }
        };
        let still_same_session = {
            let state = self.state.lock().await;
            state
                .session
                .as_ref()
                .is_some_and(|session| session.id() == session_id)
        };
        if !still_same_session {
            return None;
        }
        build_console_sso_url(self.client.effective_origin(), &code, next_path).ok()
    }

    async fn mint_handoff_code(&self, target: StudioTarget) -> Result<(String, u64), RelayError> {
        for attempt in 0..2 {
            let request =
                ApiRequest::post("/auth/studio-handoff", json!({ "target": target.as_str() }));
            let (handoff, session_id): (StudioHandoff, u64) =
                self.authed_with_session(request).await?;
            match check_handoff_code(&handoff.code) {
                HandoffCodeCheck::Valid => return Ok((handoff.code, session_id)),
                HandoffCodeCheck::LooksLikeApiKey if attempt == 0 => {
                    log::warn!("studio handoff code starts with sk-; retrying once");
                    continue;
                }
                HandoffCodeCheck::LooksLikeApiKey | HandoffCodeCheck::Malformed => {
                    return Err(RelayError::new(
                        RelayErrorKind::UnexpectedResponse,
                        "invalid studio handoff code",
                    ));
                }
            }
        }
        Err(RelayError::new(
            RelayErrorKind::UnexpectedResponse,
            "invalid studio handoff code",
        ))
    }
}

#[cfg(test)]
mod unit_tests {
    use super::*;

    #[test]
    fn validates_handoff_code_format_and_sk_prefix() {
        assert_eq!(
            check_handoff_code("abcdef0123456789_-XY"),
            HandoffCodeCheck::Valid
        );
        assert_eq!(
            check_handoff_code("sk-0123456789abcdef"),
            HandoffCodeCheck::LooksLikeApiKey
        );
        for bad in [
            "",
            "too_short_15chr",
            &"a".repeat(129),
            "bad+slash/char=1234",
            "has space 12345678",
        ] {
            assert_eq!(
                check_handoff_code(bad),
                HandoffCodeCheck::Malformed,
                "{bad}"
            );
        }
    }

    #[test]
    fn builds_handoff_url_using_url_query_builder() {
        let img = build_handoff_url(
            StudioTarget::Image,
            "handoff_token_012345",
            crate::edition::HOME_URL,
        )
        .unwrap();
        assert_eq!(
            img,
            "https://image.luchikey.com/?handoff=handoff_token_012345"
        );
        let chat = build_handoff_url(
            StudioTarget::Chat,
            "handoff_token_012345",
            crate::edition::HOME_URL,
        )
        .unwrap();
        assert_eq!(
            chat,
            "https://chat.luchikey.com/?handoff=handoff_token_012345"
        );
        let img_cn = build_handoff_url(
            StudioTarget::Image,
            "handoff_token_012345",
            crate::edition::HOME_CN_URL,
        )
        .unwrap();
        assert_eq!(
            img_cn,
            "https://image.luchikey.cn/?handoff=handoff_token_012345"
        );
    }

    #[test]
    fn handoff_debug_never_prints_code() {
        let handoff = StudioHandoff {
            code: "secret-handoff-code-value".into(),
            expires_in: Some(45),
        };
        let printed = format!("{handoff:?}");
        assert!(!printed.contains("secret-handoff-code-value"));
        assert!(printed.contains("[redacted]"));
    }

    #[test]
    fn console_sso_url_validates_next_path_and_blocks_open_redirect() {
        assert_eq!(
            sanitize_console_next_path(Some(" /keys?tab=active ")).as_deref(),
            Some("/keys?tab=active")
        );
        for bad in [
            "",
            "   ",
            "keys",
            "//evil.example/keys",
            "https://evil.example/keys",
            "/keys\\evil",
            "/keys\r\nSet-Cookie: a=b",
        ] {
            assert_eq!(sanitize_console_next_path(Some(bad)), None, "{bad:?}");
        }

        let sso = build_console_sso_url(
            StudioTarget::Console.origin(),
            "handoff_token_012345",
            Some("/keys"),
        )
        .unwrap();
        assert_eq!(sso.path(), "/desktop-auth/console");
        let params: std::collections::HashMap<String, String> = sso
            .query_pairs()
            .map(|(k, v)| (k.into_owned(), v.into_owned()))
            .collect();
        assert_eq!(
            params.get("code").map(String::as_str),
            Some("handoff_token_012345")
        );
        assert_eq!(params.get("next").map(String::as_str), Some("/keys"));
    }

    #[test]
    fn studio_target_origin_for_host_maps_all_targets_without_cross_mapping_console() {
        assert_eq!(
            StudioTarget::Image.origin_for_host("https://sub2api.luchikey.cn"),
            "https://image.luchikey.cn"
        );
        assert_eq!(
            StudioTarget::Chat.origin_for_host("https://sub2api.luchikey.cn"),
            "https://chat.luchikey.cn"
        );
        assert_eq!(
            StudioTarget::Console.origin_for_host("https://sub2api.luchikey.cn"),
            "https://sub2api.luchikey.cn"
        );
        assert_eq!(
            StudioTarget::Console.origin_for_host("https://sub2api.luchikey.com"),
            "https://sub2api.luchikey.com"
        );
    }
}
