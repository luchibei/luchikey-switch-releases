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
const MAX_EMAIL_VERIFY_CODE_LEN: usize = 16;
const MAX_REFERRAL_CODE_LEN: usize = 64;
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

/// 不把邮箱和密码打进日志
impl std::fmt::Debug for LoginInput {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("LoginInput")
            .field("email", &"<redacted>")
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

/// 邮箱验证码登录参数（`POST /api/v1/auth/login-with-code`）。`Debug` 不打印邮箱和验证码。
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoginWithCodeInput {
    pub email: String,
    pub code: String,
    #[serde(default)]
    pub confirm_create: Option<bool>,
    #[serde(default)]
    pub agreement_accepted: Option<bool>,
    #[serde(default)]
    pub aff_code: Option<String>,
    #[serde(default, rename = "ref")]
    pub ref_code: Option<String>,
    #[serde(default)]
    pub invite_code: Option<String>,
}

impl std::fmt::Debug for LoginWithCodeInput {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("LoginWithCodeInput")
            .field("email", &"<redacted>")
            .field("code", &"<redacted>")
            .field("confirm_create", &self.confirm_create)
            .field("agreement_accepted", &self.agreement_accepted)
            .finish_non_exhaustive()
    }
}

impl LoginWithCodeInput {
    fn validate(&self) -> Result<(), RelayError> {
        let email = self.email.trim();
        let email_ok = (3..=MAX_EMAIL_LEN).contains(&email.len())
            && email.contains('@')
            && !email.chars().any(|c| c.is_whitespace() || c.is_control());
        if !email_ok {
            return Err(RelayError::invalid_input("invalid email"));
        }
        let code = self.code.trim();
        let code_ok = !code.is_empty()
            && code.len() <= MAX_EMAIL_VERIFY_CODE_LEN
            && code.bytes().all(|b| b.is_ascii_alphanumeric());
        if !code_ok {
            return Err(RelayError::invalid_input("invalid verification code"));
        }
        for extra in [&self.aff_code, &self.ref_code, &self.invite_code] {
            if let Some(raw) = extra.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                if raw.chars().count() > MAX_REFERRAL_CODE_LEN
                    || raw.chars().any(|c| c.is_whitespace() || c.is_control())
                {
                    return Err(RelayError::invalid_input("invalid referral code"));
                }
            }
        }
        Ok(())
    }
}

/// 邮箱验证码登录结果：直接登录成功 / 需要两步验证 / 首次邮箱需用户确认创建账号。
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum LoginWithCodeOutcome {
    #[serde(rename_all = "camelCase")]
    SignedIn {
        account: AccountStatus,
        created_account: bool,
    },
    #[serde(rename_all = "camelCase")]
    TwoFactorRequired { email_masked: String },
    #[serde(rename_all = "camelCase")]
    NeedsCreateConfirmation {
        email: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        suggested_email: Option<String>,
    },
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
            let _store_guard = self.store_gate.lock().await;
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

    /// 用邮箱验证码登录（或确认创建新账号）。可能返回已登录、需要 2FA 或需要确认新建账号。
    pub async fn login_with_code(
        &self,
        input: LoginWithCodeInput,
    ) -> Result<LoginWithCodeOutcome, RelayError> {
        input.validate()?;
        let email = input.email.trim();
        let code = input.code.trim();
        let mut body = json!({
            "email": email,
            "code": code,
        });
        if let Some(confirm) = input.confirm_create {
            body["confirm_create"] = json!(confirm);
        }
        if let Some(accepted) = input.agreement_accepted {
            body["agreement_accepted"] = json!(accepted);
        }
        if let Some(aff) = input
            .aff_code
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            body["aff_code"] = json!(aff);
        }
        if let Some(ref_code) = input
            .ref_code
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            body["ref"] = json!(ref_code);
        }
        if let Some(invite) = input
            .invite_code
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            body["invite_code"] = json!(invite);
        }

        let data: Value = self
            .client
            .send(&ApiRequest::post("/auth/login-with-code", body), None)
            .await?;

        if data
            .get("needs_create_confirmation")
            .and_then(Value::as_bool)
            == Some(true)
        {
            let returned_email = data
                .get("email")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .unwrap_or_else(|| email.to_ascii_lowercase());
            let suggested_email = data
                .get("suggested_email")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            return Ok(LoginWithCodeOutcome::NeedsCreateConfirmation {
                email: returned_email,
                suggested_email,
            });
        }

        if data.get("requires_2fa").and_then(Value::as_bool) == Some(true) {
            let challenge: TwoFactorChallenge = serde_json::from_value(data).map_err(unexpected)?;
            if challenge.temp_token.is_empty() {
                return Err(RelayError::new(
                    RelayErrorKind::UnexpectedResponse,
                    "two-factor challenge without a token",
                ));
            }
            self.ensure_loaded_async().await;
            let _store_guard = self.store_gate.lock().await;
            self.state.lock().await.pending_two_factor = Some(challenge.temp_token);
            return Ok(LoginWithCodeOutcome::TwoFactorRequired {
                email_masked: challenge.user_email_masked,
            });
        }

        let created_account = data
            .get("created_account")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let tokens: AuthTokens = serde_json::from_value(data).map_err(unexpected)?;
        check_tokens(&tokens)?;
        Ok(LoginWithCodeOutcome::SignedIn {
            account: self.establish_async(tokens, None).await?,
            created_account,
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

    #[test]
    fn login_with_code_input_validation_debug_and_outcome_shapes() {
        let parsed: LoginWithCodeInput = serde_json::from_value(json!({
            "email": " user@gmail.con ",
            "code": " 123456 ",
            "confirmCreate": true,
            "agreementAccepted": true,
            "ref": "abc123",
        }))
        .unwrap();
        assert!(parsed.validate().is_ok());
        assert_eq!(parsed.ref_code.as_deref(), Some("abc123"));
        let debug_str = format!("{parsed:?}");
        assert!(!debug_str.contains("user@gmail.con"), "{debug_str}");
        assert!(!debug_str.contains("123456"), "{debug_str}");
        assert!(debug_str.contains("<redacted>"), "{debug_str}");

        let login_dbg = format!(
            "{:?}",
            input("alice@example.com", "super-secret-pw", "cap-1", "AB12")
        );
        assert!(!login_dbg.contains("alice@example.com"), "{login_dbg}");
        assert!(!login_dbg.contains("super-secret-pw"), "{login_dbg}");
        assert!(!login_dbg.contains("AB12"), "{login_dbg}");
        assert!(login_dbg.contains("cap-1"), "{login_dbg}");
        assert!(login_dbg.contains("<redacted>"), "{login_dbg}");

        let bad_code = LoginWithCodeInput {
            code: "12 34".into(),
            ..parsed.clone()
        };
        assert_eq!(
            bad_code.validate().unwrap_err().kind,
            RelayErrorKind::InvalidRequest
        );
        let bad_email = LoginWithCodeInput {
            email: "not-an-email".into(),
            ..parsed
        };
        assert_eq!(
            bad_email.validate().unwrap_err().kind,
            RelayErrorKind::InvalidRequest
        );

        let confirm = serde_json::to_value(LoginWithCodeOutcome::NeedsCreateConfirmation {
            email: "user@gmail.con".into(),
            suggested_email: Some("user@gmail.com".into()),
        })
        .unwrap();
        assert_eq!(confirm["status"], "needsCreateConfirmation");
        assert_eq!(confirm["email"], "user@gmail.con");
        assert_eq!(confirm["suggestedEmail"], "user@gmail.com");

        let confirm_no_typo = serde_json::to_value(LoginWithCodeOutcome::NeedsCreateConfirmation {
            email: "user@gmail.com".into(),
            suggested_email: None,
        })
        .unwrap();
        assert!(confirm_no_typo.get("suggestedEmail").is_none());

        let twofa = serde_json::to_value(LoginWithCodeOutcome::TwoFactorRequired {
            email_masked: "u***@gmail.com".into(),
        })
        .unwrap();
        assert_eq!(twofa["status"], "twoFactorRequired");
        assert_eq!(twofa["emailMasked"], "u***@gmail.com");
    }

    #[tokio::test]
    async fn login_with_code_handles_create_confirmation_2fa_and_sign_in() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let srv = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = srv.local_addr().unwrap().port();
        let task = tokio::spawn(async move {
            while let Ok((mut stream, _)) = srv.accept().await {
                tokio::spawn(async move {
                    let mut buf = [0u8; 4096];
                    let n = stream.read(&mut buf).await.unwrap_or(0);
                    let req = String::from_utf8_lossy(&buf[..n]);
                    let body = if req.starts_with("POST /api/v1/auth/login/2fa ") {
                        r#"{"code":0,"message":"ok","data":{"access_token":"at-2fa","refresh_token":"rt_2fa","expires_in":3600,"user":{"id":2,"email":"2fa@example.com","username":"twofa"}}}"#
                    } else if req.contains("typo@gmail.con") {
                        r#"{"code":0,"message":"ok","data":{"needs_create_confirmation":true,"email":"typo@gmail.con","suggested_email":"typo@gmail.com"}}"#
                    } else if req.contains("2fa@example.com") {
                        r#"{"code":0,"message":"ok","data":{"requires_2fa":true,"temp_token":"tmp-tok-1","user_email_masked":"2***@example.com"}}"#
                    } else {
                        r#"{"code":0,"message":"ok","data":{"access_token":"at-new","refresh_token":"rt_new","expires_in":3600,"created_account":true,"user":{"id":3,"email":"new@example.com","username":"newbie"}}}"#
                    };
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        body.len(),
                        body
                    );
                    let _ = stream.write_all(resp.as_bytes()).await;
                });
            }
        });

        let dir = tempfile::tempdir().unwrap();
        let store = super::super::session::SessionStore::new(
            Some(dir.path().join("relay-account.json")),
            Some(Box::new(
                super::super::secrets::memory::MemoryStore::default(),
            )),
            "127.0.0.1".to_string(),
        );
        let client =
            super::super::client::GatewayClient::new(&format!("http://127.0.0.1:{port}")).unwrap();
        let account = RelayAccount::new(client, store);

        // 1) NeedsCreateConfirmation + suggestedEmail
        let confirm = account
            .login_with_code(LoginWithCodeInput {
                email: "typo@gmail.con".into(),
                code: "123456".into(),
                confirm_create: None,
                agreement_accepted: None,
                aff_code: None,
                ref_code: None,
                invite_code: None,
            })
            .await
            .unwrap();
        assert_eq!(
            confirm,
            LoginWithCodeOutcome::NeedsCreateConfirmation {
                email: "typo@gmail.con".into(),
                suggested_email: Some("typo@gmail.com".into()),
            }
        );

        // 2) TwoFactorRequired -> stores pending_two_factor -> completes via login_two_factor
        let twofa = account
            .login_with_code(LoginWithCodeInput {
                email: "2fa@example.com".into(),
                code: "654321".into(),
                confirm_create: None,
                agreement_accepted: None,
                aff_code: None,
                ref_code: None,
                invite_code: None,
            })
            .await
            .unwrap();
        assert_eq!(
            twofa,
            LoginWithCodeOutcome::TwoFactorRequired {
                email_masked: "2***@example.com".into(),
            }
        );
        let completed = account.login_two_factor("123456").await.unwrap();
        match completed {
            LoginOutcome::SignedIn { account: status } => {
                assert!(status.signed_in);
                assert_eq!(status.user.unwrap().email, "2fa@example.com");
            }
            other => panic!("expected SignedIn after 2FA, got {other:?}"),
        }

        // 3) Direct SignedIn with created_account = true
        let created = account
            .login_with_code(LoginWithCodeInput {
                email: "new@example.com".into(),
                code: "999888".into(),
                confirm_create: Some(true),
                agreement_accepted: Some(true),
                aff_code: None,
                ref_code: None,
                invite_code: None,
            })
            .await
            .unwrap();
        match created {
            LoginWithCodeOutcome::SignedIn {
                account: status,
                created_account,
            } => {
                assert!(status.signed_in);
                assert!(created_account);
                assert_eq!(status.user.unwrap().email, "new@example.com");
            }
            other => panic!("expected SignedIn, got {other:?}"),
        }

        task.abort();
    }
}
