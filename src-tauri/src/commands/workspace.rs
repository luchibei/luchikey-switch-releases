use regex::Regex;
use std::sync::LazyLock;
use tauri::AppHandle;

use crate::config::write_text_file;
use crate::openclaw_config::get_openclaw_dir;

/// Allowed workspace filenames (whitelist for security)
const ALLOWED_FILES: &[&str] = &[
    "AGENTS.md",
    "SOUL.md",
    "USER.md",
    "IDENTITY.md",
    "TOOLS.md",
    "MEMORY.md",
    "HEARTBEAT.md",
    "BOOTSTRAP.md",
    "BOOT.md",
];

fn validate_filename(filename: &str) -> Result<(), String> {
    if !ALLOWED_FILES.contains(&filename) {
        return Err(format!(
            "Invalid workspace filename: {filename}. Allowed: {}",
            ALLOWED_FILES.join(", ")
        ));
    }
    Ok(())
}

// --- Daily memory files (memory/YYYY-MM-DD.md) ---

static DAILY_MEMORY_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^\d{4}-\d{2}-\d{2}\.md$").unwrap());

fn validate_daily_memory_filename(filename: &str) -> Result<(), String> {
    if !DAILY_MEMORY_RE.is_match(filename) {
        return Err(format!(
            "Invalid daily memory filename: {filename}. Expected: YYYY-MM-DD.md"
        ));
    }
    Ok(())
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DailyMemoryFileInfo {
    pub filename: String,
    pub date: String,
    pub size_bytes: u64,
    pub modified_at: u64,
    pub preview: String,
}

// --- Daily memory commands ---

const MAX_PREVIEW_READ_BYTES: usize = 4096;
const MAX_SEARCH_FILE_BYTES: usize = 2 * 1024 * 1024;

fn read_bounded_utf8_prefix(path: &std::path::Path, max_bytes: usize) -> std::io::Result<String> {
    use std::io::Read;
    let file = std::fs::File::open(path)?;
    let mut buf = Vec::with_capacity(max_bytes.min(64 * 1024));
    file.take(max_bytes as u64).read_to_end(&mut buf)?;
    // If bounded read stopped in the middle of a trailing multi-byte sequence,
    // trim incomplete continuation bytes cleanly.
    let mut valid_len = buf.len();
    match std::str::from_utf8(&buf) {
        Ok(s) => Ok(s.to_string()),
        Err(err) => {
            if err.error_len().is_none() {
                valid_len = err.valid_up_to();
            }
            Ok(String::from_utf8_lossy(&buf[..valid_len]).into_owned())
        }
    }
}

/// List all daily memory files under `workspace/memory/`.
#[tauri::command]
pub async fn list_daily_memory_files() -> Result<Vec<DailyMemoryFileInfo>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let memory_dir = get_openclaw_dir().join("workspace").join("memory");

        if !memory_dir.exists() {
            return Ok(Vec::new());
        }

        let mut files: Vec<DailyMemoryFileInfo> = Vec::new();

        let entries = std::fs::read_dir(&memory_dir)
            .map_err(|e| format!("Failed to read memory directory: {e}"))?;

        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if !name.ends_with(".md") {
                continue;
            }
            if !entry.file_type().ok().is_some_and(|ft| ft.is_file()) {
                continue;
            }

            let meta = match entry.metadata() {
                Ok(m) => m,
                Err(_) => continue,
            };

            let date = name.trim_end_matches(".md").to_string();

            let size_bytes = meta.len();
            let modified_at = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_secs())
                .unwrap_or(0);

            let preview = read_bounded_utf8_prefix(&entry.path(), MAX_PREVIEW_READ_BYTES)
                .unwrap_or_default()
                .chars()
                .take(200)
                .collect::<String>();

            files.push(DailyMemoryFileInfo {
                filename: name,
                date,
                size_bytes,
                modified_at,
                preview,
            });
        }

        // Sort by filename descending (newest date first, YYYY-MM-DD.md)
        files.sort_by(|a, b| b.filename.cmp(&a.filename));

        Ok(files)
    })
    .await
    .map_err(|e| format!("Failed to list daily memory files: {e}"))?
}

/// Read a daily memory file.
#[tauri::command]
pub async fn read_daily_memory_file(filename: String) -> Result<Option<String>, String> {
    validate_daily_memory_filename(&filename)?;

    tauri::async_runtime::spawn_blocking(move || {
        let path = get_openclaw_dir()
            .join("workspace")
            .join("memory")
            .join(&filename);

        if !path.exists() {
            return Ok(None);
        }

        std::fs::read_to_string(&path)
            .map(Some)
            .map_err(|e| format!("Failed to read daily memory file {filename}: {e}"))
    })
    .await
    .map_err(|e| format!("Failed to read daily memory file: {e}"))?
}

/// Write a daily memory file (atomic write).
#[tauri::command]
pub async fn write_daily_memory_file(filename: String, content: String) -> Result<(), String> {
    validate_daily_memory_filename(&filename)?;

    tauri::async_runtime::spawn_blocking(move || {
        let memory_dir = get_openclaw_dir().join("workspace").join("memory");

        std::fs::create_dir_all(&memory_dir)
            .map_err(|e| format!("Failed to create memory directory: {e}"))?;

        let path = memory_dir.join(&filename);

        write_text_file(&path, &content)
            .map_err(|e| format!("Failed to write daily memory file {filename}: {e}"))
    })
    .await
    .map_err(|e| format!("Failed to write daily memory file: {e}"))?
}

fn build_search_snippet_and_count(
    content: &str,
    query_lower: &str,
    date_matches: bool,
) -> Option<(String, usize)> {
    let mut content_lower = String::with_capacity(content.len());
    let mut lower_char_to_orig_byte: Vec<usize> = Vec::with_capacity(content.len());
    for (byte_idx, ch) in content.char_indices() {
        for lower_ch in ch.to_lowercase() {
            content_lower.push(lower_ch);
            lower_char_to_orig_byte.push(byte_idx);
        }
    }

    let mut match_count = 0usize;
    let mut first_orig_byte: Option<usize> = None;
    let mut prev_lower_byte = 0usize;
    let mut lower_char_idx = 0usize;
    for (byte, _) in content_lower.match_indices(query_lower) {
        lower_char_idx += content_lower[prev_lower_byte..byte].chars().count();
        prev_lower_byte = byte;
        if first_orig_byte.is_none() {
            first_orig_byte = lower_char_to_orig_byte.get(lower_char_idx).copied();
        }
        match_count += 1;
    }

    if match_count == 0 && !date_matches {
        return None;
    }

    let snippet = if let Some(first_byte) = first_orig_byte {
        let start = content[..first_byte]
            .char_indices()
            .rev()
            .nth(49)
            .map(|(idx, _)| idx)
            .unwrap_or(0);
        let end = content[first_byte..]
            .char_indices()
            .nth(70)
            .map(|(rel, _)| first_byte + rel)
            .unwrap_or(content.len());
        let mut s = String::new();
        if start > 0 {
            s.push_str("...");
        }
        s.push_str(&content[start..end]);
        if end < content.len() {
            s.push_str("...");
        }
        s
    } else {
        let end = content
            .char_indices()
            .nth(120)
            .map(|(idx, _)| idx)
            .unwrap_or(content.len());
        let mut s = content[..end].to_string();
        if end < content.len() {
            s.push_str("...");
        }
        s
    };

    Some((snippet, match_count))
}

/// Search result for daily memory full-text search.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DailyMemorySearchResult {
    pub filename: String,
    pub date: String,
    pub size_bytes: u64,
    pub modified_at: u64,
    pub snippet: String,
    pub match_count: usize,
}

/// Full-text search across all daily memory files.
///
/// Performs case-insensitive search on both the date field and file content.
/// Returns results sorted by filename descending (newest first), each with a
/// snippet showing ~120 characters of context around the first match.
#[tauri::command]
pub async fn search_daily_memory_files(
    query: String,
) -> Result<Vec<DailyMemorySearchResult>, String> {
    if query.is_empty() {
        return Ok(Vec::new());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let memory_dir = get_openclaw_dir().join("workspace").join("memory");

        if !memory_dir.exists() {
            return Ok(Vec::new());
        }

        let query_lower = query.to_lowercase();
        let mut results: Vec<DailyMemorySearchResult> = Vec::new();

        let entries = std::fs::read_dir(&memory_dir)
            .map_err(|e| format!("Failed to read memory directory: {e}"))?;

        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if !name.ends_with(".md") {
                continue;
            }
            if !entry.file_type().ok().is_some_and(|ft| ft.is_file()) {
                continue;
            }
            let meta = match entry.metadata() {
                Ok(m) => m,
                Err(_) => continue,
            };

            let date = name.trim_end_matches(".md").to_string();
            let content =
                read_bounded_utf8_prefix(&entry.path(), MAX_SEARCH_FILE_BYTES).unwrap_or_default();
            let date_matches = date.to_lowercase().contains(&query_lower);

            let Some((snippet, match_count)) =
                build_search_snippet_and_count(&content, &query_lower, date_matches)
            else {
                continue;
            };

            let size_bytes = meta.len();
            let modified_at = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_secs())
                .unwrap_or(0);

            results.push(DailyMemorySearchResult {
                filename: name,
                date,
                size_bytes,
                modified_at,
                snippet,
                match_count,
            });
        }

        // Sort by filename descending (newest date first)
        results.sort_by(|a, b| b.filename.cmp(&a.filename));

        Ok(results)
    })
    .await
    .map_err(|e| format!("Failed to search daily memory files: {e}"))?
}

/// Delete a daily memory file (idempotent).
#[tauri::command]
pub async fn delete_daily_memory_file(filename: String) -> Result<(), String> {
    validate_daily_memory_filename(&filename)?;

    tauri::async_runtime::spawn_blocking(move || {
        let path = get_openclaw_dir()
            .join("workspace")
            .join("memory")
            .join(&filename);

        if path.exists() {
            std::fs::remove_file(&path)
                .map_err(|e| format!("Failed to delete daily memory file {filename}: {e}"))?;
        }

        Ok(())
    })
    .await
    .map_err(|e| format!("Failed to delete daily memory file: {e}"))?
}

// --- Workspace file commands ---

/// Read an OpenClaw workspace file content.
/// Returns None if the file does not exist.
#[tauri::command]
pub async fn read_workspace_file(filename: String) -> Result<Option<String>, String> {
    validate_filename(&filename)?;

    tauri::async_runtime::spawn_blocking(move || {
        let path = get_openclaw_dir().join("workspace").join(&filename);

        if !path.exists() {
            return Ok(None);
        }

        std::fs::read_to_string(&path)
            .map(Some)
            .map_err(|e| format!("Failed to read workspace file {filename}: {e}"))
    })
    .await
    .map_err(|e| format!("Failed to read workspace file: {e}"))?
}

/// Write content to an OpenClaw workspace file (atomic write).
/// Creates the workspace directory if it does not exist.
#[tauri::command]
pub async fn write_workspace_file(filename: String, content: String) -> Result<(), String> {
    validate_filename(&filename)?;

    tauri::async_runtime::spawn_blocking(move || {
        let workspace_dir = get_openclaw_dir().join("workspace");

        // Ensure workspace directory exists
        std::fs::create_dir_all(&workspace_dir)
            .map_err(|e| format!("Failed to create workspace directory: {e}"))?;

        let path = workspace_dir.join(&filename);

        write_text_file(&path, &content)
            .map_err(|e| format!("Failed to write workspace file {filename}: {e}"))
    })
    .await
    .map_err(|e| format!("Failed to write workspace file: {e}"))?
}

/// Open the workspace or memory directory in the system file manager.
/// `subdir`: "workspace" opens `~/.openclaw/workspace/`,
///           "memory" opens `~/.openclaw/workspace/memory/`.
#[tauri::command]
pub async fn open_workspace_directory(handle: AppHandle, subdir: String) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let dir = match subdir.as_str() {
            "memory" => get_openclaw_dir().join("workspace").join("memory"),
            _ => get_openclaw_dir().join("workspace"),
        };

        if !dir.exists() {
            std::fs::create_dir_all(&dir)
                .map_err(|e| format!("Failed to create directory: {e}"))?;
        }

        crate::host_open::open_path(&handle, &dir)
            .map_err(|e| format!("Failed to open directory: {e}"))?;

        Ok(true)
    })
    .await
    .map_err(|e| format!("Failed to open directory: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::build_search_snippet_and_count;

    #[test]
    fn search_snippet_handles_unicode_case_expansion_without_panic_or_offset_drift() {
        let prefix = "İ".repeat(60);
        let content = format!("{prefix} needle_token 中文尾缀");
        let (snippet, count) =
            build_search_snippet_and_count(&content, "needle_token", false).expect("match");
        assert_eq!(count, 1);
        assert!(snippet.contains("needle_token"));
        assert!(snippet.contains("中文尾缀"));
    }
}
