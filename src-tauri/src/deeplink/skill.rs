//! Skill import from deep link
//!
//! Handles importing skill repository configurations and installing targeted
//! skill directories via ccswitch:// / luchikey:// URLs.

use super::DeepLinkImportRequest;
use crate::app_config::AppType;
use crate::error::AppError;
use crate::services::skill::{DiscoverableSkill, SkillRepo, SkillService, GITHUB_HOST};
use crate::store::AppState;
use serde::{Deserialize, Serialize};
use std::str::FromStr;

/// Result of importing a skill deep link.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillDeepLinkImportResult {
    /// Primary identifier: installed skill ID (`owner/name:directory`) when installed,
    /// or `owner/name` when only the repository was registered.
    pub key: String,
    /// Repository coordinate (`owner/name`).
    pub repo: String,
    /// Installed SSOT directory name when a skill directory was installed.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub installed_directory: Option<String>,
    /// Installed skill database ID when a skill directory was installed.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub installed_skill_id: Option<String>,
}

/// Import a skill repository (and install the requested `directory` when present) from a deep link.
pub async fn import_skill_from_deeplink(
    state: &AppState,
    skill_service: &SkillService,
    request: DeepLinkImportRequest,
) -> Result<SkillDeepLinkImportResult, AppError> {
    // Verify this is a skill request
    if request.resource != "skill" {
        return Err(AppError::InvalidInput(format!(
            "Expected skill resource, got '{}'",
            request.resource
        )));
    }
    crate::scope::Feature::Skills.require()?;

    // Parse repo
    let repo_str = request
        .repo
        .ok_or_else(|| AppError::InvalidInput("Missing 'repo' field for skill".to_string()))?;

    let parts: Vec<&str> = repo_str.split('/').collect();
    if parts.len() != 2 || parts[0].trim().is_empty() || parts[1].trim().is_empty() {
        return Err(AppError::InvalidInput(format!(
            "Invalid repo format: expected 'owner/name', got '{repo_str}'"
        )));
    }
    let owner = parts[0].trim().to_string();
    let name = parts[1].trim().to_string();
    let branch = request
        .branch
        .as_deref()
        .map(str::trim)
        .filter(|b| !b.is_empty())
        .unwrap_or("main")
        .to_string();

    // deeplink 是不可信输入，且 branch 会被拼进归档下载 URL：URL 解析会消解点段，
    // `../../../releases/download/v1/evil` 之类会把落点改写成攻击者可上传的
    // release asset。主防线在 SkillService::download_repo，这里是入库前的纵深拦截，
    // 让用户当场看到错误而不是让脏数据沉淀进 skill_repos 表。
    SkillService::validate_repo_ref(&owner, &name, &branch).map_err(|_| {
        AppError::InvalidInput(format!(
            "Invalid skill repository reference: '{owner}/{name}' branch '{branch}'"
        ))
    })?;

    // Validate `directory` (when present) before mutating DB or attempting installation.
    let validated_dir = match request
        .directory
        .as_deref()
        .map(str::trim)
        .filter(|d| !d.is_empty())
    {
        Some(raw_dir) => {
            let (normalized, _install_name) =
                SkillService::validate_skill_source_directory(raw_dir).ok_or_else(|| {
                    AppError::InvalidInput(format!("Invalid skill directory path: '{raw_dir}'"))
                })?;
            Some(normalized)
        }
        None => None,
    };

    let target_app = match request
        .app
        .as_deref()
        .map(str::trim)
        .filter(|a| !a.is_empty())
    {
        Some(app_str) => {
            let parsed = AppType::from_str(app_str).map_err(|_| {
                AppError::InvalidInput(format!("Invalid skill app type: '{app_str}'"))
            })?;
            if matches!(parsed, AppType::ClaudeDesktop | AppType::OpenClaw) {
                return Err(AppError::InvalidInput(format!(
                    "App '{app_str}' does not support Skills"
                )));
            }
            parsed
        }
        None => AppType::Claude,
    };

    let enabled = request.enabled.unwrap_or(true);
    let repo_key = format!("{owner}/{name}");

    // 保存前记录既有同主键仓库，安装失败时新建则删、既有则恢复原记录。
    let previous_repo = state
        .db
        .get_skill_repos()?
        .into_iter()
        .find(|existing| existing.owner == owner && existing.name == name);

    // Save repository record
    let repo = SkillRepo {
        host: GITHUB_HOST.to_string(),
        owner: owner.clone(),
        name: name.clone(),
        branch: branch.clone(),
        enabled,
    };
    state.db.save_skill_repo(&repo)?;
    log::info!("Successfully added skill repo '{repo_key}'");

    // When `directory` is specified and enabled != false, install the requested skill via SkillService.
    if enabled {
        if let Some(directory) = validated_dir {
            let discoverable = DiscoverableSkill {
                key: format!("{repo_key}:{directory}"),
                name: String::new(),
                description: String::new(),
                directory: directory.clone(),
                readme_url: None,
                repo_host: GITHUB_HOST.to_string(),
                repo_owner: owner.clone(),
                repo_name: name.clone(),
                repo_branch: branch,
            };
            let installed = match skill_service
                .install(&state.db, &discoverable, &target_app)
                .await
            {
                Ok(installed) => installed,
                Err(install_err) => {
                    let rollback_res = match previous_repo.as_ref() {
                        Some(prev) => state.db.save_skill_repo(prev),
                        None => state.db.delete_skill_repo(&owner, &name),
                    };
                    if let Err(rollback_err) = rollback_res {
                        return Err(AppError::Message(format!(
                            "安装技能失败: {install_err}; 回滚技能仓库记录失败: {rollback_err}"
                        )));
                    }
                    return Err(AppError::Message(install_err.to_string()));
                }
            };
            log::info!(
                "Successfully installed skill '{}' (dir '{}') from deep link for {:?}",
                installed.id,
                installed.directory,
                target_app
            );
            return Ok(SkillDeepLinkImportResult {
                key: installed.id.clone(),
                repo: repo_key,
                installed_directory: Some(installed.directory),
                installed_skill_id: Some(installed.id),
            });
        }
    }

    Ok(SkillDeepLinkImportResult {
        key: repo_key.clone(),
        repo: repo_key,
        installed_directory: None,
        installed_skill_id: None,
    })
}
