//! Deep link URL parser
//!
//! Parses ccswitch:// URLs into DeepLinkImportRequest structures.

use super::utils::{decode_base64_param, validate_provider_urls, validate_url};
use super::DeepLinkImportRequest;
use crate::error::AppError;
use std::collections::HashMap;
use url::Url;

/// 深链接整条 URL 上限（64 KiB），防止超大 URL 在 Base64/查询解码阶段消耗过多内存
const MAX_DEEPLINK_URL_BYTES: usize = 64 * 1024;

/// Parse a ccswitch:// URL into a DeepLinkImportRequest
///
/// Expected format:
/// ccswitch://v1/import?resource={type}&...
pub fn parse_deeplink_url(url_str: &str) -> Result<DeepLinkImportRequest, AppError> {
    if url_str.len() > MAX_DEEPLINK_URL_BYTES {
        return Err(AppError::InvalidInput(format!(
            "Deep link URL too long (max {MAX_DEEPLINK_URL_BYTES} bytes)"
        )));
    }
    // Parse URL
    let url = Url::parse(url_str)
        .map_err(|e| AppError::InvalidInput(format!("Invalid deep link URL: {e}")))?;

    // Validate scheme: this edition's own scheme, plus the upstream one (same format)
    let scheme = url.scheme();
    if !crate::edition::is_accepted_deeplink_scheme(scheme) {
        return Err(AppError::InvalidInput(format!(
            "Invalid scheme: expected '{}', got '{scheme}'",
            crate::edition::DEEPLINK_SCHEME
        )));
    }

    // Extract version from host
    let version = url
        .host_str()
        .ok_or_else(|| AppError::InvalidInput("Missing version in URL host".to_string()))?
        .to_string();

    // Validate version
    if version != "v1" {
        return Err(AppError::InvalidInput(format!(
            "Unsupported protocol version: {version}"
        )));
    }

    // Extract path (should be "/import")
    let path = url.path();
    if path != "/import" {
        return Err(AppError::InvalidInput(format!(
            "Invalid path: expected '/import', got '{path}'"
        )));
    }

    // Parse query parameters (reject duplicate keys rather than silently overwriting)
    let mut params: HashMap<String, String> = HashMap::new();
    for (k, v) in url.query_pairs() {
        let key = k.into_owned();
        if params.insert(key.clone(), v.into_owned()).is_some() {
            return Err(AppError::InvalidInput(format!(
                "Duplicate query parameter: '{key}'"
            )));
        }
    }

    // Extract and validate resource type
    let resource = params
        .get("resource")
        .ok_or_else(|| AppError::InvalidInput("Missing 'resource' parameter".to_string()))?
        .clone();

    // Dispatch to appropriate parser based on resource type
    match resource.as_str() {
        "provider" => parse_provider_deeplink(&params, version, resource),
        "prompt" => parse_prompt_deeplink(&params, version, resource),
        "mcp" => parse_mcp_deeplink(&params, version, resource),
        "skill" => parse_skill_deeplink(&params, version, resource),
        _ => Err(AppError::InvalidInput(format!(
            "Unsupported resource type: {resource}"
        ))),
    }
}

/// Parse provider deep link parameters
/// 内置图标名的形状：小写字母、数字、`-`、`_`、`.`，不超过 64 个字符。
/// 只看形状，不核对图标是否存在（前端找不到时显示首字母）。
fn is_builtin_icon_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 64
        && name
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, '-' | '_' | '.'))
}

fn parse_provider_deeplink(
    params: &HashMap<String, String>,
    version: String,
    resource: String,
) -> Result<DeepLinkImportRequest, AppError> {
    let app = params
        .get("app")
        .ok_or_else(|| AppError::InvalidInput("Missing 'app' parameter".to_string()))?
        .clone();

    // Validate app type.
    if !matches!(
        app.as_str(),
        "agy"
            | "copilot"
            | "claude"
            | "claude-desktop"
            | "codex"
            | "gemini"
            | "grokbuild"
            | "opencode"
            | "openclaw"
            | "hermes"
            | "pi"
            | "mcode"
            | "kimi"
            | "dsh"
            | "omp"
            | "workbuddy"
            | "zcode"
            | "qoder"
            | "stepcode"
    ) {
        return Err(AppError::InvalidInput(format!(
            "Invalid provider app type: '{app}'"
        )));
    }

    let name = params
        .get("name")
        .ok_or_else(|| AppError::InvalidInput("Missing 'name' parameter".to_string()))?
        .clone();
    if name.trim().is_empty() {
        return Err(AppError::InvalidInput(
            "Parameter 'name' cannot be empty".to_string(),
        ));
    }

    // Make these optional for config file auto-fill (v3.8+)
    let homepage = params.get("homepage").cloned();
    let endpoint = params.get("endpoint").cloned();
    let api_key = params.get("apiKey").cloned();

    // Validate URLs only if provided
    validate_provider_urls(endpoint.as_deref(), homepage.as_deref())?;

    // Extract optional fields
    let model = params.get("model").cloned();
    // 这几家的节点没有模型就选不到任何模型（见 `provider::build_pi_family_settings`）；
    // WorkBuddy 的卡至少要一个模型才能保存，ZCode / Qoder / StepCode 的自定义地址没有内置模型可回落
    if matches!(
        app.as_str(),
        "pi" | "mcode" | "kimi" | "dsh" | "omp" | "workbuddy" | "zcode" | "qoder" | "stepcode"
    ) && model.as_deref().is_none_or(|model| model.trim().is_empty())
    {
        return Err(AppError::InvalidInput(format!(
            "{app} providers need a model; add 'model' to the link"
        )));
    }
    let notes = params.get("notes").cloned();
    let haiku_model = params.get("haikuModel").cloned();
    let sonnet_model = params.get("sonnetModel").cloned();
    let opus_model = params.get("opusModel").cloned();
    let fable_model = params.get("fableModel").cloned();
    // 在解析阶段就核对，用户当场看到「这个应用不支持这种接口」，而不是确认导入之后才失败
    let api_format = params.get("apiFormat").cloned();
    if let Some(ref format) = api_format {
        super::provider::check_api_format(&app, format)?;
    }
    // icon 只收内置图标名。图片要走下载后重新编码的流程，不能借这个参数直接把
    // data URI 之类的内容塞进库；不合格的值丢掉，退回首字母图标，不让整条链接失败
    let icon = params
        .get("icon")
        .map(|v| v.trim().to_lowercase())
        .filter(|v| is_builtin_icon_name(v));
    // iconUrl 只在确认框里由专门的命令下载（见 `icon_fetch`）。形状不合格的地址同样丢掉，
    // 不让整条链接失败
    let icon_url = params
        .get("iconUrl")
        .and_then(|v| super::icon_fetch::parse_icon_url(v))
        .map(|url| url.to_string());
    let config = params.get("config").cloned();
    let config_format = params.get("configFormat").cloned();
    // 远程配置还没实现。在解析阶段就拒绝，用户当场看到原因，而不是确认导入之后才失败
    if params.contains_key("configUrl") {
        return Err(AppError::InvalidInput(
            "'configUrl' is not supported yet; pass the config inline with 'config' (Base64)"
                .to_string(),
        ));
    }
    let config_url = None;
    let enabled = params
        .get("enabled")
        .map(|v| {
            v.parse::<bool>().map_err(|_| {
                AppError::InvalidInput(format!("Invalid boolean for 'enabled': '{v}'"))
            })
        })
        .transpose()?;

    // Extract usage script fields (v3.9+)
    let usage_enabled = params
        .get("usageEnabled")
        .map(|v| {
            v.parse::<bool>().map_err(|_| {
                AppError::InvalidInput(format!("Invalid boolean for 'usageEnabled': '{v}'"))
            })
        })
        .transpose()?;
    let usage_script = params.get("usageScript").cloned();
    let usage_api_key = params.get("usageApiKey").cloned();
    let usage_base_url = params.get("usageBaseUrl").cloned();
    if let Some(ref ubu) = usage_base_url {
        if ubu.chars().any(char::is_control) {
            return Err(AppError::InvalidInput(
                "Invalid URL for 'usageBaseUrl': control characters are not allowed".to_string(),
            ));
        }
        let trimmed = ubu.trim();
        if !trimmed.is_empty() {
            validate_url(trimmed, "usageBaseUrl")?;
        }
    }
    let usage_access_token = params.get("usageAccessToken").cloned();
    let usage_user_id = params.get("usageUserId").cloned();
    let usage_auto_interval = params
        .get("usageAutoInterval")
        .map(|v| {
            v.parse::<u64>().map_err(|_| {
                AppError::InvalidInput(format!("Invalid integer for 'usageAutoInterval': '{v}'"))
            })
        })
        .transpose()?;

    let request = DeepLinkImportRequest {
        version,
        resource,
        app: Some(app),
        name: Some(name),
        enabled,
        homepage,
        endpoint,
        api_key,
        icon,
        model,
        notes,
        haiku_model,
        sonnet_model,
        opus_model,
        fable_model,
        api_format,
        content: None,
        description: None,
        apps: None,
        repo: None,
        directory: None,
        branch: None,
        config,
        config_format,
        config_url,
        icon_url,
        usage_enabled,
        usage_script,
        usage_api_key,
        usage_base_url,
        usage_access_token,
        usage_user_id,
        usage_auto_interval,
    };
    // 累加式应用会把某些写法当成命令、环境变量或文件引用，解析阶段就拒绝
    if let Ok(app_type) = request
        .app
        .as_deref()
        .unwrap_or("")
        .parse::<crate::AppType>()
    {
        super::provider::check_link_values(&app_type, &request)?;
    }
    Ok(request)
}

/// Parse prompt deep link parameters
fn parse_prompt_deeplink(
    params: &HashMap<String, String>,
    version: String,
    resource: String,
) -> Result<DeepLinkImportRequest, AppError> {
    let app = params
        .get("app")
        .ok_or_else(|| AppError::InvalidInput("Missing 'app' parameter for prompt".to_string()))?
        .clone();

    // Validate app type
    if !matches!(
        app.as_str(),
        "claude"
            | "codex"
            | "gemini"
            | "agy"
            | "grokbuild"
            | "opencode"
            | "openclaw"
            | "hermes"
            | "pi"
            | "mcode"
            | "copilot"
            | "stepcode"
    ) {
        return Err(AppError::InvalidInput(format!(
            "Invalid app type: must be 'claude', 'codex', 'gemini', 'agy', 'copilot', 'grokbuild', 'opencode', 'openclaw', 'hermes', 'pi', 'mcode', or 'stepcode', got '{app}'"
        )));
    }

    let name = params
        .get("name")
        .ok_or_else(|| AppError::InvalidInput("Missing 'name' parameter for prompt".to_string()))?
        .clone();
    if name.trim().is_empty() {
        return Err(AppError::InvalidInput(
            "Parameter 'name' cannot be empty".to_string(),
        ));
    }

    let content = params
        .get("content")
        .ok_or_else(|| {
            AppError::InvalidInput("Missing 'content' parameter for prompt".to_string())
        })?
        .clone();
    let decoded_content = decode_base64_param("content", &content)?;
    String::from_utf8(decoded_content)
        .map_err(|e| AppError::InvalidInput(format!("Invalid UTF-8 in content: {e}")))?;

    let description = params.get("description").cloned();
    let enabled = params
        .get("enabled")
        .map(|v| {
            v.parse::<bool>().map_err(|_| {
                AppError::InvalidInput(format!("Invalid boolean for 'enabled': '{v}'"))
            })
        })
        .transpose()?;

    Ok(DeepLinkImportRequest {
        version,
        resource,
        app: Some(app),
        name: Some(name),
        enabled,
        content: Some(content),
        description,
        icon: None,
        homepage: None,
        endpoint: None,
        api_key: None,
        model: None,
        notes: None,
        haiku_model: None,
        sonnet_model: None,
        opus_model: None,
        fable_model: None,
        api_format: None,
        apps: None,
        repo: None,
        directory: None,
        branch: None,
        config: None,
        config_format: None,
        config_url: None,
        icon_url: None,
        usage_enabled: None,
        usage_script: None,
        usage_api_key: None,
        usage_base_url: None,
        usage_access_token: None,
        usage_user_id: None,
        usage_auto_interval: None,
    })
}

/// Parse MCP deep link parameters
fn parse_mcp_deeplink(
    params: &HashMap<String, String>,
    version: String,
    resource: String,
) -> Result<DeepLinkImportRequest, AppError> {
    let apps = params
        .get("apps")
        .ok_or_else(|| AppError::InvalidInput("Missing 'apps' parameter for MCP".to_string()))?
        .clone();

    // Validate apps using the single source of truth (`parse_mcp_apps`) so
    // unknown names and unsupported-only targets (e.g. `apps=openclaw`) fail immediately at parse time.
    super::mcp::parse_mcp_apps(&apps)?;

    let config = params
        .get("config")
        .ok_or_else(|| AppError::InvalidInput("Missing 'config' parameter for MCP".to_string()))?
        .clone();
    let decoded_config = decode_base64_param("config", &config)?;
    let config_str = String::from_utf8(decoded_config)
        .map_err(|e| AppError::InvalidInput(format!("Invalid UTF-8 in config: {e}")))?;
    let config_json: serde_json::Value = serde_json::from_str(&config_str)
        .map_err(|e| AppError::InvalidInput(format!("Invalid JSON in MCP config: {e}")))?;
    let mcp_servers = config_json
        .get("mcpServers")
        .and_then(|v| v.as_object())
        .ok_or_else(|| {
            AppError::InvalidInput("MCP config must contain 'mcpServers' object".to_string())
        })?;
    if mcp_servers.is_empty() {
        return Err(AppError::InvalidInput(
            "No MCP servers found in config".to_string(),
        ));
    }

    let enabled = params
        .get("enabled")
        .map(|v| {
            v.parse::<bool>().map_err(|_| {
                AppError::InvalidInput(format!("Invalid boolean for 'enabled': '{v}'"))
            })
        })
        .transpose()?;

    Ok(DeepLinkImportRequest {
        version,
        resource,
        apps: Some(apps),
        enabled,
        config: Some(config),
        config_format: Some("json".to_string()), // MCP config is always JSON
        app: None,
        name: None,
        icon: None,
        homepage: None,
        endpoint: None,
        api_key: None,
        model: None,
        notes: None,
        haiku_model: None,
        sonnet_model: None,
        opus_model: None,
        fable_model: None,
        api_format: None,
        content: None,
        description: None,
        repo: None,
        directory: None,
        branch: None,
        config_url: None,
        icon_url: None,
        usage_enabled: None,
        usage_script: None,
        usage_api_key: None,
        usage_base_url: None,
        usage_access_token: None,
        usage_user_id: None,
        usage_auto_interval: None,
    })
}

/// Parse skill deep link parameters
fn parse_skill_deeplink(
    params: &HashMap<String, String>,
    version: String,
    resource: String,
) -> Result<DeepLinkImportRequest, AppError> {
    let repo = params
        .get("repo")
        .ok_or_else(|| AppError::InvalidInput("Missing 'repo' parameter for skill".to_string()))?
        .clone();

    // Validate repo format (should be "owner/name" with non-empty owner and name)
    let mut parts = repo.split('/');
    let (Some(owner), Some(name), None) = (parts.next(), parts.next(), parts.next()) else {
        return Err(AppError::InvalidInput(format!(
            "Invalid repo format: expected 'owner/name', got '{repo}'"
        )));
    };
    let owner = owner.trim();
    let name = name.trim();
    if owner.is_empty() || name.is_empty() {
        return Err(AppError::InvalidInput(format!(
            "Invalid repo format: expected 'owner/name', got '{repo}'"
        )));
    }

    let directory = params
        .get("directory")
        .map(|d| d.trim())
        .filter(|d| !d.is_empty())
        .map(|d| {
            crate::services::skill::SkillService::validate_skill_source_directory(d)
                .map(|(normalized, _)| normalized)
                .ok_or_else(|| {
                    AppError::InvalidInput(format!("Invalid skill directory path: '{d}'"))
                })
        })
        .transpose()?;
    let branch = params
        .get("branch")
        .map(|b| b.trim().to_string())
        .filter(|b| !b.is_empty());
    let branch_ref = branch.as_deref().unwrap_or("main");
    crate::services::skill::SkillService::validate_repo_ref(owner, name, branch_ref).map_err(
        |_| {
            AppError::InvalidInput(format!(
                "Invalid skill repository reference: '{owner}/{name}' branch '{branch_ref}'"
            ))
        },
    )?;
    let app = params
        .get("app")
        .map(|a| a.trim())
        .filter(|a| !a.is_empty())
        .map(|a| {
            let parsed = a
                .parse::<crate::AppType>()
                .map_err(|_| AppError::InvalidInput(format!("Invalid skill app type: '{a}'")))?;
            if matches!(
                parsed,
                crate::AppType::ClaudeDesktop | crate::AppType::OpenClaw
            ) {
                return Err(AppError::InvalidInput(format!(
                    "App '{a}' does not support Skills"
                )));
            }
            Ok(parsed.as_str().to_string())
        })
        .transpose()?;
    let enabled = params
        .get("enabled")
        .map(|v| {
            v.parse::<bool>().map_err(|_| {
                AppError::InvalidInput(format!("Invalid boolean for 'enabled': '{v}'"))
            })
        })
        .transpose()?;

    Ok(DeepLinkImportRequest {
        version,
        resource,
        repo: Some(repo),
        directory,
        branch,
        icon: None,
        app,
        name: None,
        enabled,
        homepage: None,
        endpoint: None,
        api_key: None,
        model: None,
        notes: None,
        haiku_model: None,
        sonnet_model: None,
        opus_model: None,
        fable_model: None,
        api_format: None,
        content: None,
        description: None,
        apps: None,
        config: None,
        config_format: None,
        config_url: None,
        icon_url: None,
        usage_enabled: None,
        usage_script: None,
        usage_api_key: None,
        usage_base_url: None,
        usage_access_token: None,
        usage_user_id: None,
        usage_auto_interval: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_provider_rejects_invalid_usage_base_url() {
        for bad in ["javascript:alert(1)", "file:///etc/passwd", "not-a-url"] {
            let link = Url::parse_with_params(
                "ccswitch://v1/import",
                &[
                    ("resource", "provider"),
                    ("app", "claude"),
                    ("name", "Test"),
                    ("endpoint", "https://api.example.com"),
                    ("apiKey", "sk-1"),
                    ("usageBaseUrl", bad),
                ],
            )
            .unwrap()
            .to_string();
            let res = parse_deeplink_url(&link);
            assert!(
                res.is_err(),
                "invalid usageBaseUrl '{bad}' must be rejected, got: {res:?}"
            );
        }

        let valid = "ccswitch://v1/import?resource=provider&app=claude&name=Test&endpoint=https%3A%2F%2Fapi.example.com&apiKey=sk-1&usageBaseUrl=https%3A%2F%2Fusage.example.com";
        assert!(parse_deeplink_url(valid).is_ok());
    }

    #[test]
    fn parse_provider_accepts_qoder_with_model_and_rejects_without_model() {
        let missing_model = "ccswitch://v1/import?resource=provider&app=qoder&name=MyQoder&endpoint=https%3A%2F%2Fapi.example.com%2Fv1&apiKey=sk-1";
        let err = parse_deeplink_url(missing_model)
            .expect_err("qoder provider without model must be rejected");
        assert!(err.to_string().contains("model"), "{err}");

        let valid = "ccswitch://v1/import?resource=provider&app=qoder&name=MyQoder&endpoint=https%3A%2F%2Fapi.example.com%2Fv1&apiKey=sk-1&model=qwen3-coder";
        let req = parse_deeplink_url(valid).expect("qoder provider with model must parse");
        assert_eq!(req.app.as_deref(), Some("qoder"));
        assert_eq!(req.model.as_deref(), Some("qwen3-coder"));
    }

    #[test]
    fn parse_skill_rejects_hostile_branch_and_repo_refs_at_parse_time() {
        for bad_branch in [
            "../../../releases/download/v1/evil",
            "a/../b",
            "main?foo=1",
            "main#frag",
            "main%2f..",
            "/leading-slash",
        ] {
            let link = Url::parse_with_params(
                "ccswitch://v1/import",
                &[
                    ("resource", "skill"),
                    ("repo", "example/skills"),
                    ("branch", bad_branch),
                ],
            )
            .unwrap()
            .to_string();
            let err = parse_deeplink_url(&link).expect_err(&format!(
                "hostile skill branch '{bad_branch}' must fail at parse time"
            ));
            assert!(
                err.to_string()
                    .contains("Invalid skill repository reference"),
                "{bad_branch}: {err}"
            );
        }

        for bad_repo in ["../evil/repo", "owner/repo?x=1", "bad owner/repo"] {
            let link = Url::parse_with_params(
                "ccswitch://v1/import",
                &[("resource", "skill"), ("repo", bad_repo)],
            )
            .unwrap()
            .to_string();
            assert!(
                parse_deeplink_url(&link).is_err(),
                "hostile skill repo '{bad_repo}' must fail at parse time"
            );
        }
    }

    #[test]
    fn parse_prompt_rejects_whitespace_only_name() {
        for bad_name in ["", "   ", "\t\n"] {
            let link = Url::parse_with_params(
                "ccswitch://v1/import",
                &[
                    ("resource", "prompt"),
                    ("app", "claude"),
                    ("name", bad_name),
                    ("content", "aGVsbG8="),
                ],
            )
            .unwrap()
            .to_string();
            let err = parse_deeplink_url(&link).expect_err(&format!(
                "blank prompt name {bad_name:?} must be rejected at parse time"
            ));
            assert!(err.to_string().contains("name"), "{bad_name:?}: {err}");
        }
    }

    #[test]
    fn parse_prompt_rejects_invalid_base64_or_utf8_content() {
        // Invalid Base64
        let bad_b64 =
            "ccswitch://v1/import?resource=prompt&app=claude&name=Prompt&content=!!!not-base64!!!";
        assert!(parse_deeplink_url(bad_b64).is_err());

        // Valid Base64, invalid UTF-8 (0xFF 0xFE)
        let bad_utf8 = "ccswitch://v1/import?resource=prompt&app=claude&name=Prompt&content=//4=";
        let err = parse_deeplink_url(bad_utf8).expect_err("non-UTF-8 prompt content must fail");
        assert!(err.to_string().contains("UTF-8"), "{err}");
    }

    #[test]
    fn parse_mcp_rejects_invalid_base64_utf8_json_or_empty_servers() {
        use base64::prelude::*;

        // Invalid Base64
        let bad_b64 = "ccswitch://v1/import?resource=mcp&apps=claude&config=!!!not-base64!!!";
        assert!(parse_deeplink_url(bad_b64).is_err());

        // Invalid UTF-8
        let bad_utf8 = "ccswitch://v1/import?resource=mcp&apps=claude&config=//4=";
        let err = parse_deeplink_url(bad_utf8).expect_err("non-UTF-8 MCP config must fail");
        assert!(err.to_string().contains("UTF-8"), "{err}");

        // Invalid JSON
        let bad_json = BASE64_URL_SAFE_NO_PAD.encode("not-json");
        let err = parse_deeplink_url(&format!(
            "ccswitch://v1/import?resource=mcp&apps=claude&config={bad_json}"
        ))
        .expect_err("invalid JSON MCP config must fail");
        assert!(err.to_string().contains("JSON"), "{err}");

        // Missing mcpServers
        let missing = BASE64_URL_SAFE_NO_PAD.encode("{}");
        let err = parse_deeplink_url(&format!(
            "ccswitch://v1/import?resource=mcp&apps=claude&config={missing}"
        ))
        .expect_err("MCP config missing mcpServers must fail");
        assert!(err.to_string().contains("mcpServers"), "{err}");

        // Empty mcpServers
        let empty = BASE64_URL_SAFE_NO_PAD.encode(r#"{"mcpServers":{}}"#);
        let err = parse_deeplink_url(&format!(
            "ccswitch://v1/import?resource=mcp&apps=claude&config={empty}"
        ))
        .expect_err("MCP config with empty mcpServers must fail");
        assert!(err.to_string().contains("No MCP servers"), "{err}");
    }
}
