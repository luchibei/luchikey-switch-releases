//! SQLite 正文来源的会话级 revision。不能用整库 mtime，也不能仅依赖心跳时间。
//! 每轮复用只读连接，在同一快照内散列该会话的原始行；不解析消息或重写 FTS。

use crate::sync_utils::MutexExt;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{LazyLock, Mutex};

use rusqlite::{types::ValueRef, Connection, OpenFlags, OptionalExtension};
use sha2::{Digest, Sha256};

use super::cache::{self, Fingerprint};
use super::content::{SourceLocation, ValidatedSource};
use super::search::StoredFingerprint;

struct CachedDatabase {
    fingerprint: Fingerprint,
    revisions: HashMap<(String, String), StoredFingerprint>,
    #[cfg(windows)]
    wsl_revisions_loaded: bool,
    #[cfg(windows)]
    empty_hermes_revision: Option<StoredFingerprint>,
}

// The file fingerprint is only a fast path for a wholly unchanged DB. After a
// write, compare per-session revisions so unrelated sessions keep their FTS rows.
static CACHE: LazyLock<Mutex<HashMap<PathBuf, CachedDatabase>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

#[derive(Default)]
pub(super) struct SqliteRevisions {
    connections: HashMap<PathBuf, Connection>,
    databases: HashMap<PathBuf, CachedDatabase>,
}

#[cfg(test)]
impl SqliteRevisions {
    pub(super) fn opened_databases(&self) -> usize {
        self.connections.len()
    }
}

impl SqliteRevisions {
    pub fn fingerprint(&mut self, source: &ValidatedSource) -> Result<StoredFingerprint, String> {
        self.fingerprint_with(
            source,
            |location| cache::fingerprint(location).map_err(|e| e.to_string()),
            #[cfg(windows)]
            |db| super::hermes_wsl::read(db, serde_json::json!({ "operation": "revisions" })),
        )
    }

    fn fingerprint_with(
        &mut self,
        source: &ValidatedSource,
        read_db_fingerprint: impl FnOnce(&SourceLocation) -> Result<Fingerprint, String>,
        #[cfg(windows)] load_wsl_revisions: impl FnOnce(
            &std::path::Path,
        ) -> Result<serde_json::Value, String>,
    ) -> Result<StoredFingerprint, String> {
        let SourceLocation::Sqlite { db, session_id } = &source.location else {
            return Err("Expected a SQLite session source".into());
        };
        let result = (|| -> Result<StoredFingerprint, String> {
            if !self.databases.contains_key(db) {
                let fingerprint = read_db_fingerprint(&source.location)?;
                let previous = CACHE.lock_recover().remove(db);
                let cached = previous
                    .filter(|cached| cached.fingerprint == fingerprint)
                    .unwrap_or_else(|| CachedDatabase {
                        fingerprint,
                        revisions: HashMap::new(),
                        #[cfg(windows)]
                        wsl_revisions_loaded: false,
                        #[cfg(windows)]
                        empty_hermes_revision: None,
                    });
                self.databases.insert(db.clone(), cached);
            }
            let key = (source.provider_id.clone(), session_id.clone());
            if let Some(fingerprint) = self.databases[db].revisions.get(&key) {
                return Ok(*fingerprint);
            }
            #[cfg(windows)]
            if source.provider_id == "hermes" && super::hermes_wsl::is_wsl(db) {
                if !self.databases[db].wsl_revisions_loaded {
                    let payload = load_wsl_revisions(db)?;
                    let (empty_fp, session_fps) = parse_wsl_revisions_response(&payload)?;
                    let cached = self.databases.get_mut(db).unwrap();
                    for (sid, fp) in session_fps {
                        cached.revisions.insert(("hermes".to_string(), sid), fp);
                    }
                    cached.empty_hermes_revision = Some(empty_fp);
                    cached.wsl_revisions_loaded = true;
                }
                let cached = &self.databases[db];
                if let Some(fingerprint) = cached.revisions.get(&key) {
                    return Ok(*fingerprint);
                }
                if let Some(empty_fp) = cached.empty_hermes_revision {
                    return Ok(empty_fp);
                }
                return Err("Hermes WSL revisions response missing empty revision".into());
            }
            if !self.connections.contains_key(db) {
                let conn = Connection::open_with_flags(db, OpenFlags::SQLITE_OPEN_READ_ONLY)
                    .map_err(|e| e.to_string())?;
                self.connections.insert(db.clone(), conn);
            }
            let fingerprint = revision(&self.connections[db], &source.provider_id, session_id)
                .map_err(|e| e.to_string())?;
            self.databases
                .get_mut(db)
                .unwrap()
                .revisions
                .insert(key, fingerprint);
            Ok(fingerprint)
        })();
        result.map_err(|error| format!("Cannot read session revision: {error}"))
    }
}

impl Drop for SqliteRevisions {
    fn drop(&mut self) {
        let mut cache = CACHE.lock_recover();
        // This is an optional in-memory optimization; bound obsolete DB paths
        // after settings changes instead of retaining them for the app lifetime.
        if cache.len() + self.databases.len() > 8 {
            cache.clear();
        }
        cache.extend(self.databases.drain().take(8));
    }
}

fn revision(
    conn: &Connection,
    provider: &str,
    session: &str,
) -> rusqlite::Result<StoredFingerprint> {
    // Tables are fixed identifiers, never input from a source path or session ID.
    let tables: &[&str] = match provider {
        "opencode" => &[
            "message",
            "part",
            "session_message",
            "session_part",
            "session_v2",
        ],
        "hermes" => &["messages"],
        "mcode" => &[
            "local_runtime_message_row_migrations",
            "local_runtime_message_rows",
            "local_runtime_messages",
        ],
        "zcode" => &["message", "part"],
        "openclaw" => &["transcript_events", "session_transcript_active_events"],
        _ => return Err(rusqlite::Error::InvalidQuery),
    };
    let tx = conn.unchecked_transaction()?;
    let mut digest = Sha256::new();
    digest.update(b"session-search-revision-v1");
    digest.update(provider.as_bytes());
    let mut found_content = false;
    for table in tables {
        let schema: Option<String> = tx
            .query_row(
                "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?1",
                [table],
                |row| row.get(0),
            )
            .optional()?;
        digest.update(table.as_bytes());
        let Some(schema) = schema else {
            digest.update([0]);
            continue;
        };
        digest.update([1]);
        digest.update(schema.as_bytes());
        // session_v2 membership controls which parser OpenCode uses in a mixed DB.
        let column = if *table == "session_v2" {
            "id"
        } else {
            "session_id"
        };
        let mut stmt = tx.prepare(&format!(
            "SELECT * FROM {table} WHERE {column} = ?1 ORDER BY rowid"
        ))?;
        let columns = stmt.column_count();
        let mut rows = stmt.query([session])?;
        while let Some(row) = rows.next()? {
            digest.update([2]);
            for column in 0..columns {
                match row.get_ref(column)? {
                    ValueRef::Null => digest.update([0]),
                    ValueRef::Integer(value) => {
                        digest.update([1]);
                        digest.update(value.to_le_bytes());
                    }
                    ValueRef::Real(value) => {
                        digest.update([2]);
                        digest.update(value.to_bits().to_le_bytes());
                    }
                    ValueRef::Text(value) | ValueRef::Blob(value) => {
                        digest.update([if matches!(row.get_ref(column)?, ValueRef::Text(_)) {
                            3
                        } else {
                            4
                        }]);
                        digest.update((value.len() as u64).to_le_bytes());
                        digest.update(value);
                    }
                }
            }
        }
        found_content |= *table != "session_v2";
    }
    if !found_content {
        return Err(rusqlite::Error::InvalidQuery);
    }
    let hash = digest.finalize();
    Ok(fingerprint_from_hash_prefix(hash[..16].try_into().unwrap()))
}

/// Negative mtime marks revisions, avoiding overlap with legacy file timestamps.
fn fingerprint_from_hash_prefix(prefix: [u8; 16]) -> StoredFingerprint {
    StoredFingerprint {
        modified_ns: Some(i64::from_le_bytes(prefix[..8].try_into().unwrap()) | i64::MIN),
        len: i64::from_le_bytes(prefix[8..16].try_into().unwrap()),
    }
}

#[cfg(any(windows, test))]
fn decode_hex_16(hex: &str) -> Result<[u8; 16], String> {
    let bytes = hex.as_bytes();
    if bytes.len() != 32 {
        return Err(format!(
            "Invalid revision digest length: expected 32 hex chars, got {}",
            bytes.len()
        ));
    }
    let hex_val = |b: u8| -> Result<u8, String> {
        match b {
            b'0'..=b'9' => Ok(b - b'0'),
            b'a'..=b'f' => Ok(b - b'a' + 10),
            b'A'..=b'F' => Ok(b - b'A' + 10),
            _ => Err(format!("Invalid hex character in revision digest: {b}")),
        }
    };
    let mut out = [0u8; 16];
    for (idx, chunk) in bytes.chunks_exact(2).enumerate() {
        out[idx] = (hex_val(chunk[0])? << 4) | hex_val(chunk[1])?;
    }
    Ok(out)
}

#[cfg(any(windows, test))]
fn parse_wsl_revisions_response(
    payload: &serde_json::Value,
) -> Result<(StoredFingerprint, HashMap<String, StoredFingerprint>), String> {
    let empty_hex = payload
        .get("empty")
        .and_then(serde_json::Value::as_str)
        .ok_or("Hermes WSL revisions payload missing 'empty' digest")?;
    let empty_fp = fingerprint_from_hash_prefix(decode_hex_16(empty_hex)?);

    let sessions_obj = payload
        .get("sessions")
        .and_then(serde_json::Value::as_object)
        .ok_or("Hermes WSL revisions payload missing 'sessions' map")?;
    let mut sessions = HashMap::with_capacity(sessions_obj.len());
    for (sid, value) in sessions_obj {
        let hex = value
            .as_str()
            .ok_or_else(|| format!("Hermes WSL revision digest for '{sid}' is not a string"))?;
        sessions.insert(
            sid.clone(),
            fingerprint_from_hash_prefix(decode_hex_16(hex)?),
        );
    }
    Ok((empty_fp, sessions))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn revisions_detect_edits_deletions_and_schema_changes_without_timestamps() {
        for (provider, table) in [
            ("hermes", "messages"),
            ("opencode", "part"),
            ("opencode", "session_message"),
            ("opencode", "session_part"),
            ("mcode", "local_runtime_messages"),
            ("mcode", "local_runtime_message_rows"),
            ("mcode", "local_runtime_message_row_migrations"),
            ("zcode", "message"),
            ("zcode", "part"),
            ("openclaw", "transcript_events"),
            ("openclaw", "session_transcript_active_events"),
        ] {
            let conn = Connection::open_in_memory().unwrap();
            conn.execute_batch(&format!(
                "CREATE TABLE {table}(session_id TEXT, body TEXT, timestamp INTEGER);
                 INSERT INTO {table} VALUES ('a', 'original', 1), ('b', 'other', NULL);"
            ))
            .unwrap();
            let initial = revision(&conn, provider, "a").unwrap();
            let other = revision(&conn, provider, "b").unwrap();
            conn.execute(
                &format!("UPDATE {table} SET body = 'edited' WHERE session_id = 'a'"),
                [],
            )
            .unwrap();
            let edited = revision(&conn, provider, "a").unwrap();
            assert_ne!(initial, edited, "{provider}/{table}");
            assert_eq!(other, revision(&conn, provider, "b").unwrap());
            conn.execute(&format!("DELETE FROM {table} WHERE session_id = 'a'"), [])
                .unwrap();
            assert_ne!(edited, revision(&conn, provider, "a").unwrap());
            conn.execute(
                &format!("ALTER TABLE {table} ADD COLUMN active INTEGER"),
                [],
            )
            .unwrap();
            assert_ne!(other, revision(&conn, provider, "b").unwrap());
        }
    }

    #[test]
    fn checkpoint_does_not_change_revision_and_failed_reads_can_retry() {
        if crate::config::sqlite_unsupported_in_temp_dir() {
            return;
        }
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("state.db");
        let conn = Connection::open(&db).unwrap();
        conn.execute_batch(
            "PRAGMA journal_mode=WAL;
            CREATE TABLE messages(session_id TEXT, body TEXT);
            INSERT INTO messages VALUES ('a', 'body');",
        )
        .unwrap();
        let source = ValidatedSource {
            provider_id: "hermes".into(),
            raw: "unused".into(),
            location: SourceLocation::Sqlite {
                db,
                session_id: "a".into(),
            },
        };
        let initial = SqliteRevisions::default().fingerprint(&source).unwrap();
        conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE)")
            .unwrap();
        assert_eq!(
            initial,
            SqliteRevisions::default().fingerprint(&source).unwrap()
        );
        conn.execute_batch("ALTER TABLE messages RENAME TO unavailable")
            .unwrap();
        assert!(SqliteRevisions::default().fingerprint(&source).is_err());
        conn.execute_batch("ALTER TABLE unavailable RENAME TO messages")
            .unwrap();
        // ALTER TABLE may normalize the CREATE statement; recovery must retry,
        // rather than treating the earlier failed read as a cached revision.
        let recovered = SqliteRevisions::default().fingerprint(&source).unwrap();
        assert_eq!(recovered, revision(&conn, "hermes", "a").unwrap());
    }

    #[test]
    fn parse_wsl_revisions_response_matches_native_revision_encoding() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE messages(session_id TEXT, body TEXT, seq INTEGER);
             INSERT INTO messages VALUES ('s1', 'hello', 1);",
        )
        .unwrap();
        let native_s1 = revision(&conn, "hermes", "s1").unwrap();
        let native_empty = revision(&conn, "hermes", "empty-session").unwrap();

        // Reconstruct the exact same SHA-256 prefix that hermes_wsl_reader.py produces.
        let schema: String = conn
            .query_row(
                "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'messages'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        let mut base = Sha256::new();
        base.update(b"session-search-revision-v1");
        base.update(b"hermes");
        base.update(b"messages");
        base.update([1]);
        base.update(schema.as_bytes());
        let empty_hex: String = base.clone().finalize()[..16]
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();

        let mut s1 = base;
        s1.update([2]);
        for text in ["s1", "hello"] {
            s1.update([3]);
            s1.update((text.len() as u64).to_le_bytes());
            s1.update(text.as_bytes());
        }
        s1.update([1]);
        s1.update(1_i64.to_le_bytes());
        let s1_hex: String = s1.finalize()[..16]
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();

        let payload = serde_json::json!({
            "empty": empty_hex,
            "sessions": { "s1": s1_hex }
        });
        let (parsed_empty, parsed_sessions) = parse_wsl_revisions_response(&payload).unwrap();
        assert_eq!(parsed_empty, native_empty);
        assert_eq!(parsed_sessions.get("s1").copied(), Some(native_s1));
    }

    #[cfg(windows)]
    #[test]
    fn wsl_hermes_revisions_route_through_batched_wsl_loader_and_retry_on_error() {
        let wsl_db = PathBuf::from(r"\\wsl.localhost\Ubuntu-22.04\home\user\.hermes\state.db");
        let make_source = |sid: &str| ValidatedSource {
            provider_id: "hermes".into(),
            raw: format!("{}#{sid}", wsl_db.display()),
            location: SourceLocation::Sqlite {
                db: wsl_db.clone(),
                session_id: sid.into(),
            },
        };
        let fake_fp = Fingerprint {
            modified: None,
            len: 4096,
        };
        let mut revisions = SqliteRevisions::default();

        // First attempt fails -> must not cache failure and must not open native rusqlite.
        let err = revisions
            .fingerprint_with(
                &make_source("s1"),
                |_| Ok(fake_fp),
                |_| Err("wsl temporary error".into()),
            )
            .unwrap_err();
        assert!(err.contains("wsl temporary error"), "{err}");
        assert_eq!(revisions.opened_databases(), 0);

        // Second attempt succeeds in a single batched WSL read covering s1, s2, and empty s3.
        let calls = std::cell::Cell::new(0usize);
        let payload = serde_json::json!({
            "empty": "000102030405060708090a0b0c0d0e0f",
            "sessions": {
                "s1": "101112131415161718191a1b1c1d1e1f",
                "s2": "202122232425262728292a2b2c2d2e2f"
            }
        });
        let fp1 = revisions
            .fingerprint_with(
                &make_source("s1"),
                |_| Ok(fake_fp),
                |_| {
                    calls.set(calls.get() + 1);
                    Ok(payload.clone())
                },
            )
            .unwrap();
        let fp2 = revisions
            .fingerprint_with(
                &make_source("s2"),
                |_| Ok(fake_fp),
                |_| {
                    calls.set(calls.get() + 1);
                    Ok(payload.clone())
                },
            )
            .unwrap();
        let fp_empty = revisions
            .fingerprint_with(
                &make_source("s3-no-messages"),
                |_| Ok(fake_fp),
                |_| {
                    calls.set(calls.get() + 1);
                    Ok(payload.clone())
                },
            )
            .unwrap();

        assert_eq!(calls.get(), 1, "WSL revisions must be batched per DB");
        assert_eq!(
            revisions.opened_databases(),
            0,
            "WSL Hermes DB must never open native rusqlite"
        );
        assert_ne!(fp1, fp2);
        assert_ne!(fp1, fp_empty);
        assert_eq!(
            fp_empty,
            fingerprint_from_hash_prefix(
                decode_hex_16("000102030405060708090a0b0c0d0e0f").unwrap()
            )
        );
    }
}
