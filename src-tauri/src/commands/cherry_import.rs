//! LuchiKey 版：「Cherry Studio 一键导入」。
//!
//! 和网页控制台拼的一样（网关 334db3191 的 `frontend/src/components/keys/UseKeyModal.vue`
//! 里的 `cherryStudioDeeplink`）：把 `{id, baseUrl, apiKey, name, type}` 的 JSON 按 UTF-8
//! 转成 base64url（不带 `=`），拼成 `cherrystudio://providers/api-keys?v=1&data=…` 交给系统打开。
//!
//! 通用的 `open_external` 仍然只开 http / https / mailto（公告等地方也在用它）。这个命令只开
//! 这一种链接，而且链接在这里拼：前端只给字段，换不了协议、主机、路径和参数。
//! 数据里有完整的 Key：链接、数据和 Key 都不进日志，也不进返回的错误。
//!
//! 出错时和账号命令一样返回带原因码的 `RelayError`，前端按原因码给三种语言的提示
//! （`src/lib/luchikey/relayErrors.ts`）：内容不合规是 `CHERRY_IMPORT_INVALID`，系统没打开是
//! `CHERRY_IMPORT_OPEN_FAILED`。`message` 只用于日志，是英文，不带填的内容。

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use serde::{Deserialize, Serialize};
use tauri::AppHandle;

use crate::relay_account::{RelayError, RelayErrorKind};

/// 原因码：导入内容不合规（多半是 API 地址不是 https）
const REASON_INVALID: &str = "CHERRY_IMPORT_INVALID";
/// 原因码：系统没能打开导入链接
const REASON_OPEN_FAILED: &str = "CHERRY_IMPORT_OPEN_FAILED";
/// 导入链接里固定的部分：协议、主机、路径和版本
const CHERRY_IMPORT_PREFIX: &str = "cherrystudio://providers/api-keys?v=1&data=";
/// 导入数据（base64url）最长多少字符
const MAX_CHERRY_DATA_CHARS: usize = 4096;
/// 服务商 ID、显示名、API 地址、Key 最长多少字符
const MAX_ID_CHARS: usize = 64;
const MAX_NAME_CHARS: usize = 100;
const MAX_BASE_URL_CHARS: usize = 512;
const MAX_API_KEY_CHARS: usize = 256;
/// Cherry Studio 的服务商类型：网页只给这三种（gemini、anthropic 照填，其他平台按 OpenAI 兼容）
const PROVIDER_TYPES: &[&str] = &["openai", "anthropic", "gemini"];

/// 前端给的导入内容。`type`、`baseUrl` 由前端按分组平台算好（规则同网页，见
/// `src/lib/api/cherryImport.ts`）；这里只校验、拼链接。不实现 `Debug`：里面有 Key。
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CherryImportInput {
    /// Cherry Studio 里服务商的 ID，如 `luchikey-openai`
    id: String,
    /// 显示名，如 `LuchiKey`、`LuchiKey (gemini)`
    name: String,
    /// 服务商类型：`openai` / `anthropic` / `gemini`
    #[serde(rename = "type")]
    provider_type: String,
    /// API 地址：https，不带账号密码、查询和锚点
    base_url: String,
    /// 完整的 API Key
    api_key: String,
}

/// 交给 Cherry Studio 的 JSON：字段和顺序同网页
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CherryProvider<'a> {
    id: &'a str,
    base_url: &'a str,
    api_key: &'a str,
    name: &'a str,
    #[serde(rename = "type")]
    provider_type: &'a str,
}

/// 内容不合规：`message` 只说哪一项不对，不带填的内容
fn invalid(what: &str) -> RelayError {
    RelayError::with_reason(
        RelayErrorKind::InvalidRequest,
        REASON_INVALID,
        format!("invalid cherry studio import: {what}"),
    )
}

/// 系统没能打开导入链接：系统的报错去掉链接、数据和 Key 以后才进日志和 `message`
fn open_failed(detail: &str, secrets: &[String]) -> RelayError {
    let safe = crate::redact_known_secrets_strict(detail, secrets);
    log::warn!("cherry import: the system could not open the import link: {safe}");
    RelayError::with_reason(
        RelayErrorKind::Local,
        REASON_OPEN_FAILED,
        format!("failed to open the cherry studio import link: {safe}"),
    )
}

fn check_id(id: &str) -> Result<(), RelayError> {
    let valid = !id.is_empty()
        && id.len() <= MAX_ID_CHARS
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'));
    valid.then_some(()).ok_or_else(|| invalid("provider id"))
}

fn check_name(name: &str) -> Result<(), RelayError> {
    let valid = !name.is_empty()
        && name.chars().count() <= MAX_NAME_CHARS
        && !name.chars().any(char::is_control);
    valid.then_some(()).ok_or_else(|| invalid("name"))
}

fn check_provider_type(provider_type: &str) -> Result<(), RelayError> {
    PROVIDER_TYPES
        .contains(&provider_type)
        .then_some(())
        .ok_or_else(|| invalid("provider type"))
}

/// 只认规范写法的 https 地址（和 `new URL()` 整理过的一样，末尾的 `/` 不算），不带账号密码、
/// 查询和锚点：Cherry Studio 会把 Key 发到这个地址
fn check_base_url(base_url: &str) -> Result<(), RelayError> {
    let refused = || invalid("base url (https only)");
    if base_url.chars().count() > MAX_BASE_URL_CHARS {
        return Err(refused());
    }
    let parsed = url::Url::parse(base_url).map_err(|_| refused())?;
    let valid = parsed.scheme() == "https"
        && parsed.host_str().is_some_and(|host| !host.is_empty())
        && parsed.username().is_empty()
        && parsed.password().is_none()
        && parsed.query().is_none()
        && parsed.fragment().is_none()
        && parsed.as_str().trim_end_matches('/') == base_url;
    valid.then_some(()).ok_or_else(refused)
}

fn check_api_key(api_key: &str) -> Result<(), RelayError> {
    let valid = !api_key.is_empty()
        && api_key.len() <= MAX_API_KEY_CHARS
        && api_key.bytes().all(|b| b.is_ascii_graphic());
    valid.then_some(()).ok_or_else(|| invalid("api key"))
}

/// 校验各项（先去掉首尾空白，地址再去掉末尾的 `/`），拼成 JSON 再转 base64url（不带 `=`）
fn cherry_import_data(input: &CherryImportInput) -> Result<String, RelayError> {
    let provider = CherryProvider {
        id: input.id.trim(),
        base_url: input.base_url.trim().trim_end_matches('/'),
        api_key: input.api_key.trim(),
        name: input.name.trim(),
        provider_type: input.provider_type.trim(),
    };
    check_id(provider.id)?;
    check_name(provider.name)?;
    check_provider_type(provider.provider_type)?;
    check_base_url(provider.base_url)?;
    check_api_key(provider.api_key)?;
    let json = serde_json::to_string(&provider).map_err(|_| invalid("encoding"))?;
    Ok(URL_SAFE_NO_PAD.encode(json.as_bytes()))
}

/// 只接受 base64url 的导入数据；链接在这里拼，别的协议和参数一概不开
fn cherry_import_url(data: &str) -> Result<String, RelayError> {
    let valid = !data.is_empty()
        && data.len() <= MAX_CHERRY_DATA_CHARS
        && data
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
    if !valid {
        return Err(invalid("import data"));
    }
    Ok(format!("{CHERRY_IMPORT_PREFIX}{data}"))
}

/// 用系统打开 Cherry Studio 的导入链接。没装 Cherry Studio 时 Windows 会弹出选择应用的
/// 对话框，这算正常打开。出错时返回带原因码的 `RelayError`，里面没有链接、数据和 Key。
#[tauri::command]
pub async fn open_cherry_studio_import(
    app: AppHandle,
    input: CherryImportInput,
) -> Result<bool, RelayError> {
    let data = cherry_import_data(&input)?;
    let url = cherry_import_url(&data)?;
    let secrets = [url.clone(), data, input.api_key.trim().to_string()];
    let opened =
        tokio::task::spawn_blocking(move || crate::host_open::open_external_app_url(&app, &url))
            .await
            .map_err(|_| open_failed("the system did not finish opening", &secrets))?;
    opened.map_err(|error| open_failed(&error, &secrets))?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::host_open::validate_external_app_url;

    const API_KEY: &str = "sk-cherry-0123456789abcdef";
    /// Python `base64.urlsafe_b64encode(json.encode()).rstrip(b"=")` 算的，同网页的
    /// `encodeUtf8Base64(JSON.stringify(...))` 再换 `+/`、去 `=`
    const OPENAI_DATA: &str = "eyJpZCI6Imx1Y2hpa2V5LW9wZW5haSIsImJhc2VVcmwiOiJodHRwczovL3N1YjJhcGkubHVjaGlrZXkuY29tL3YxIiwiYXBpS2V5Ijoic2stY2hlcnJ5LTAxMjM0NTY3ODlhYmNkZWYiLCJuYW1lIjoiTHVjaGlLZXkiLCJ0eXBlIjoib3BlbmFpIn0";
    const GEMINI_DATA: &str = "eyJpZCI6Imx1Y2hpa2V5LWdlbWluaSIsImJhc2VVcmwiOiJodHRwczovL3N1YjJhcGkubHVjaGlrZXkuY29tIiwiYXBpS2V5Ijoic2stY2hlcnJ5LTAxMjM0NTY3ODlhYmNkZWYiLCJuYW1lIjoi6bm_5rGgIChnZW1pbmkpIiwidHlwZSI6ImdlbWluaSJ9";

    fn input(provider_type: &str, base_url: &str, name: &str) -> CherryImportInput {
        CherryImportInput {
            id: format!("luchikey-{provider_type}"),
            name: name.to_string(),
            provider_type: provider_type.to_string(),
            base_url: base_url.to_string(),
            api_key: API_KEY.to_string(),
        }
    }

    fn openai() -> CherryImportInput {
        input("openai", "https://sub2api.luchikey.com/v1", "LuchiKey")
    }

    #[test]
    fn builds_the_import_link_from_base64url_data() {
        let url = cherry_import_url(OPENAI_DATA).unwrap();
        assert_eq!(
            url,
            format!("cherrystudio://providers/api-keys?v=1&data={OPENAI_DATA}")
        );
        // 系统打开前的校验原样放行，不改链接
        assert_eq!(validate_external_app_url(&url).unwrap(), url);
        assert!(cherry_import_url(&"A".repeat(MAX_CHERRY_DATA_CHARS)).is_ok());
    }

    #[test]
    fn refuses_empty_oversized_or_non_base64url_data() {
        let oversized = "A".repeat(MAX_CHERRY_DATA_CHARS + 1);
        for bad in [
            "",
            oversized.as_str(),
            "abc&evil=1",
            "abc?v=2",
            "abc/def",
            "abc%41",
            "abc def",
            "abc=",
            "abc+def",
            "abc\ndef",
            "abc#top",
            "字符",
        ] {
            let error = cherry_import_url(bad).unwrap_err();
            assert_eq!(error.reason.as_deref(), Some(REASON_INVALID), "{bad:?}");
        }
    }

    #[test]
    fn encodes_the_same_json_as_the_web_console() {
        assert_eq!(cherry_import_data(&openai()).unwrap(), OPENAI_DATA);
        // 中文名按 UTF-8 编；base64url 的 `_` 也照样能过链接校验
        let gemini = input("gemini", "https://sub2api.luchikey.com", "鹿池 (gemini)");
        let data = cherry_import_data(&gemini).unwrap();
        assert_eq!(data, GEMINI_DATA);
        assert!(cherry_import_url(&data).is_ok());
        let json = String::from_utf8(URL_SAFE_NO_PAD.decode(&data).unwrap()).unwrap();
        assert_eq!(
            json,
            format!(
                r#"{{"id":"luchikey-gemini","baseUrl":"https://sub2api.luchikey.com","apiKey":"{API_KEY}","name":"鹿池 (gemini)","type":"gemini"}}"#
            )
        );
    }

    #[test]
    fn trims_fields_and_trailing_slashes_like_the_web() {
        let padded = CherryImportInput {
            id: " luchikey-openai ".to_string(),
            name: "  LuchiKey ".to_string(),
            provider_type: " openai".to_string(),
            base_url: " https://sub2api.luchikey.com/v1/ ".to_string(),
            api_key: format!(" {API_KEY}\n"),
        };
        assert_eq!(cherry_import_data(&padded).unwrap(), OPENAI_DATA);
    }

    #[test]
    fn refuses_bad_fields_without_echoing_them() {
        let secret_key = "sk-secret-value-in-a-bad-input";
        let cases = [
            CherryImportInput {
                provider_type: "azure".to_string(),
                ..openai()
            },
            CherryImportInput {
                id: String::new(),
                ..openai()
            },
            CherryImportInput {
                id: "luchikey/../evil".to_string(),
                ..openai()
            },
            CherryImportInput {
                name: " ".to_string(),
                ..openai()
            },
            CherryImportInput {
                name: "Luchi\u{7}Key".to_string(),
                ..openai()
            },
            CherryImportInput {
                name: "名".repeat(MAX_NAME_CHARS + 1),
                ..openai()
            },
            CherryImportInput {
                api_key: String::new(),
                ..openai()
            },
            CherryImportInput {
                api_key: "sk has space".to_string(),
                ..openai()
            },
            CherryImportInput {
                api_key: format!("{secret_key}\u{0}"),
                ..openai()
            },
            CherryImportInput {
                api_key: "k".repeat(MAX_API_KEY_CHARS + 1),
                ..openai()
            },
        ];
        for bad in cases {
            let error = cherry_import_data(&bad).unwrap_err();
            assert_eq!(error.kind, RelayErrorKind::InvalidRequest, "{error}");
            assert_eq!(error.reason.as_deref(), Some("CHERRY_IMPORT_INVALID"));
            assert!(!error.message.contains(secret_key), "{error}");
            assert!(!error.message.contains(API_KEY), "{error}");
        }
    }

    #[test]
    fn errors_reach_the_frontend_as_reason_codes_without_the_link_or_key() {
        // 前端按 kind + reason 给三种语言的提示，不再是一句写死的中文
        let refused = cherry_import_data(&input("openai", "http://x.example/v1", "LuchiKey"));
        let sent = serde_json::to_value(refused.unwrap_err()).unwrap();
        assert_eq!(sent["kind"], "invalidRequest");
        assert_eq!(sent["reason"], "CHERRY_IMPORT_INVALID");

        // 系统打不开：报错里的链接、数据和 Key 都换掉
        let data = cherry_import_data(&openai()).unwrap();
        let url = cherry_import_url(&data).unwrap();
        let secrets = [url.clone(), data.clone(), API_KEY.to_string()];
        let error = open_failed(
            &format!("ShellExecuteW failed for {url} (key {API_KEY}, data {data})"),
            &secrets,
        );
        assert_eq!(error.kind, RelayErrorKind::Local);
        assert_eq!(error.reason.as_deref(), Some("CHERRY_IMPORT_OPEN_FAILED"));
        assert!(error.message.contains("ShellExecuteW failed"), "{error}");
        for secret in &secrets {
            assert!(!error.message.contains(secret.as_str()), "{error}");
        }
        let sent = serde_json::to_value(&error).unwrap();
        assert_eq!(sent["kind"], "local");
        assert_eq!(sent["reason"], "CHERRY_IMPORT_OPEN_FAILED");
    }

    #[test]
    fn base_url_must_be_a_plain_https_address() {
        for good in [
            "https://sub2api.luchikey.com",
            "https://sub2api.luchikey.com/v1",
            "https://sub2api.luchikey.com/antigravity/v1",
            "https://relay.example:8443/api/v1",
            "https://127.0.0.1/v1",
        ] {
            let ok = input("openai", good, "LuchiKey");
            assert!(cherry_import_data(&ok).is_ok(), "{good}");
        }
        for bad in [
            "",
            "sub2api.luchikey.com/v1",
            "http://sub2api.luchikey.com/v1",
            "ftp://sub2api.luchikey.com/v1",
            "https:///v1",
            "https://user:pass@sub2api.luchikey.com/v1",
            "https://user@sub2api.luchikey.com/v1",
            "https://sub2api.luchikey.com/v1?key=1",
            "https://sub2api.luchikey.com/v1?",
            "https://sub2api.luchikey.com/v1#top",
            // 不是规范写法：大写、默认端口、反斜杠、空格、中间的换行、没编码的字符
            "HTTPS://SUB2API.LUCHIKEY.COM/v1",
            "https://sub2api.luchikey.com:443/v1",
            "https://evil.example\\@sub2api.luchikey.com/v1",
            "https://sub2api.luchikey.com/a b",
            "https://sub2api.luchikey.com/v\n1",
            "https://sub2api.luchikey.com/中转",
        ] {
            let refused = input("openai", bad, "LuchiKey");
            assert!(cherry_import_data(&refused).is_err(), "{bad:?}");
        }
        let long = format!(
            "https://sub2api.luchikey.com/{}",
            "a".repeat(MAX_BASE_URL_CHARS)
        );
        assert!(cherry_import_data(&input("openai", &long, "LuchiKey")).is_err());
    }

    #[test]
    fn the_frontend_sends_camel_case_fields_only() {
        let parsed: CherryImportInput = serde_json::from_value(serde_json::json!({
            "id": "luchikey-anthropic", "name": "LuchiKey", "type": "anthropic",
            "baseUrl": "https://sub2api.luchikey.com", "apiKey": API_KEY,
        }))
        .unwrap();
        assert_eq!(parsed.provider_type, "anthropic");
        assert_eq!(parsed.base_url, "https://sub2api.luchikey.com");
        // 不认多余的字段（比如想塞一个别的链接进来）
        let extra = serde_json::from_value::<CherryImportInput>(serde_json::json!({
            "id": "luchikey-openai", "name": "LuchiKey", "type": "openai",
            "baseUrl": "https://sub2api.luchikey.com/v1", "apiKey": API_KEY,
            "url": "cherrystudio://providers/other",
        }));
        assert!(extra.is_err());
    }
}
