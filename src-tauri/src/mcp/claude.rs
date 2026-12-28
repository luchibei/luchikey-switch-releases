//! Claude MCP 同步和导入模块

use serde_json::Value;
use std::collections::HashMap;

use crate::app_config::{McpApps, McpServer, MultiAppConfig};
use crate::error::AppError;

use super::validation::validate_server_spec;

fn should_sync_claude_mcp() -> bool {
    // Claude 未安装/未初始化时：通常 ~/.claude 目录与 ~/.claude.json 都不存在。
    // 按用户偏好：此时跳过写入/删除，不创建任何文件或目录。
    crate::config::get_claude_config_dir().exists() || crate::config::get_claude_mcp_path().exists()
}

/// 从 ~/.claude.json 导入 mcpServers 到统一结构（v3.7.0+）
/// 已存在的服务器将启用 Claude 应用，不覆盖其他字段和应用状态
pub fn import_from_claude(config: &mut MultiAppConfig) -> Result<usize, AppError> {
    let text_opt = crate::claude_mcp::read_mcp_json()?;
    let Some(text) = text_opt else { return Ok(0) };

    let v: Value = serde_json::from_str(text.trim_start_matches('\u{feff}'))
        .map_err(|e| AppError::McpValidation(format!("解析 ~/.claude.json 失败: {e}")))?;
    let Some(map) = v.get("mcpServers").and_then(|x| x.as_object()) else {
        return Ok(0);
    };

    // 确保新结构存在
    let servers = config.mcp.servers.get_or_insert_with(HashMap::new);

    let mut changed = 0;
    let mut errors = Vec::new();

    for (id, spec) in map.iter() {
        // 校验：单项失败不中止，收集错误继续处理
        if let Err(e) = validate_server_spec(spec) {
            log::warn!("跳过无效 MCP 服务器 '{id}': {e}");
            errors.push(format!("{id}: {e}"));
            continue;
        }

        if let Some(existing) = servers.get_mut(id) {
            // 已存在：仅启用 Claude 应用
            if !existing.apps.claude {
                existing.apps.claude = true;
                changed += 1;
                log::info!("MCP 服务器 '{id}' 已启用 Claude 应用");
            }
        } else {
            // 新建服务器：默认仅启用 Claude
            servers.insert(
                id.clone(),
                McpServer {
                    id: id.clone(),
                    name: id.clone(),
                    server: spec.clone(),
                    apps: McpApps {
                        agy: false,
                        claude: true,
                        codex: false,
                        gemini: false,
                        grokbuild: false,
                        opencode: false,
                        hermes: false,
                        mcode: false,
                        kimi: false,
                        copilot: false,
                        codebuddy: false,
                        dsh: false,
                        workbuddy: false,
                        pi: false,
                        omp: false,
                        zcode: false,
                        qoder: false,
                        stepcode: false,
                    },
                    description: None,
                    homepage: None,
                    docs: None,
                    tags: Vec::new(),
                },
            );
            changed += 1;
            log::info!("导入新 MCP 服务器 '{id}'");
        }
    }

    if !errors.is_empty() {
        log::warn!("导入完成，但有 {} 项失败: {:?}", errors.len(), errors);
    }

    Ok(changed)
}

/// 将单个 MCP 服务器同步到 Claude live 配置
pub fn sync_single_server_to_claude(id: &str, server_spec: &Value) -> Result<(), AppError> {
    if !should_sync_claude_mcp() {
        return Ok(());
    }
    crate::claude_mcp::upsert_single_mcp_server(id, server_spec)
}

/// 从 Claude live 配置中移除单个 MCP 服务器
pub fn remove_server_from_claude(id: &str) -> Result<(), AppError> {
    if !should_sync_claude_mcp() {
        return Ok(());
    }
    crate::claude_mcp::remove_single_mcp_server(id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::TempUserHome;
    use serde_json::json;
    use serial_test::serial;
    use std::sync::{Arc, Barrier};

    #[test]
    #[serial]
    fn import_from_claude_accepts_leading_utf8_bom() {
        let _home = TempUserHome::new();
        let claude_path = crate::config::get_claude_mcp_path();
        std::fs::write(
            &claude_path,
            "\u{feff}{\"mcpServers\":{\"bom-srv\":{\"type\":\"stdio\",\"command\":\"uvx\",\"args\":[\"mcp-server\"]}}}",
        )
        .unwrap();

        let mut cfg = MultiAppConfig::default();
        let count = import_from_claude(&mut cfg).expect("import BOM-prefixed ~/.claude.json");
        assert_eq!(count, 1);
        let servers = cfg.mcp.servers.expect("mcp servers populated");
        assert!(servers.contains_key("bom-srv"));
        assert!(servers["bom-srv"].apps.claude);
    }

    #[test]
    #[serial]
    fn concurrent_sync_and_remove_single_server_to_claude_has_no_lost_updates() {
        let _home = TempUserHome::new();
        let claude_dir = crate::config::get_claude_config_dir();
        std::fs::create_dir_all(&claude_dir).unwrap();
        let claude_path = crate::config::get_claude_mcp_path();
        std::fs::write(
            &claude_path,
            serde_json::to_string_pretty(&json!({
                "hasCompletedOnboarding": true,
                "mcpServers": {
                    "keep-me": { "type": "stdio", "command": "uvx", "args": ["keep"] },
                    "drop-0": { "type": "stdio", "command": "uvx", "args": ["drop-0"] },
                    "drop-1": { "type": "stdio", "command": "uvx", "args": ["drop-1"] }
                }
            }))
            .unwrap(),
        )
        .unwrap();

        let add_count = 8usize;
        let remove_ids = ["drop-0", "drop-1"];
        let barrier = Arc::new(Barrier::new(add_count + remove_ids.len()));
        let mut handles = Vec::new();

        for i in 0..add_count {
            let b = Arc::clone(&barrier);
            handles.push(std::thread::spawn(move || {
                let id = format!("srv-{i}");
                let spec = json!({
                    "type": "stdio",
                    "command": "uvx",
                    "args": [format!("pkg-{i}")]
                });
                b.wait();
                sync_single_server_to_claude(&id, &spec)
            }));
        }

        for id in remove_ids {
            let b = Arc::clone(&barrier);
            handles.push(std::thread::spawn(move || {
                b.wait();
                remove_server_from_claude(id)
            }));
        }

        for handle in handles {
            handle.join().expect("thread must not panic").unwrap();
        }

        let raw = std::fs::read_to_string(&claude_path).unwrap();
        let root: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(root["hasCompletedOnboarding"], json!(true));
        let servers = root["mcpServers"].as_object().expect("mcpServers object");
        assert!(servers.contains_key("keep-me"));
        assert!(!servers.contains_key("drop-0"));
        assert!(!servers.contains_key("drop-1"));
        for i in 0..add_count {
            let key = format!("srv-{i}");
            assert!(
                servers.contains_key(&key),
                "lost update under concurrent Claude MCP sync: missing {key}"
            );
        }
    }
}
