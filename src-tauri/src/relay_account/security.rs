//! 账号与安全（第 4 批）里不走通用 `relay_call` 的几件事：改密码、退出所有设备、绑定 / 换登录邮箱、
//! 删除通行密钥、注册、用邮件里的链接重设密码。
//!
//! 这些请求要么带着密码或重设令牌（单独的类型、手写的 `Debug`，不进日志），要么成功后网关会作废这个
//! 应用自己的登录（改密码、换邮箱、重设密码都换掉了密码指纹，所有访问令牌和刷新令牌立刻失效；
//! 「退出所有设备」删掉所有刷新令牌）：成功后本机马上忘掉会话、回到登录页，而不是等下一个请求
//! 401 了才冒出一句「登录已失效」。注册成功直接登录（和登录一样记住刷新令牌）。

use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::auth::LoginOutcome;
use super::client::ApiRequest;
use super::error::{RelayError, RelayErrorKind};
use super::session::check_tokens;
use super::types::AuthTokens;
use super::RelayAccount;

/// 网关的密码规则：至少 6 个字符；bcrypt 只收 72 字节以内，再长网关会报 500
const MIN_PASSWORD_CHARS: usize = 6;
const MAX_PASSWORD_BYTES: usize = 72;
/// 当前密码这类只核对、不新设的：长度只防荒唐的输入
const MAX_CURRENT_PASSWORD_CHARS: usize = 256;
const MAX_EMAIL_CHARS: usize = 254;
/// 邮件验证码：6 位数字
const EMAIL_CODE_DIGITS: usize = 6;
/// 邮件里重设密码链接的令牌：64 位小写十六进制
const RESET_TOKEN_LEN: usize = 64;
/// 邀请码、优惠码、邀请返利码：网关自己校验，这里只挡掉明显不对的
const MAX_EXTRA_CODE_CHARS: usize = 64;
/// 图形验证码编号与答案（与 `auth::LoginInput` 保持一致）
const MAX_CAPTCHA_ID_LEN: usize = 128;
const MAX_CAPTCHA_ANSWER_LEN: usize = 16;
/// 第三方登录方式标识最长字节数（与 `endpoints.rs` / `browser_auth.rs` 保持一致）
const MAX_IDENTITY_PROVIDER_LEN: usize = 32;

/// 改密码
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChangePasswordInput {
    pub old_password: String,
    pub new_password: String,
}

impl std::fmt::Debug for ChangePasswordInput {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("ChangePasswordInput { .. }")
    }
}

/// 绑定或更换登录邮箱：第一次绑定时 `password` 是新设的密码，换邮箱时是当前密码
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BindEmailInput {
    pub email: String,
    pub verify_code: String,
    pub password: String,
    /// 账号还没有真的邮箱（第三方登录注册的）：这次是第一次绑定，密码是新设的
    pub first_bind: bool,
}

impl std::fmt::Debug for BindEmailInput {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("BindEmailInput")
            .field("first_bind", &self.first_bind)
            .finish_non_exhaustive()
    }
}

/// 注册（网关开了邮件验证时要带验证码；直接注册时按站点规则可带图形验证码）
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RegisterInput {
    pub email: String,
    pub password: String,
    #[serde(default)]
    pub verify_code: Option<String>,
    #[serde(default)]
    pub invitation_code: Option<String>,
    #[serde(default)]
    pub promo_code: Option<String>,
    #[serde(default)]
    pub aff_code: Option<String>,
    #[serde(default)]
    pub captcha_id: Option<String>,
    #[serde(default)]
    pub captcha_answer: Option<String>,
}

impl std::fmt::Debug for RegisterInput {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("RegisterInput")
            .field("has_verify_code", &self.verify_code.is_some())
            .field("has_invitation_code", &self.invitation_code.is_some())
            .field("has_captcha", &self.captcha_id.is_some())
            .finish_non_exhaustive()
    }
}

/// 用邮件里的链接重设密码（邮箱和令牌从链接里取出来）
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ResetPasswordInput {
    pub email: String,
    pub token: String,
    pub new_password: String,
}

impl std::fmt::Debug for ResetPasswordInput {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("ResetPasswordInput { .. }")
    }
}

/// 改密码、退出所有设备、换邮箱、重设密码之后：这个应用的登录是不是也没了（要重新登录）
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SignedOutOutcome {
    pub signed_out: bool,
}

fn invalid(message: &str) -> RelayError {
    RelayError::invalid_input(message)
}

/// 新设的密码：至少 6 个字符、最多 72 字节（网关的规则）
fn check_new_password(password: &str) -> Result<(), RelayError> {
    if password.chars().count() < MIN_PASSWORD_CHARS {
        return Err(invalid("the password must be at least 6 characters"));
    }
    if password.len() > MAX_PASSWORD_BYTES {
        return Err(invalid("the password is too long"));
    }
    Ok(())
}

/// 只拿去核对的当前密码
fn check_current_password(password: &str) -> Result<(), RelayError> {
    if password.is_empty() {
        return Err(invalid("the current password is required"));
    }
    if password.chars().count() > MAX_CURRENT_PASSWORD_CHARS {
        return Err(invalid("the current password is too long"));
    }
    Ok(())
}

/// 邮箱：去掉两头空白，长度合理、有 @、没有空白和控制字符
fn clean_email(email: &str) -> Result<String, RelayError> {
    let email = email.trim();
    let shaped = email.chars().count() >= 3
        && email.chars().count() <= MAX_EMAIL_CHARS
        && email.contains('@')
        && !email.chars().any(|c| c.is_whitespace() || c.is_control());
    if shaped {
        Ok(email.to_string())
    } else {
        Err(invalid("invalid email"))
    }
}

/// 邮件验证码：去掉空白后 6 位数字
fn clean_email_code(code: &str) -> Result<String, RelayError> {
    let code: String = code.chars().filter(|c| !c.is_whitespace()).collect();
    if code.len() == EMAIL_CODE_DIGITS && code.bytes().all(|b| b.is_ascii_digit()) {
        Ok(code)
    } else {
        Err(invalid("the verification code must be 6 digits"))
    }
}

/// 重设令牌：64 位小写十六进制（防止把别的东西当令牌发出去）
fn clean_reset_token(token: &str) -> Result<String, RelayError> {
    let token = token.trim();
    let hex = token.len() == RESET_TOKEN_LEN
        && token
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b));
    if hex {
        Ok(token.to_string())
    } else {
        Err(invalid("invalid reset token"))
    }
}

/// 选填的邀请码、优惠码、返利码：空的不发；有的去掉空白，过长或带控制字符的拒绝
fn clean_extra_code(code: Option<&str>) -> Result<Option<String>, RelayError> {
    let Some(code) = code.map(str::trim).filter(|c| !c.is_empty()) else {
        return Ok(None);
    };
    if code.chars().count() > MAX_EXTRA_CODE_CHARS || code.chars().any(char::is_control) {
        return Err(invalid("invalid code"));
    }
    Ok(Some(code.to_string()))
}

/// 第三方登录方式标识：去两头空白后 1..=32 位 ASCII 字母/数字/`-`/`_`，统一小写
fn clean_identity_provider(provider: &str) -> Result<String, RelayError> {
    let provider = provider.trim();
    let valid = !provider.is_empty()
        && provider.len() <= MAX_IDENTITY_PROVIDER_LEN
        && provider
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
    if valid {
        Ok(provider.to_ascii_lowercase())
    } else {
        Err(invalid("invalid identity provider"))
    }
}

/// 选填的图形验证码（直接注册时使用）：都没填时不发；填了其一或格式不对时本地拦截。
fn clean_optional_captcha(
    captcha_id: Option<&str>,
    captcha_answer: Option<&str>,
) -> Result<Option<(String, String)>, RelayError> {
    let id = captcha_id.map(str::trim).filter(|s| !s.is_empty());
    let answer = captcha_answer.map(str::trim).filter(|s| !s.is_empty());
    let (Some(id), Some(answer)) = (id, answer) else {
        if id.is_none() && answer.is_none() {
            return Ok(None);
        }
        return Err(RelayError::new(
            RelayErrorKind::CaptchaInvalid,
            "captcha id and answer must both be provided",
        ));
    };
    let id_ok = id.len() <= MAX_CAPTCHA_ID_LEN
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
    if !id_ok {
        return Err(RelayError::new(
            RelayErrorKind::CaptchaInvalid,
            "invalid captcha id",
        ));
    }
    let answer_ok =
        answer.len() <= MAX_CAPTCHA_ANSWER_LEN && answer.bytes().all(|b| b.is_ascii_alphanumeric());
    if !answer_ok {
        return Err(RelayError::new(
            RelayErrorKind::CaptchaInvalid,
            "invalid captcha answer",
        ));
    }
    Ok(Some((id.to_string(), answer.to_string())))
}

impl RelayAccount {
    /// 只在当前会话仍为发出请求的 `session_id` 时才忘掉本机登录；期间已退出或换账号则不动新会话。
    /// 网关那边已经作废了旧令牌，不再去调 `/auth/logout`。
    async fn sign_out_if_session(&self, session_id: u64) -> bool {
        self.forget_session_if_id(session_id).await
    }

    /// 改密码。成功后网关作废了所有令牌（包括这个应用的），本机随即退出登录。
    /// 当前密码不对时网关回 400 `PASSWORD_INCORRECT`，登录还在。
    pub async fn change_password(
        &self,
        input: ChangePasswordInput,
    ) -> Result<SignedOutOutcome, RelayError> {
        check_current_password(&input.old_password)?;
        check_new_password(&input.new_password)?;
        if input.old_password == input.new_password {
            return Err(invalid("the new password must differ from the current one"));
        }
        let body = json!({
            "old_password": input.old_password,
            "new_password": input.new_password,
        });
        let (_, session_id): (Value, u64) = self
            .authed_with_session(ApiRequest::new(Method::PUT, "/user/password", Some(body)))
            .await?;
        let signed_out = self.sign_out_if_session(session_id).await;
        Ok(SignedOutOutcome { signed_out })
    }

    /// 退出所有设备：网关删掉所有刷新令牌（网页、别的电脑、这个应用），也收回 MCP 授权；
    /// API Key 不受影响。已经发出的访问令牌到期前还能用，所以本机立刻忘掉会话。
    pub async fn revoke_all_sessions(&self) -> Result<SignedOutOutcome, RelayError> {
        let (_, session_id): (Value, u64) = self
            .authed_with_session(ApiRequest::post("/auth/revoke-all-sessions", json!({})))
            .await?;
        let signed_out = self.sign_out_if_session(session_id).await;
        Ok(SignedOutOutcome { signed_out })
    }

    /// 绑定或更换登录邮箱（验证码先发到新邮箱）。成功后网关作废所有登录，本机随即退出。
    pub async fn bind_email(&self, input: BindEmailInput) -> Result<SignedOutOutcome, RelayError> {
        let email = clean_email(&input.email)?;
        let code = clean_email_code(&input.verify_code)?;
        if input.first_bind {
            check_new_password(&input.password)?;
        } else {
            check_current_password(&input.password)?;
        }
        let body = json!({
            "email": email,
            "verify_code": code,
            "password": input.password,
        });
        let (_, session_id): (Value, u64) = self
            .authed_with_session(ApiRequest::post("/user/account-bindings/email", body))
            .await?;
        let signed_out = self.sign_out_if_session(session_id).await;
        Ok(SignedOutOutcome { signed_out })
    }

    /// 解绑第三方登录方式。成功后网关会吊销该账号的全部会话令牌（`RevokeAllUserTokens`），
    /// 本机仅在当前会话仍为发起请求时的 `session_id` 时忘掉登录，期间已切号则不动新会话。
    pub async fn unbind_identity(&self, provider: &str) -> Result<SignedOutOutcome, RelayError> {
        let provider = clean_identity_provider(provider)?;
        let (_, session_id): (Value, u64) = self
            .authed_with_session(ApiRequest::delete(format!(
                "/user/account-bindings/{provider}"
            )))
            .await?;
        let signed_out = self.sign_out_if_session(session_id).await;
        Ok(SignedOutOutcome { signed_out })
    }

    /// 删除一个通行密钥（要当前密码；不影响登录）
    pub async fn delete_passkey(&self, id: i64, password: String) -> Result<(), RelayError> {
        if id <= 0 {
            return Err(invalid("invalid passkey id"));
        }
        check_current_password(&password)?;
        let request = ApiRequest::new(
            Method::DELETE,
            format!("/user/passkeys/{id}"),
            Some(json!({ "password": password })),
        );
        let _: Value = self.authed(request).await?;
        Ok(())
    }

    /// 注册。成功后直接登录（网关回的令牌和登录一样）。
    pub async fn register(&self, input: RegisterInput) -> Result<LoginOutcome, RelayError> {
        let email = clean_email(&input.email)?;
        check_new_password(&input.password)?;
        let mut body = json!({ "email": email, "password": input.password });
        if let Some(code) = input
            .verify_code
            .as_deref()
            .filter(|c| !c.trim().is_empty())
        {
            body["verify_code"] = json!(clean_email_code(code)?);
        }
        for (field, value) in [
            ("invitation_code", input.invitation_code.as_deref()),
            ("promo_code", input.promo_code.as_deref()),
            ("aff_code", input.aff_code.as_deref()),
        ] {
            if let Some(code) = clean_extra_code(value)? {
                body[field] = json!(code);
            }
        }
        if let Some((captcha_id, captcha_answer)) =
            clean_optional_captcha(input.captcha_id.as_deref(), input.captcha_answer.as_deref())?
        {
            body["captcha_id"] = json!(captcha_id);
            body["captcha_answer"] = json!(captcha_answer);
        }
        let tokens: AuthTokens = self
            .client
            .send(&ApiRequest::post("/auth/register", body), None)
            .await?;
        check_tokens(&tokens)?;
        Ok(LoginOutcome::SignedIn {
            account: self.establish_async(tokens, None).await?,
        })
    }

    /// 用邮件里的链接重设密码。网关随即作废这个账号的所有登录：应用正登录着同一个账号时本机也退出。
    pub async fn reset_password(
        &self,
        input: ResetPasswordInput,
    ) -> Result<SignedOutOutcome, RelayError> {
        let email = clean_email(&input.email)?;
        let token = clean_reset_token(&input.token)?;
        check_new_password(&input.new_password)?;
        let body = json!({
            "email": email,
            "token": token,
            "new_password": input.new_password,
        });
        let _: Value = self
            .client
            .send(&ApiRequest::post("/auth/reset-password", body), None)
            .await?;
        let same_account = self.forget_if_email_matches(&email).await;
        Ok(SignedOutOutcome {
            signed_out: same_account,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn passwords_follow_the_gateway_rules() {
        assert!(check_new_password("12345").is_err());
        assert!(check_new_password("123456").is_ok());
        // 72 字节以内（中文一个字 3 字节）
        assert!(check_new_password(&"密".repeat(24)).is_ok());
        assert!(check_new_password(&"密".repeat(25)).is_err());
        assert!(check_current_password("").is_err());
        assert!(check_current_password("x").is_ok());
    }

    #[test]
    fn cleans_emails_codes_and_tokens() {
        assert_eq!(clean_email("  a@b.co ").unwrap(), "a@b.co");
        assert!(clean_email("no-at-sign").is_err());
        assert!(clean_email("a b@c.d").is_err());
        assert_eq!(clean_email_code(" 123 456 ").unwrap(), "123456");
        assert!(clean_email_code("12345a").is_err());
        let token = "a".repeat(64);
        assert_eq!(clean_reset_token(&token).unwrap(), token);
        assert!(clean_reset_token(&"A".repeat(64)).is_err());
        assert!(clean_reset_token(&"a".repeat(63)).is_err());
        assert_eq!(clean_extra_code(Some("  ")).unwrap(), None);
        assert_eq!(
            clean_extra_code(Some(" AB12 ")).unwrap().as_deref(),
            Some("AB12")
        );
        assert!(clean_extra_code(Some(&"x".repeat(65))).is_err());
    }

    #[test]
    fn inputs_never_print_secrets() {
        let change = ChangePasswordInput {
            old_password: "old-secret".into(),
            new_password: "new-secret".into(),
        };
        assert!(!format!("{change:?}").contains("secret"));
        let reset = ResetPasswordInput {
            email: "a@b.co".into(),
            token: "f".repeat(64),
            new_password: "new-secret".into(),
        };
        let printed = format!("{reset:?}");
        assert!(!printed.contains("secret") && !printed.contains("ffff"));
        let bind = BindEmailInput {
            email: "a@b.co".into(),
            verify_code: "123456".into(),
            password: "pw-secret".into(),
            first_bind: false,
        };
        let printed = format!("{bind:?}");
        assert!(!printed.contains("pw-secret") && !printed.contains("123456"));
        let register = RegisterInput {
            email: "a@b.co".into(),
            password: "pw-secret".into(),
            verify_code: Some("123456".into()),
            invitation_code: None,
            promo_code: None,
            aff_code: None,
            captcha_id: Some("cap_1".into()),
            captcha_answer: Some("CAPANS".into()),
        };
        let printed = format!("{register:?}");
        assert!(!printed.contains("pw-secret") && !printed.contains("CAPANS"));
    }

    #[test]
    fn cleans_optional_captcha_and_deserializes_register_input_strictly() {
        assert_eq!(clean_optional_captcha(None, None).unwrap(), None);
        assert_eq!(clean_optional_captcha(Some("  "), Some("")).unwrap(), None);
        assert_eq!(
            clean_optional_captcha(Some(" cap_1-a "), Some(" AB12 ")).unwrap(),
            Some(("cap_1-a".into(), "AB12".into()))
        );
        let long_answer = "a".repeat(17);
        for (id, answer) in [
            (Some("cap_1"), None),
            (None, Some("AB12")),
            (Some("cap/bad"), Some("AB12")),
            (Some("cap_1"), Some("AB 12")),
            (Some("cap_1"), Some(long_answer.as_str())),
        ] {
            let err = clean_optional_captcha(id, answer).unwrap_err();
            assert_eq!(err.kind, RelayErrorKind::CaptchaInvalid);
        }

        let with_captcha: RegisterInput = serde_json::from_value(json!({
            "email": "a@b.co",
            "password": "secret1",
            "captchaId": "cap_1",
            "captchaAnswer": "GOOD"
        }))
        .expect("camelCase captcha fields deserialize");
        assert_eq!(with_captcha.captcha_id.as_deref(), Some("cap_1"));
        assert_eq!(with_captcha.captcha_answer.as_deref(), Some("GOOD"));

        let without_captcha: RegisterInput = serde_json::from_value(json!({
            "email": "a@b.co",
            "password": "secret1"
        }))
        .expect("omitted captcha fields default to None");
        assert_eq!(without_captcha.captcha_id, None);
        assert_eq!(without_captcha.captcha_answer, None);

        assert!(
            serde_json::from_value::<RegisterInput>(json!({
                "email": "a@b.co",
                "password": "secret1",
                "unknownField": "nope"
            }))
            .is_err(),
            "deny_unknown_fields must stay enforced"
        );
    }

    #[test]
    fn cleans_identity_provider_strictly() {
        assert_eq!(clean_identity_provider("github").unwrap(), "github");
        assert_eq!(clean_identity_provider("  GitHub ").unwrap(), "github");
        assert_eq!(
            clean_identity_provider("my_provider-1").unwrap(),
            "my_provider-1"
        );
        let max_len = "a".repeat(MAX_IDENTITY_PROVIDER_LEN);
        assert_eq!(clean_identity_provider(&max_len).unwrap(), max_len);

        let too_long = "a".repeat(MAX_IDENTITY_PROVIDER_LEN + 1);
        for bad in [
            "",
            "   ",
            "../admin",
            "github/foo",
            "github?x=1",
            "github#frag",
            "git hub",
            "google.com",
            "github\0",
            too_long.as_str(),
        ] {
            let err = clean_identity_provider(bad).unwrap_err();
            assert_eq!(err.kind, RelayErrorKind::InvalidRequest, "bad={bad:?}");
        }
    }
}
