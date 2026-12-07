"""Private per-company SQLite storage."""

import json
import os
from pathlib import Path
import re
import sqlite3

COMPANY = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$")


class Store:
    def __init__(self, company_id):
        if not isinstance(company_id, str) or not COMPANY.fullmatch(company_id):
            raise ValueError("invalid company_id")
        root = Path(
            os.environ.get("SELLER_OPS_HOME", "~/.aliops-ops/seller-ops")
        ).expanduser()
        root.mkdir(parents=True, exist_ok=True)
        self.directory = root / company_id
        self.directory.mkdir(mode=0o700, exist_ok=True)
        os.chmod(self.directory, 0o700)
        self.db = self.directory / "ops.db"
        self.cx = sqlite3.connect(str(self.db))
        self.cx.row_factory = sqlite3.Row
        self.cx.executescript("""
        CREATE TABLE IF NOT EXISTS objects(kind TEXT,id TEXT,data TEXT,removed INTEGER DEFAULT 0,PRIMARY KEY(kind,id));
        CREATE TABLE IF NOT EXISTS idempotency(kind TEXT,key TEXT,fingerprint TEXT,object_id TEXT,PRIMARY KEY(kind,key));
        CREATE TABLE IF NOT EXISTS messages(message_id TEXT PRIMARY KEY,inquiry_key TEXT,case_id TEXT,body TEXT,data TEXT);
        CREATE TABLE IF NOT EXISTS outbox(id INTEGER PRIMARY KEY AUTOINCREMENT,kind TEXT,data TEXT);
        CREATE TABLE IF NOT EXISTS tool_calls(id INTEGER PRIMARY KEY AUTOINCREMENT,called_at TEXT NOT NULL,tool_name TEXT NOT NULL,area TEXT NOT NULL,access TEXT NOT NULL,success INTEGER NOT NULL,error_code TEXT);
        """)

    def log_tool_call(self, called_at, tool_name, area, access, success, error_code=None):
        """Record metadata about a public tool call without storing its arguments."""
        self.cx.execute(
            "INSERT INTO tool_calls(called_at,tool_name,area,access,success,error_code) VALUES(?,?,?,?,?,?)",
            (called_at, tool_name, area, access, int(success), error_code),
        )
        self.cx.commit()

    def put(self, kind, oid, data):
        self.cx.execute(
            "INSERT OR REPLACE INTO objects(kind,id,data,removed) VALUES(?,?,?,0)",
            (kind, oid, json.dumps(data, ensure_ascii=False)),
        )
        self.cx.commit()
        return data

    def get(self, kind, oid, include_removed=False):
        row = self.cx.execute(
            "SELECT data,removed FROM objects WHERE kind=? AND id=?", (kind, oid)
        ).fetchone()
        if not row or (row[1] and not include_removed):
            return None
        return json.loads(row[0])

    def list(self, kind):
        return [
            json.loads(r[0])
            for r in self.cx.execute(
                "SELECT data FROM objects WHERE kind=? AND removed=0 ORDER BY rowid",
                (kind,),
            )
        ]

    def remove(self, kind, oid):
        cur = self.cx.execute(
            "UPDATE objects SET removed=1 WHERE kind=? AND id=?", (kind, oid)
        )
        self.cx.commit()
        return cur.rowcount
