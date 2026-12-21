"""Fixed read-only Hermes operations; invoked through WSL, never a shell."""
import hashlib
import json
import pathlib
import sqlite3
import struct
import sys

sys.stdout.reconfigure(encoding="utf-8")

FRAME_CHARS = 128 * 1024
request = json.loads(sys.argv[2])
connection = sqlite3.connect(
    pathlib.Path(sys.argv[1]).as_uri() + "?mode=ro", uri=True, timeout=2.0,
    isolation_level=None,
)
connection.row_factory = sqlite3.Row
connection.execute("PRAGMA query_only=ON")
connection.execute("BEGIN")


def rows(sql, parameters=()):
    result = []
    for row in connection.execute(sql, parameters):
        item = {key: (None if isinstance(row[key], bytes) else row[key]) for key in row.keys()}
        result.append(item)
    return result


def visible():
    columns = {row["name"] for row in connection.execute("PRAGMA table_info(messages)")}
    if "active" not in columns:
        return ""
    return " AND (active=1 OR compacted=1)" if "compacted" in columns else " AND active=1"


operation = request["operation"]
if operation == "scan":
    sessions = rows("SELECT * FROM sessions ORDER BY rowid DESC LIMIT 500")
    edges = {}
    for name, pick, condition in (
        ("first", "MIN", "role='user'"),
        ("last", "MAX", "role IN ('user','assistant') AND content IS NOT NULL AND content!=''"),
    ):
        edges[name] = rows(
            "SELECT m.session_id,m.content FROM messages m JOIN "
            "(SELECT session_id," + pick + "(id) edge_id FROM messages WHERE "
            + condition + visible()
            + " AND session_id IN (SELECT id FROM sessions ORDER BY rowid DESC LIMIT 500) "
            "GROUP BY session_id) f ON m.id=f.edge_id"
        ) if connection.execute("PRAGMA table_info(messages)").fetchone() else []
    response = {"sessions": sessions, **edges}
elif operation == "messages":
    response = rows(
        "SELECT * FROM messages WHERE session_id=?" + visible() + " ORDER BY id ASC",
        (request["session_id"],),
    )
elif operation == "cell":
    column = request["column"]
    if column not in ("content", "reasoning", "tool_calls"):
        raise ValueError("Unsupported Hermes content column")
    # Fetch the size before the value, preserving the caller's existing limit.
    parameters = (request["id"], request["session_id"])
    size = connection.execute(
        "SELECT length(CAST(" + column + " AS BLOB)) FROM messages WHERE id=? AND session_id=?",
        parameters,
    ).fetchone()
    if size is None:
        raise ValueError("Hermes content is no longer available")
    if (size[0] or 0) > request["max_bytes"]:
        raise ValueError("Hermes content is too large")
    value = connection.execute(
        "SELECT " + column + " FROM messages WHERE id=? AND session_id=?", parameters,
    ).fetchone()[0]
    if isinstance(value, bytes):
        value = value.decode("utf-8", errors="replace")
    if not isinstance(value, str):
        raise ValueError("Hermes content is not text")
    response = value
elif operation == "revisions":
    schema_row = connection.execute(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'messages'"
    ).fetchone()
    if schema_row is None or schema_row[0] is None:
        raise ValueError("Hermes messages table not found")
    schema = schema_row[0]
    base = hashlib.sha256()
    base.update(b"session-search-revision-v1")
    base.update(b"hermes")
    base.update(b"messages")
    base.update(b"\x01")
    base.update(schema.encode("utf-8"))

    cursor = connection.cursor()
    cursor.row_factory = None
    cursor.execute("SELECT * FROM messages ORDER BY rowid")
    col_names = [col[0] for col in (cursor.description or ())]
    try:
        sid_idx = col_names.index("session_id")
    except ValueError as exc:
        raise ValueError("Hermes messages table missing session_id column") from exc

    digests = {}
    for row in cursor:
        sid = row[sid_idx]
        if not isinstance(sid, str):
            continue
        digest = digests.get(sid)
        if digest is None:
            digest = base.copy()
            digests[sid] = digest
        digest.update(b"\x02")
        for value in row:
            if value is None:
                digest.update(b"\x00")
            elif isinstance(value, int):
                digest.update(b"\x01")
                digest.update(struct.pack("<q", value))
            elif isinstance(value, float):
                digest.update(b"\x02")
                digest.update(struct.pack("<d", value))
            elif isinstance(value, str):
                raw = value.encode("utf-8")
                digest.update(b"\x03")
                digest.update(struct.pack("<Q", len(raw)))
                digest.update(raw)
            elif isinstance(value, bytes):
                digest.update(b"\x04")
                digest.update(struct.pack("<Q", len(value)))
                digest.update(value)

    response = {
        "empty": base.digest()[:16].hex(),
        "sessions": {
            sid: digest.digest()[:16].hex() for sid, digest in digests.items()
        },
    }
else:
    raise ValueError("Unsupported Hermes read operation")
connection.rollback()
connection.close()
# Frame the JSON stream, rather than rejecting a whole scan/session before
# Rust can apply its display projection. Each frame is bounded even when JSON
# escaping expands a cell; cell expansion retains its separate max_bytes guard.
# All queries above still use the same fresh, read-only SQLite transaction.
for part in json.JSONEncoder(ensure_ascii=False).iterencode(response):
    for start in range(0, len(part), FRAME_CHARS):
        print(json.dumps(part[start:start + FRAME_CHARS], ensure_ascii=False))
