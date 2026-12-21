//! 连通检测日志 DAO
//!
//! 连通检测已不再写日志；`stream_check_logs` 表只为兼容旧库保留，这里只负责清理残留行。

use crate::database::{lock_conn, Database};
use crate::error::AppError;

impl Database {
    /// Delete stream check logs older than `retain_days` days.
    /// Returns the number of deleted rows.
    pub fn cleanup_old_stream_check_logs(&self, retain_days: i64) -> Result<u64, AppError> {
        let cutoff = chrono::Utc::now().timestamp() - retain_days * 86400;
        let conn = lock_conn!(self.conn);
        let deleted = conn
            .execute(
                "DELETE FROM stream_check_logs WHERE tested_at < ?1",
                [cutoff],
            )
            .map_err(|e| AppError::Database(e.to_string()))?;
        if deleted > 0 {
            log::info!("Cleaned up {deleted} stream_check_logs older than {retain_days} days");
        }
        Ok(deleted as u64)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cleanup_old_stream_check_logs_uses_tested_at_index_and_prunes_only_old_rows(
    ) -> Result<(), AppError> {
        let db = Database::memory().expect("memory db");
        let now = chrono::Utc::now().timestamp();
        let old_ts = now - 10 * 86400;
        let fresh_ts = now - 60;

        {
            let conn = lock_conn!(db.conn);
            conn.execute(
                "INSERT INTO stream_check_logs
                 (provider_id, provider_name, app_type, status, success, message, tested_at)
                 VALUES ('p1', 'P1', 'claude', 'operational', 1, 'ok', ?1),
                        ('p1', 'P1', 'claude', 'operational', 1, 'ok', ?2)",
                rusqlite::params![old_ts, fresh_ts],
            )
            .expect("insert stream check logs");

            let plan: Vec<String> = conn
                .prepare("EXPLAIN QUERY PLAN DELETE FROM stream_check_logs WHERE tested_at < ?1")
                .expect("prepare explain")
                .query_map([now - 7 * 86400], |row| row.get::<_, String>(3))
                .expect("run explain")
                .collect::<Result<_, _>>()
                .expect("collect explain");
            assert!(
                plan.iter()
                    .any(|line| line.contains("idx_stream_check_logs_tested_at")),
                "expected idx_stream_check_logs_tested_at in query plan: {plan:?}"
            );
        }

        let deleted = db
            .cleanup_old_stream_check_logs(7)
            .expect("cleanup old stream check logs");
        assert_eq!(deleted, 1);

        let remaining: i64 = {
            let conn = lock_conn!(db.conn);
            conn.query_row("SELECT COUNT(*) FROM stream_check_logs", [], |row| {
                row.get(0)
            })
            .expect("count remaining")
        };
        assert_eq!(remaining, 1);
        Ok(())
    }
}
