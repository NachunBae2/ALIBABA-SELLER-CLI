"""Read-only seller operations projections for the AMY stdio server."""
from datetime import datetime
import json
import os
from pathlib import Path
import re
import sqlite3
import sys

from .flows import KINDS
from .service import SellerOps
from .store import COMPANY, Store

CASE = re.compile(r"case_[0-9a-f]{16}")
FIELDS = {"company_name", "quantity", "language", "currency", "incoterm",
          "street", "city", "postal_code", "country", "recipient", "phone", "email"}
SHIPPING = {"street", "city", "postal_code", "country", "recipient", "phone"}
STATES = {"waiting", "needs_review", "completed", "failed", "running", "new"}
ACTIONS = {"quote_draft": "견적 확인", "quote_ready": "견적 확인",
           "order_draft": "주문 초안 확인", "order_confirmed": "주문 확정"}
KINDS_ALLOWED = KINDS | {"handoff", "freight_check"}


def timestamp(value):
    if not isinstance(value, str) or not re.fullmatch(
            r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(:[0-9]{2}(\.[0-9]{1,6})?)?(Z|[+-][0-9]{2}:[0-9]{2})?", value):
        return None
    try:
        datetime.fromisoformat(value.replace("Z", "+00:00"))
        return value
    except ValueError:
        return None


class ReadStore(Store):
    def __init__(self, db):
        # Do not run Store's initialization, migrations or tool-call logging.
        self.cx = sqlite3.connect(db.as_uri() + "?mode=ro", uri=True, timeout=2)
        self.cx.row_factory = sqlite3.Row

    def check_schema(self):
        self.cx.execute("PRAGMA trusted_schema=OFF")
        self.cx.execute("PRAGMA query_only=ON")
        self.cx.execute("BEGIN")
        for table, columns in (("objects", "kind,id,data,removed"),
                               ("messages", "message_id,inquiry_key,case_id,body,data"),
                               ("idempotency", "kind,key,fingerprint,object_id,status"),
                               ("tool_calls", "id,called_at,tool_name,area,access,success,error_code"),
                               ("outbox", "id,kind,data")):
            self.cx.execute(f"SELECT {columns} FROM {table} LIMIT 0")


class Reader(SellerOps):
    def __init__(self, store):
        self.s = store


def action(run, deal):
    if run.get("state") == "failed" and deal != "order_confirmed":
        return "처리 실패 — 확인 필요"
    if deal in ACTIONS:
        return ACTIONS[deal]
    if run.get("state") == "needs_review":
        return "운임 확인" if run.get("next_action") == "freight_check" else "담당자 검토"
    if run.get("state") == "waiting":
        return "정보 회신 대기"
    return None


def review_start(run):
    return timestamp(run.get("due_at")) if run.get("state") == "needs_review" else None


def board(reader):
    latest = {run["case_id"]: run for run in reader.s.list("run")}
    items = {}
    counts = dict.fromkeys(("waiting", "needs_review", "failed", "unstarted",
                            "order_draft", "quote_draft", "quote_ready"), 0)
    for row in reader.ops_board()["items"]:
        cid = row["case_id"]
        run = latest.get(cid, {})
        state = run.get("state")
        deal = row["deal_stage"]
        if deal == "order_confirmed" or reader.s.get("case", cid).get("status", "open") != "open":
            continue
        if state == "failed":
            category = "failed"
        elif deal in ACTIONS:
            category = deal
        elif not run:
            category = "unstarted"
        elif state in ("waiting", "needs_review"):
            category = state
        else:
            continue
        if not CASE.fullmatch(cid):
            raise ValueError()
        items[cid] = {"case_id": cid, "status": category, "last_message_at": timestamp(row.get("last_message_at")),
                      "review_started_at": review_start(run), "next_action": "미착수" if category == "unstarted" else action(run, deal),
                      "overdue": {"value": None, "reason": "기한 자료 없음"}}
    for item in items.values():
        counts[item["status"]] += 1
    return {"state": "ok", "count": len(items), "counts": counts, "items": list(items.values())}


def detail(reader, cid):
    if not reader.s.get("case", cid):
        return {"reason": "case_not_found"}
    case = reader.case_get(cid)
    if case["id"] != cid:
        raise ValueError()
    runs = reader.case_timeline(cid)["runs"]
    position = reader.case_position(cid)
    latest = runs[-1] if runs else {}
    state = latest.get("state", "new")
    waiting = (position.get("waiting") or {}).get("fields", [])
    reason = None
    if state == "waiting":
        reason = "배송지 답변 대기" if SHIPPING.intersection(waiting) else "필수 정보 답변 대기" if waiting else "회신 대기"
    timeline = []
    current = None
    for index, run in enumerate(runs, 1):
        flow = reader.s.get("flow", run.get("flow_id")) or {}
        kinds = {s["id"]: s["kind"] for s in flow.get("steps", [])}
        current = kinds.get(run.get("current_step_id"))
        steps = []
        for seq, step in enumerate(run.get("steps", []), 1):
            kind = step.get("kind") or kinds.get(step.get("step_id"))
            status = step.get("status")
            steps.append({"sequence": seq, "kind": kind if kind in KINDS_ALLOWED else "unknown",
                          "status": status if status in STATES | {"skipped"} else "unknown",
                          "at": timestamp(step.get("created_at"))})
        if (run.get("state") in ("waiting", "needs_review") and steps
                and steps[-1]["status"] in ("waiting", "needs_review") and steps[-1]["kind"] != "unknown"):
            current = steps[-1]["kind"]
        timeline.append({"sequence": index, "status": run["state"] if run["state"] in STATES else "unknown",
                         "at": timestamp(run.get("created_at")), "steps": steps})
    deal = position["deal_stage"]
    return {"case_id": cid, "status": case["status"] if case["status"] in {"open", "closed", "completed"} else "unknown",
            "deal_stage": deal, "current_stage": current if current in KINDS_ALLOWED else state if state in STATES else "unknown",
            "waiting_reason": reason, "next_action": action(latest, deal), "review_started_at": review_start(latest),
            "missing_fields": sorted(FIELDS.intersection(case["extraction"]["fields_missing"])), "timeline": timeline}


def main():
    account = os.environ.get("AMY_ACCOUNT")
    config = os.environ.get("AMY_ACCOUNTS_FILE")
    if not account or not config:
        return {"reason": "configuration_missing"}
    if os.environ.get("SELLER_ACCOUNT") and os.environ["SELLER_ACCOUNT"] != account:
        return {"reason": "account_mismatch"}
    try:
        accounts = json.loads(Path(config).read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {"reason": "configuration_missing"}
    except ValueError:
        return {"reason": "configuration_invalid"}
    entry = accounts.get(account) if isinstance(accounts, dict) else None
    company = entry.get("companyId") if isinstance(entry, dict) else None
    if not company:
        return {"reason": "configuration_missing"}
    if os.environ.get("AMY_COMPANY_ID") and os.environ["AMY_COMPANY_ID"] != company:
        return {"reason": "account_mismatch"}
    if not isinstance(company, str) or not COMPANY.fullmatch(company):
        return {"reason": "configuration_invalid"}
    cid = sys.argv[1] if len(sys.argv) > 1 else None
    if cid is not None and not CASE.fullmatch(cid):
        return {"reason": "bad_arguments"}
    home = os.environ.get("SELLER_OPS_HOME")
    if not home or not home.strip():
        return {"reason": "configuration_missing"}
    root = Path(home).expanduser().resolve()
    db = root / company / "ops.db"
    if db.resolve() != db or db.is_symlink() or db.parent.is_symlink():
        return {"reason": "invalid_store"}
    info = db.stat()
    if not db.is_file() or info.st_nlink != 1 or not info.st_size:
        return {"reason": "invalid_store"}
    # Do not let a read create SQLite shared-memory sidecars or recover a journal.
    if any(db.with_name(db.name + suffix).exists() for suffix in ("-wal", "-journal")):
        return {"reason": "query_failed"}
    if not os.access(db, os.R_OK):
        return {"reason": "permission_denied"}
    with ReadStore(db) as store:
        store.check_schema()
        reader = Reader(store)
        return detail(reader, cid) if cid else board(reader)


if __name__ == "__main__":
    try:
        result = main()
    except FileNotFoundError:
        result = {"reason": "no_data"}
    except PermissionError:
        result = {"reason": "permission_denied"}
    except Exception:
        result = {"reason": "query_failed"}
    print(json.dumps(result, allow_nan=False))
