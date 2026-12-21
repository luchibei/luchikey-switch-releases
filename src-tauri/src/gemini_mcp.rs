use serde_json::{Map, Value};
use std::fs;
use std::path::{Path, PathBuf};

use crate::config::atomic_write_private;
use crate::error::AppError;
use crate::gemini_config::get_gemini_settings_path;

/// 获取 Gemini MCP 配置文件路径（~/.gemini/settings.json）
fn user_config_path() -> PathBuf {
    get_gemini_settings_path()
}

fn read_json_value(path: &Path) -> Result<Value, AppError> {
    if !path.exists() {
        return Ok(serde_json::json!({}));
    }
    let content = fs::read_to_string(path).map_err(|e| AppError::io(path, e))?;
    let value: Value = serde_json::from_str(content.trim_start_matches('\u{feff}'))
        .map_err(|e| AppError::json(path, e))?;
    Ok(value)
}

fn write_json_value(path: &Path, value: &Value) -> Result<(), AppError> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| AppError::io(parent, e))?;
    }
    let json =
        serde_json::to_string_pretty(value).map_err(|e| AppError::JsonSerialize { source: e })?;
    atomic_write_private(path, json.as_bytes())
}

/// 读取 Gemini settings.json 中的 mcpServers 映射
///
/// 执行反向格式转换以保持与统一 MCP 结构的兼容性：
/// - httpUrl → url + type: "http"
/// - 仅有 url 字段 → 补齐 type: "sse"（Gemini 以字段名推断传输类型）
/// - 仅有 command 字段 → 补齐 type: "stdio"
pub fn read_mcp_servers_map() -> Result<std::collections::HashMap<String, Value>, AppError> {
    let path = user_config_path();
    if !path.exists() {
        return Ok(std::collections::HashMap::new());
    }

    let root = read_json_value(&path)?;
    let mut servers: std::collections::HashMap<String, Value> = root
        .get("mcpServers")
        .and_then(|v| v.as_object())
        .map(|obj| obj.iter().map(|(k, v)| (k.clone(), v.clone())).collect())
        .unwrap_or_default();

    // 反向格式转换：Gemini 特有格式 → 统一 MCP 格式
    for (_, spec) in servers.iter_mut() {
        if let Some(obj) = spec.as_object_mut() {
            // httpUrl → url + type: "http"
            if let Some(http_url) = obj.remove("httpUrl") {
                obj.insert("url".to_string(), http_url);
                obj.insert("type".to_string(), Value::String("http".to_string()));
            }

            // Gemini CLI 不使用 type 字段：这里补齐成统一结构，便于校验与导入
            if obj.get("type").is_none() {
                if obj.contains_key("command") {
                    obj.insert("type".to_string(), Value::String("stdio".to_string()));
                } else if obj.contains_key("url") {
                    obj.insert("type".to_string(), Value::String("sse".to_string()));
                }
            }
        }
    }

    Ok(servers)
}

fn convert_spec_to_gemini_obj(id: &str, spec: &Value) -> Result<Map<String, Value>, AppError> {
    let mut obj = if let Some(map) = spec.as_object() {
        map.clone()
    } else {
        return Err(AppError::McpValidation(format!(
            "MCP 服务器 '{id}' 不是对象"
        )));
    };

    // 提取 server 字段（如果存在）
    if let Some(server_val) = obj.remove("server") {
        let server_obj = server_val.as_object().cloned().ok_or_else(|| {
            AppError::McpValidation(format!("MCP 服务器 '{id}' server 字段不是对象"))
        })?;
        obj = server_obj;
    }

    // Gemini CLI 格式转换：
    // - Gemini 不使用 "type" 字段（从字段名推断传输类型）
    // - HTTP 使用 "httpUrl" 字段，SSE 使用 "url" 字段
    let transport_type = obj.get("type").and_then(|v| v.as_str());
    if transport_type == Some("http") {
        // HTTP streaming: 将 "url" 重命名为 "httpUrl"
        if let Some(url_value) = obj.remove("url") {
            obj.insert("httpUrl".to_string(), url_value);
        }
    }
    // SSE 保持 "url" 字段不变

    // 移除 UI 辅助字段和 type 字段（保留 name / description / timeout）
    obj.remove("type");
    obj.remove("enabled");
    obj.remove("source");
    obj.remove("id");
    obj.remove("tags");
    obj.remove("homepage");
    obj.remove("docs");

    // Timeout 转换：Claude/Codex 使用 startup_timeout_sec/tool_timeout_sec
    // Gemini CLI 只支持 timeout（单位 ms）
    // 默认值：startup=10s, tool=60s
    const DEFAULT_STARTUP_MS: u64 = 10_000;
    const DEFAULT_TOOL_MS: u64 = 60_000;

    let extract_timeout =
        |obj: &mut Map<String, Value>, key: &str, multiplier: u64| -> Option<u64> {
            obj.remove(key).and_then(|val| {
                val.as_u64()
                    .map(|n| n.saturating_mul(multiplier))
                    .or_else(|| {
                        val.as_f64()
                            .filter(|f| f.is_finite() && *f >= 0.0)
                            .map(|f| (f * multiplier as f64).min(u64::MAX as f64) as u64)
                    })
            })
        };

    let startup_opt = extract_timeout(&mut obj, "startup_timeout_sec", 1000)
        .or_else(|| extract_timeout(&mut obj, "startup_timeout_ms", 1));
    let tool_opt = extract_timeout(&mut obj, "tool_timeout_sec", 1000)
        .or_else(|| extract_timeout(&mut obj, "tool_timeout_ms", 1));

    if startup_opt.is_some() || tool_opt.is_some() {
        let final_timeout = startup_opt
            .unwrap_or(DEFAULT_STARTUP_MS)
            .max(tool_opt.unwrap_or(DEFAULT_TOOL_MS));
        obj.insert("timeout".to_string(), Value::Number(final_timeout.into()));
    } else if !obj.contains_key("timeout") {
        obj.insert("timeout".to_string(), Value::Number(DEFAULT_TOOL_MS.into()));
    }

    Ok(obj)
}

/// 单键增量更新 Gemini settings.json 中的 mcpServers[id]，保留其余条目及其自定义字段。
pub fn upsert_single_mcp_server(id: &str, spec: &Value) -> Result<(), AppError> {
    let _guard = crate::live::engine::lock_app("gemini");
    let path = user_config_path();
    let mut root = if path.exists() {
        read_json_value(&path)?
    } else {
        serde_json::json!({})
    };

    let converted = convert_spec_to_gemini_obj(id, spec)?;
    let root_obj = root
        .as_object_mut()
        .ok_or_else(|| AppError::Config("~/.gemini/settings.json 根必须是对象".into()))?;
    let servers = root_obj
        .entry("mcpServers")
        .or_insert_with(|| Value::Object(Map::new()))
        .as_object_mut()
        .ok_or_else(|| AppError::Config("~/.gemini/settings.json mcpServers 必须是对象".into()))?;
    servers.insert(id.to_string(), Value::Object(converted));

    write_json_value(&path, &root)?;
    Ok(())
}

/// 单键增量移除 Gemini settings.json 中的 mcpServers[id]，保留其余条目。
pub fn remove_single_mcp_server(id: &str) -> Result<(), AppError> {
    let _guard = crate::live::engine::lock_app("gemini");
    let path = user_config_path();
    if !path.exists() {
        return Ok(());
    }
    let mut root = read_json_value(&path)?;
    let Some(root_obj) = root.as_object_mut() else {
        return Ok(());
    };
    let Some(servers) = root_obj
        .get_mut("mcpServers")
        .and_then(|v| v.as_object_mut())
    else {
        return Ok(());
    };
    if servers.remove(id).is_none() {
        return Ok(());
    }
    write_json_value(&path, &root)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn convert_preserves_existing_timeout_name_description_and_saturates_overflow() {
        let spec = json!({
            "command": "npx",
            "args": ["-y", "foo"],
            "name": "Custom Name",
            "description": "Custom Desc",
            "timeout": 300000
        });
        let obj = convert_spec_to_gemini_obj("foo", &spec).unwrap();
        assert_eq!(obj.get("timeout").and_then(|v| v.as_u64()), Some(300000));
        assert_eq!(
            obj.get("name").and_then(|v| v.as_str()),
            Some("Custom Name")
        );
        assert_eq!(
            obj.get("description").and_then(|v| v.as_str()),
            Some("Custom Desc")
        );

        let overflow_spec = json!({
            "command": "npx",
            "tool_timeout_sec": u64::MAX
        });
        let overflow_obj = convert_spec_to_gemini_obj("ov", &overflow_spec).unwrap();
        assert_eq!(
            overflow_obj.get("timeout").and_then(|v| v.as_u64()),
            Some(u64::MAX)
        );
    }

    #[test]
    fn read_json_value_accepts_leading_utf8_bom() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        fs::write(
            &path,
            "\u{feff}{\"mcpServers\":{\"demo\":{\"command\":\"npx\"}}}",
        )
        .unwrap();
        let value = read_json_value(&path).expect("read BOM-prefixed Gemini settings.json");
        assert_eq!(value["mcpServers"]["demo"]["command"], "npx");
    }
}
