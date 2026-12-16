//! 登录（邮箱 + 密码 + 图形验证码）、两步验证、退出登录。
//!
//! 图形验证码是一次性的：不管登录成功与否都会被用掉，前端每次失败后都要换一张。

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::client::ApiRequest;
use super::error::{RelayError, RelayErrorKind};
use super::session::{check_tokens, AccountStatus};
use super::types::{
    AgreementDocument, AuthTokens, CaptchaChallenge, LoginAgreement, PublicSettings,
    TwoFactorChallenge,
};
use super::RelayAccount;

const MAX_EMAIL_LEN: usize = 254;
const MAX_PASSWORD_LEN: usize = 256;
const MAX_CAPTCHA_ID_LEN: usize = 128;
const MAX_CAPTCHA_ANSWER_LEN: usize = 16;
/// 验证码图片是一张小 PNG 的 data URL
const MAX_CAPTCHA_IMAGE_LEN: usize = 512 * 1024;
const TOTP_DIGITS: usize = 6;
/// 协议最多这么多份、每份这么长（线上是 5 份、每份两三千字）
const MAX_AGREEMENT_DOCUMENTS: usize = 20;
const MAX_AGREEMENT_CHARS: usize = 100_000;
const MAX_AGREEMENT_TITLE_CHARS: usize = 100;

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoginInput {
    pub email: String,
    pub password: String,
    pub captcha_id: String,
    pub captcha_answer: String,
}

/// 不把密码打进日志
impl std::fmt::Debug for LoginInput {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("LoginInput")
            .field("email", &self.email)
            .field("password", &"<redacted>")
            .field("captcha_id", &self.captcha_id)
            .finish_non_exhaustive()
    }
}

impl LoginInput {
    fn validate(&self) -> Result<(), RelayError> {
        let email = self.email.trim();
        let email_ok = (3..=MAX_EMAIL_LEN).contains(&email.len())
            && email.contains('@')
            && !email.chars().any(|c| c.is_whitespace() || c.is_control());
        if !email_ok {
            return Err(RelayError::invalid_input("invalid email"));
        }
        if self.password.is_empty() || self.password.chars().count() > MAX_PASSWORD_LEN {
            return Err(RelayError::invalid_input("invalid password"));
        }
        let captcha_id = self.captcha_id.trim();
        let id_ok = !captcha_id.is_empty()
            && captcha_id.len() <= MAX_CAPTCHA_ID_LEN
            && captcha_id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
        if !id_ok {
            return Err(RelayError::new(
                RelayErrorKind::CaptchaInvalid,
                "invalid captcha id",
            ));
        }
        let answer = self.captcha_answer.trim();
        let answer_ok = !answer.is_empty()
            && answer.len() <= MAX_CAPTCHA_ANSWER_LEN
            && answer.bytes().all(|b| b.is_ascii_alphanumeric());
        if !answer_ok {
            return Err(RelayError::new(
                RelayErrorKind::CaptchaInvalid,
                "invalid captcha answer",
            ));
        }
        Ok(())
    }
}

/// 登录这一步的结果
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum LoginOutcome {
    SignedIn {
        account: AccountStatus,
    },
    /// 密码对了，账号开了两步验证：接着输 6 位验证码
    #[serde(rename_all = "camelCase")]
    TwoFactorRequired {
        email_masked: String,
    },
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LogoutOutcome {
    /// 网关那边的会话也注销了；失败不影响本机退出（访问令牌到期前仍有效，网关不提供单个吊销）
    pub server_signed_out: bool,
}

/// 恢复码：8 位字母数字，网关给的写法是 `XXXX-XXXX`（中间的短横可有可无）
const RECOVERY_CODE_CHARS: usize = 8;

/// 两步验证码：去掉空格后是 6 位数字（认证器上的码），或者 8 位字母数字的恢复码（可以带一个
/// 短横，大小写都行，发给网关时转成大写；网关登录这一步两种都认，恢复码用一次就作废）。
fn normalize_totp(code: &str) -> Result<String, RelayError> {
    let compact: String = code.chars().filter(|c| !c.is_whitespace()).collect();
    if compact.len() == TOTP_DIGITS && compact.bytes().all(|b| b.is_ascii_digit()) {
        return Ok(compact);
    }
    let recovery: String = compact.chars().filter(|c| *c != '-').collect();
    let dashes = compact.len() - recovery.len();
    let recovery_shaped = recovery.len() == RECOVERY_CODE_CHARS
        && recovery.bytes().all(|b| b.is_ascii_alphanumeric())
        && (dashes == 0 || (dashes == 1 && compact.as_bytes().get(4) == Some(&b'-')));
    if recovery_shaped {
        return Ok(recovery.to_ascii_uppercase());
    }
    Err(RelayError::new(
        RelayErrorKind::TwoFactorInvalid,
        "the code must be 6 digits or a recovery code",
    ))
}

/// 不带 serde 的原文：里面可能有回应里的值（令牌）
fn unexpected(error: serde_json::Error) -> RelayError {
    RelayError::new(
        RelayErrorKind::UnexpectedResponse,
        format!("unexpected login response ({:?})", error.classify()),
    )
}

/// 只留标题和正文都在的协议，过长的截断（只是显示用）。
fn agreement_from(settings: PublicSettings) -> LoginAgreement {
    let documents: Vec<AgreementDocument> = settings
        .login_agreement_documents
        .into_iter()
        .filter(|doc| !doc.title.trim().is_empty() && !doc.content_md.trim().is_empty())
        .take(MAX_AGREEMENT_DOCUMENTS)
        .map(|doc| AgreementDocument {
            id: doc.id.chars().take(64).collect(),
            title: doc
                .title
                .trim()
                .chars()
                .take(MAX_AGREEMENT_TITLE_CHARS)
                .collect(),
            content_md: doc.content_md.chars().take(MAX_AGREEMENT_CHARS).collect(),
        })
        .collect();
    LoginAgreement {
        // 开着却一份文档都没有：没东西可同意，按没开处理
        enabled: settings.login_agreement_enabled && !documents.is_empty(),
        mode: settings.login_agreement_mode,
        revision: settings.login_agreement_revision.chars().take(64).collect(),
        updated_at: settings
            .login_agreement_updated_at
            .chars()
            .take(32)
            .collect(),
        documents,
    }
}

impl RelayAccount {
    /// 登录前要勾选同意的协议（网关公开设置里的，和网页版登录页同一份）。
    pub async fn login_agreement(&self) -> Result<LoginAgreement, RelayError> {
        let settings: PublicSettings = self
            .client
            .send(&ApiRequest::get("/settings/public"), None)
            .await?;
        Ok(agreement_from(settings))
    }

    /// 换一张图形验证码（5 分钟内有效，用一次就作废）。
    pub async fn captcha(&self) -> Result<CaptchaChallenge, RelayError> {
        let challenge: CaptchaChallenge = self
            .client
            .send(&ApiRequest::get("/auth/login-captcha"), None)
            .await?;
        let looks_right = !challenge.captcha_id.is_empty()
            && challenge.captcha_id.len() <= MAX_CAPTCHA_ID_LEN
            && challenge.image_data_url.starts_with("data:image/")
            && challenge.image_data_url.len() <= MAX_CAPTCHA_IMAGE_LEN;
        if !looks_right {
            return Err(RelayError::new(
                RelayErrorKind::UnexpectedResponse,
                "unexpected captcha response",
            ));
        }
        Ok(challenge)
    }

    /// 用邮箱、密码和图形验证码登录。开了两步验证的账号先返回 [`LoginOutcome::TwoFactorRequired`]。
    pub async fn login(&self, input: LoginInput) -> Result<LoginOutcome, RelayError> {
        input.validate()?;
        let body = json!({
            "email": input.email.trim(),
            "password": input.password,
            "captcha_id": input.captcha_id.trim(),
            "captcha_answer": input.captcha_answer.trim(),
        });
        let data: Value = self
            .client
            .send(&ApiRequest::post("/auth/login", body), None)
            .await?;

        if data.get("requires_2fa").and_then(Value::as_bool) == Some(true) {
            let challenge: TwoFactorChallenge = serde_json::from_value(data).map_err(unexpected)?;
            if challenge.temp_token.is_empty() {
                return Err(RelayError::new(
                    RelayErrorKind::UnexpectedResponse,
                    "two-factor challenge without a token",
                ));
            }
            self.ensure_loaded_async().await;
            self.state.lock().await.pending_two_factor = Some(challenge.temp_token);
            return Ok(LoginOutcome::TwoFactorRequired {
                email_masked: challenge.user_email_masked,
            });
        }
        let tokens: AuthTokens = serde_json::from_value(data).map_err(unexpected)?;
        check_tokens(&tokens)?;
        Ok(LoginOutcome::SignedIn {
            account: self.establish_async(tokens, None).await?,
        })
    }

    /// 输入两步验证码完成登录。验证码错可以重输；这一步过期了要重新输密码。
    pub async fn login_two_factor(&self, code: &str) -> Result<LoginOutcome, RelayError> {
        let code = normalize_totp(code)?;
        let temp_token = self
            .state
            .lock()
            .await
            .pending_two_factor
            .clone()
            .ok_or_else(|| {
                RelayError::new(
                    RelayErrorKind::TwoFactorExpired,
                    "no sign-in is waiting for a code",
                )
            })?;
        let body = json!({ "temp_token": temp_token, "totp_code": code });
        let result = self
            .client
            .send::<AuthTokens>(&ApiRequest::post("/auth/login/2fa", body), None)
            .await;

        match result {
            Ok(tokens) => match check_tokens(&tokens) {
                Ok(()) => Ok(LoginOutcome::SignedIn {
                    account: self.establish_async(tokens, Some(&temp_token)).await?,
                }),
                Err(error) => {
                    let mut state = self.state.lock().await;
                    if state.pending_two_factor.as_deref() == Some(temp_token.as_str()) {
                        state.pending_two_factor = None;
                    }
                    Err(error)
                }
            },
            Err(error) if error.kind == RelayErrorKind::TwoFactorExpired => {
                let mut state = self.state.lock().await;
                if state.pending_two_factor.as_deref() == Some(temp_token.as_str()) {
                    state.pending_two_factor = None;
                }
                Err(error)
            }
            Err(error) => {
                let state = self.state.lock().await;
                if state.pending_two_factor.as_deref() != Some(temp_token.as_str()) {
                    return Err(RelayError::new(
                        RelayErrorKind::TwoFactorExpired,
                        "the sign-in was restarted",
                    ));
                }
                Err(error)
            }
        }
    }

    /// 退出登录：先清本机（内存、凭据库、索引），再请网关注销这次的会话。
    /// 已配置给工具的 Key 不受影响。
    pub async fn logout(&self) -> LogoutOutcome {
        crate::tray::update_luchikey_summary(false, None, None);
        let refresh_token = self.take_refresh_token_and_forget_async().await;
        let Some(refresh_token) = refresh_token else {
            return LogoutOutcome {
                server_signed_out: false,
            };
        };
        let request = ApiRequest::post("/auth/logout", json!({ "refresh_token": refresh_token }))
            .with_timeout(std::time::Duration::from_secs(3));
        let server_signed_out = match self.client.send::<Value>(&request, None).await {
            Ok(_) => true,
            Err(error) => {
                log::warn!(
                    "relay account: server sign-out failed: {}",
                    crate::error_for_log(&error.to_string())
                );
                false
            }
        };
        LogoutOutcome { server_signed_out }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn input(email: &str, password: &str, id: &str, answer: &str) -> LoginInput {
        LoginInput {
            email: email.into(),
            password: password.into(),
            captcha_id: id.into(),
            captcha_answer: answer.into(),
        }
    }

    #[test]
    fn login_input_is_checked_before_sending() {
        assert!(input(" a@b.co ", "pw", "Ab_-9", " x7k2 ")
            .validate()
            .is_ok());
        let kind = |i: LoginInput| i.validate().unwrap_err().kind;
        assert_eq!(
            kind(input("no-at", "pw", "id", "AB12")),
            RelayErrorKind::InvalidRequest
        );
        assert_eq!(
            kind(input("a b@c.d", "pw", "id", "AB12")),
            RelayErrorKind::InvalidRequest
        );
        assert_eq!(
            kind(input("a@b.co", "", "id", "AB12")),
            RelayErrorKind::InvalidRequest
        );
        assert_eq!(
            kind(input("a@b.co", "pw", "", "AB12")),
            RelayErrorKind::CaptchaInvalid
        );
        assert_eq!(
            kind(input("a@b.co", "pw", "id/../x", "AB12")),
            RelayErrorKind::CaptchaInvalid
        );
        assert_eq!(
            kind(input("a@b.co", "pw", "id", "")),
            RelayErrorKind::CaptchaInvalid
        );
        assert_eq!(
            kind(input("a@b.co", "pw", "id", "AB 12")),
            RelayErrorKind::CaptchaInvalid
        );
    }

    #[test]
    fn totp_codes_are_six_digits_or_recovery_codes() {
        assert_eq!(normalize_totp(" 123 456 ").unwrap(), "123456");
        // 恢复码：带不带短横、大小写都行，发出去的是 8 位大写
        assert_eq!(normalize_totp("abcd-ef23").unwrap(), "ABCDEF23");
        assert_eq!(normalize_totp(" ABCD EF23 ").unwrap(), "ABCDEF23");
        for bad in [
            "12345",
            "1234567",
            "12a456",
            "",
            "ABC-DEF23",
            "ABCD--EF23",
            "ABCDEF2",
            "ABCD-EF2!",
        ] {
            assert_eq!(
                normalize_totp(bad).unwrap_err().kind,
                RelayErrorKind::TwoFactorInvalid
            );
        }
    }

    #[test]
    fn agreement_keeps_complete_documents_only() {
        let doc = |title: &str, content: &str| AgreementDocument {
            id: "terms".into(),
            title: title.into(),
            content_md: content.into(),
        };
        let agreement = agreement_from(PublicSettings {
            login_agreement_enabled: true,
            login_agreement_mode: "checkbox".into(),
            login_agreement_revision: "b7cd".into(),
            login_agreement_updated_at: "2026-03-31".into(),
            login_agreement_documents: vec![
                doc(" 服务条款 ", "正文"),
                doc("", "x"),
                doc("空", " "),
            ],
        });
        assert!(agreement.enabled);
        assert_eq!(agreement.documents.len(), 1);
        assert_eq!(agreement.documents[0].title, "服务条款");

        let empty = agreement_from(PublicSettings {
            login_agreement_enabled: true,
            ..PublicSettings::default()
        });
        assert!(!empty.enabled, "nothing to agree to");
    }

    #[test]
    fn login_outcome_shape_for_the_frontend() {
        let value = serde_json::to_value(LoginOutcome::TwoFactorRequired {
            email_masked: "a***@b.co".into(),
        })
        .unwrap();
        assert_eq!(value["status"], "twoFactorRequired");
        assert_eq!(value["emailMasked"], "a***@b.co");
    }
}
