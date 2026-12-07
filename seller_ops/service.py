"""The single application-service API used by both CLI and MCP."""

from datetime import datetime, timezone
import hashlib, json, shutil, uuid
from pathlib import Path
from .store import Store
from .money import total
from .extract import extract
from .transports import deliver
from .official import STATUS as OFFICIAL_STATUS
from .flows import condition_matches, validate as validate_flow


class OpsError(Exception):
    def __init__(self, code, message, retryable=False):
        self.error = {"code": code, "message": message, "retryable": retryable}
        super().__init__(message)


def now():
    return datetime.now(timezone.utc).isoformat()


def uid(prefix):
    return prefix + "_" + uuid.uuid4().hex[:16]


def public_case(x):
    return {k: v for k, v in x.items() if k != "body"}


class SellerOps:
    def __init__(self, company_id):
        if not company_id:
            raise OpsError("company_required", "company_id is required")
        try:
            self.s = Store(company_id)
        except ValueError as e:
            raise OpsError("invalid_company", str(e))
        self.company_id = company_id

    def _get(self, k, i):
        x = self.s.get(k, i)
        if not x:
            raise OpsError("not_found", f"{k} not found")
        return x

    def _idem(self, kind, key, payload, create):
        if not key:
            raise OpsError("idempotency_required", "idempotency_key is required")
        fp = hashlib.sha256(
            json.dumps(
                payload, sort_keys=True, separators=(",", ":"), ensure_ascii=False
            ).encode()
        ).hexdigest()
        row = self.s.cx.execute(
            "SELECT fingerprint,object_id FROM idempotency WHERE kind=? AND key=?",
            (kind, key),
        ).fetchone()
        if row:
            if row[0] != fp:
                raise OpsError(
                    "idempotency_conflict", "key was used with different content"
                )
            return dict(self._get(kind, row[1]), duplicate=True)
        obj = create()
        self.s.put(kind, obj["id"], obj)
        self.s.cx.execute(
            "INSERT INTO idempotency VALUES(?,?,?,?)", (kind, key, fp, obj["id"])
        )
        self.s.cx.commit()
        return dict(obj, duplicate=False)

    def company_init(self, **a):
        existing = self.s.get("company", self.company_id)
        if existing:
            return dict(existing, duplicate=True)
        return self.s.put(
            "company", self.company_id, {"id": self.company_id, "created_at": now()}
        )

    def company_get(self, **a):
        return self._get("company", self.company_id)

    def doc_add(self, file, kind, title, idempotency_key=None, **a):
        if kind not in ("brochure", "proposal", "other"):
            raise OpsError("invalid_kind", "invalid document kind")
        source = Path(file)
        data = source.read_bytes()
        digest = hashlib.sha256(data).hexdigest()
        key = idempotency_key or digest

        def create():
            oid = uid("doc")
            target = self.s.directory / (oid + source.suffix.lower())
            target.write_bytes(data)
            return {
                "id": oid,
                "kind": kind,
                "title": title,
                "sha256": digest,
                "file": str(target),
                "created_at": now(),
            }

        return self._idem(
            "doc", key, {"sha256": digest, "kind": kind, "title": title}, create
        )

    def doc_list(self, **a):
        return {"items": self.s.list("doc")}

    def doc_get(self, doc_id, **a):
        return self._get("doc", doc_id)

    def doc_remove(self, doc_id, **a):
        self._get("doc", doc_id)
        self.s.remove("doc", doc_id)
        return {"id": doc_id, "removed": True}

    def doc_send(
        self, case_id, doc_id, idempotency_key=None, confirm_token=None, send=False, **a
    ):
        self._get("case", case_id)
        doc = self._get("doc", doc_id)
        key = idempotency_key or case_id + ":" + doc["sha256"]
        payload = {"case_id": case_id, "doc_id": doc_id, "sha256": doc["sha256"]}
        if not send:
            return dict(
                deliver(self.s, "send-file", payload, confirm_token, False),
                kind="document",
            )
        return self._idem(
            "delivery",
            key,
            payload,
            lambda: dict(
                deliver(self.s, "send-file", payload, confirm_token, send),
                id=uid("delivery"),
                kind="document",
            ),
        )

    def case_ingest(
        self,
        inquiry_id,
        cid,
        message_id,
        sender,
        timestamp,
        body,
        product_ids=None,
        campaign_id=None,
        **a,
    ):
        if self.s.cx.execute(
            "SELECT 1 FROM messages WHERE message_id=?", (message_id,)
        ).fetchone():
            return {"processed": 0, "duplicate": True}
        ik = inquiry_id + ":" + cid
        row = self.s.cx.execute(
            "SELECT case_id FROM messages WHERE inquiry_key=? LIMIT 1", (ik,)
        ).fetchone()
        case_id = row[0] if row else uid("case")
        case = self.s.get("case", case_id) or {
            "id": case_id,
            "inquiry_id": inquiry_id,
            "cid": cid,
            "status": "open",
            "created_at": now(),
            "message_count": 0,
            "product_ids": [],
        }
        case["message_count"] += 1
        case["updated_at"] = timestamp
        case["product_ids"] = sorted(set(case["product_ids"] + (product_ids or [])))
        if campaign_id:
            case["campaign_id"] = campaign_id
        self.s.cx.execute(
            "INSERT INTO messages VALUES(?,?,?,?,?)",
            (
                message_id,
                ik,
                case_id,
                body,
                json.dumps({"sender": sender, "timestamp": timestamp}),
            ),
        )
        self.s.cx.commit()
        self.s.put("case", case_id, case)
        return {"processed": 1, "case": public_case(case)}

    def case_get(self, case_id, **a):
        return public_case(self._get("case", case_id))

    def case_list(
        self,
        status=None,
        start=None,
        end=None,
        cursor=None,
        limit=50,
        page=None,
        page_size=None,
        **a,
    ):
        """List cases with date/status filters and an opaque numeric cursor."""
        rows = [public_case(x) for x in self.s.list("case")]
        rows = [x for x in rows if not status or x["status"] == status]
        rows = [
            x
            for x in rows
            if not start or x.get("updated_at", x["created_at"]) >= start
        ]
        rows = [
            x for x in rows if not end or x.get("updated_at", x["created_at"]) <= end
        ]
        if page is not None:
            size = int(page_size or limit)
            offset = (int(page) - 1) * size
        else:
            size = min(max(int(limit), 1), 200)
            offset = int(cursor or 0)
        items = rows[offset : offset + size]
        next_cursor = str(offset + size) if offset + size < len(rows) else None
        return {"items": items, "total": len(rows), "cursor": next_cursor}

    def field_define(self, key, label, question, patterns, idempotency_key=None, **a):
        obj = {
            "id": key,
            "key": key,
            "label": label,
            "question": question,
            "patterns": patterns,
        }
        return self._idem("field", idempotency_key or key, obj, lambda: obj)

    def case_extract(self, case_id, **a):
        self._get("case", case_id)
        bodies = [
            r[0]
            for r in self.s.cx.execute(
                "SELECT body FROM messages WHERE case_id=? ORDER BY rowid", (case_id,)
            )
        ]
        return extract(bodies, self.s.list("field"))

    def reply_draft(self, case_id, template=None, fields=None, **a):
        info = self.case_extract(case_id)
        wanted = set(fields or info["fields_missing"])
        definitions = {x["key"]: x for x in self.s.list("field")}
        questions = [
            definitions[x]["question"]
            for x in info["fields_missing"]
            if x in wanted and x in definitions
        ]
        return {
            "case_id": case_id,
            "text": ((template + " ") if template else "") + " ".join(questions),
            "asked_fields": [x for x in info["fields_missing"] if x in wanted],
            "needsReview": False,
        }

    def reply_send(
        self, case_id, text, idempotency_key, confirm_token=None, send=False, **a
    ):
        self._get("case", case_id)
        payload = {"case_id": case_id, "text": text}
        if not send:
            return dict(
                deliver(self.s, "reply", payload, confirm_token, False), kind="reply"
            )
        return self._idem(
            "delivery",
            idempotency_key,
            payload,
            lambda: dict(
                deliver(self.s, "reply", payload, confirm_token, send),
                id=uid("delivery"),
                kind="reply",
            ),
        )

    def order_draft_create(
        self,
        case_id,
        items,
        shipping_fee,
        incoterm,
        valid_until,
        idempotency_key,
        total_amount=None,
        **a,
    ):
        self._get("case", case_id)
        try:
            computed = total(items, shipping_fee)
        except ValueError as e:
            raise OpsError("invalid_money", str(e))
        if total_amount and total_amount != computed:
            raise OpsError("total_mismatch", "provided total does not match")
        payload = {
            "case_id": case_id,
            "items": items,
            "shipping_fee": shipping_fee,
            "incoterm": incoterm,
            "valid_until": valid_until,
            "total": computed,
        }
        return self._idem(
            "order",
            idempotency_key,
            payload,
            lambda: dict(
                payload, id=uid("order"), created_at=now(), official=OFFICIAL_STATUS
            ),
        )

    def order_draft_get(self, order_id, **a):
        return self._get("order", order_id)

    def order_draft_list(self, case_id=None, **a):
        return {
            "items": [
                x
                for x in self.s.list("order")
                if not case_id or x["case_id"] == case_id
            ]
        }

    def quote_create(self, order_id, valid_until, idempotency_key, **a):
        order = self._get("order", order_id)
        try:
            computed = total(order["items"], order["shipping_fee"])
        except ValueError as e:
            raise OpsError("invalid_money", str(e))
        if computed != order["total"]:
            raise OpsError("total_mismatch", "order snapshot total mismatch")
        payload = {
            "order_id": order_id,
            "valid_until": valid_until,
            "order_snapshot": order,
            "total": computed,
        }
        return self._idem(
            "quote",
            idempotency_key,
            payload,
            lambda: dict(
                payload,
                id=uid("quote"),
                link="seller-ops://quote/" + order_id,
                official=OFFICIAL_STATUS,
                created_at=now(),
            ),
        )

    def quote_get(self, quote_id, **a):
        return self._get("quote", quote_id)

    def quote_list(self, order_id=None, **a):
        return {
            "items": [
                x
                for x in self.s.list("quote")
                if not order_id or x["order_id"] == order_id
            ]
        }

    def flow_create(self, name, match=None, idempotency_key=None, **a):
        payload = {"name": name, "match": match or {}, "steps": []}
        return self._idem(
            "flow",
            idempotency_key or name,
            payload,
            lambda: dict(
                payload, id=uid("flow"), version=1, active=False, created_at=now()
            ),
        )

    def flow_get(self, flow_id, **a):
        return self._get("flow", flow_id)

    def flow_list(self, **a):
        return {"items": self.s.list("flow")}

    def _flow_edit(self, flow_id, edit):
        flow = self._get("flow", flow_id)
        edit(flow)
        flow["version"] += 1
        flow["active"] = False
        self.s.put("flow", flow_id, flow)
        return flow

    def flow_step_add(self, flow_id, kind, config=None, index=None, **a):
        step = {"id": uid("step"), "kind": kind, "config": config or {}}
        return self._flow_edit(
            flow_id,
            lambda f: f["steps"].insert(
                len(f["steps"]) if index is None else int(index), step
            ),
        )

    def flow_step_update(self, flow_id, step_id, kind=None, config=None, **a):
        def edit(f):
            step = next((x for x in f["steps"] if x["id"] == step_id), None)
            if not step:
                raise OpsError("not_found", "step not found")
            if kind is not None:
                step["kind"] = kind
            if config is not None:
                step["config"] = config

        return self._flow_edit(flow_id, edit)

    def flow_step_move(self, flow_id, step_id, index, **a):
        def edit(f):
            candidates = [x for x in f["steps"] if x["id"] == step_id]
            if not candidates:
                raise OpsError("not_found", "step not found")
            f["steps"].remove(candidates[0])
            f["steps"].insert(int(index), candidates[0])

        return self._flow_edit(flow_id, edit)

    def flow_step_remove(self, flow_id, step_id, **a):
        return self._flow_edit(
            flow_id,
            lambda f: f.update(steps=[x for x in f["steps"] if x["id"] != step_id]),
        )

    def flow_validate(self, flow_id, **a):
        return validate_flow(self._get("flow", flow_id))

    def flow_activate(self, flow_id, **a):
        flow = self._get("flow", flow_id)
        check = validate_flow(flow)
        if not check["valid"]:
            raise OpsError("invalid_flow", "flow validation failed")
        for other in self.s.list("flow"):
            if other["active"]:
                other["active"] = False
                self.s.put("flow", other["id"], other)
        flow["active"] = True
        self.s.put("flow", flow_id, flow)
        return flow

    def flow_deactivate(self, flow_id, **a):
        flow = self._get("flow", flow_id)
        flow["active"] = False
        self.s.put("flow", flow_id, flow)
        return flow

    def flow_run_event(self, event, max_retries=3, now_value=None, sleep=None, **a):
        """Ingest an event and create or resume one deterministic flow run."""
        ingested = self.case_ingest(**event)
        case_id = (ingested.get("case") or {}).get("id")
        if not case_id:
            row = self.s.cx.execute(
                "SELECT case_id FROM messages WHERE message_id=?",
                (event["message_id"],),
            ).fetchone()
            case_id = row[0] if row else None
        waiting = [
            run
            for run in self.s.list("run")
            if run["case_id"] == case_id and run["state"] == "waiting"
        ]
        if ingested["processed"] == 0 and not waiting:
            return {"processed": 0, "runs_created": 0, "deliveries": 0}
        if waiting:
            run = waiting[-1]
            flow = self._get("flow", run["flow_id"])
            start_index = next(
                i
                for i, step in enumerate(flow["steps"])
                if step["id"] == run["current_step_id"]
            )
            extracted = self.case_extract(case_id)["fields_present"]
            needed = run.get("waiting_for", {}).get("fields", [])
            if needed and any(not extracted.get(key) for key in needed):
                follow_up_after = run.get("waiting_for", {}).get("follow_up_after")
                current = datetime.fromisoformat(
                    (now_value or now()).replace("Z", "+00:00")
                )
                if follow_up_after:
                    if isinstance(follow_up_after, (int, float)):
                        created = datetime.fromisoformat(
                            run["created_at"].replace("Z", "+00:00")
                        )
                        expired = (current - created).total_seconds() >= follow_up_after
                    else:
                        deadline = datetime.fromisoformat(
                            str(follow_up_after).replace("Z", "+00:00")
                        )
                        expired = current >= deadline
                    already = any(
                        step.get("kind") == "follow_up" for step in run["steps"]
                    )
                    if expired and not already:
                        run["steps"].append(
                            {
                                "step_id": run["current_step_id"],
                                "kind": "follow_up",
                                "status": "completed",
                                "result": {"mock": True},
                            }
                        )
                        self.s.put("run", run["id"], run)
                return {"processed": 1, "runs_created": 0, "run": run}
            start_index += 1
        else:
            flows = [flow for flow in self.s.list("flow") if flow["active"]]
            if not flows:
                return {"processed": 1, "runs_created": 0, "case_id": case_id}
            flow = flows[0]
            run = {
                "id": uid("run"),
                "flow_id": flow["id"],
                "case_id": case_id,
                "event_id": event["message_id"],
                "state": "running",
                "steps": [],
                "created_at": now_value or now(),
            }
            start_index = 0
        case = self._get("case", case_id)
        case["message_bodies"] = [
            row[0]
            for row in self.s.cx.execute(
                "SELECT body FROM messages WHERE case_id=? ORDER BY rowid", (case_id,)
            )
        ]
        fields = self.case_extract(case_id)["fields_present"]
        index_by_id = {step["id"]: i for i, step in enumerate(flow["steps"])}
        index = start_index
        while index < len(flow["steps"]):
            step = flow["steps"][index]
            kind = step["kind"]
            config = step["config"]
            action = {"step_id": step["id"], "status": "completed"}
            try:
                if kind == "condition":
                    matched = condition_matches(config, case, fields)
                    target = config.get("then" if matched else "else")
                    action["result"] = {"matched": matched, "target": target}
                    run["steps"].append(action)
                    index = index_by_id[target] if target else index + 1
                    continue
                if kind == "ask_missing":
                    action["result"] = self.reply_draft(
                        case_id, fields=config.get("fields")
                    )
                elif kind == "send_document":
                    action["result"] = self.doc_send(case_id, config["doc_id"])
                elif kind == "wait_for_reply":
                    run.update(
                        state="waiting", current_step_id=step["id"], waiting_for=config
                    )
                    action["next_action"] = config
                    run["steps"].append(action)
                    break
                elif kind == "create_order_draft":
                    required = ("items", "shipping_fee", "incoterm", "valid_until")
                    if any(key not in config for key in required):
                        action.update(
                            status="needs_review", reason="missing order values"
                        )
                        run["state"] = "needs_review"
                        run["steps"].append(action)
                        break
                    action["result"] = self.order_draft_create(
                        case_id=case_id,
                        idempotency_key=run["id"] + ":" + step["id"],
                        **config,
                    )
                    run["order_id"] = action["result"]["id"]
                elif kind == "create_quote":
                    order_id = config.get("order_id") or run.get("order_id")
                    if not order_id or not config.get("valid_until"):
                        action.update(
                            status="needs_review", reason="missing quote values"
                        )
                        run["state"] = "needs_review"
                        run["steps"].append(action)
                        break
                    action["result"] = self.quote_create(
                        order_id, config["valid_until"], run["id"] + ":" + step["id"]
                    )
                elif kind == "notify":
                    action["result"] = self.notify_send(
                        config.get("channel_id"),
                        config.get("message", "flow notification"),
                        run["id"] + ":" + step["id"],
                    )
                else:
                    action["result"] = {"mock": True, **config}
            except Exception as error:
                retryable = bool(getattr(error, "retryable", False))
                attempts = 1
                while retryable and attempts < int(max_retries):
                    if sleep:
                        sleep(2 ** (attempts - 1))
                    attempts += 1
                    try:
                        if kind == "notify":
                            action["result"] = self.notify_send(
                                config.get("channel_id"),
                                config.get("message", "flow notification"),
                                run["id"] + ":" + step["id"],
                            )
                        break
                    except Exception as retried:
                        error = retried
                        retryable = bool(getattr(error, "retryable", False))
                if "result" not in action:
                    action.update(
                        status="failed",
                        reason=str(error),
                        attempts=attempts,
                        retryable=retryable,
                    )
                    run["state"] = "failed"
                    run["steps"].append(action)
                    break
            run["steps"].append(action)
            index += 1
        else:
            run["state"] = "completed"
            run.pop("current_step_id", None)
            run.pop("waiting_for", None)
        self.s.put("run", run["id"], run)
        return {"processed": 1, "runs_created": 0 if waiting else 1, "run": run}

    def run_get(self, run_id, **a):
        return self._get("run", run_id)

    def run_list(self, case_id=None, **a):
        return {
            "items": [
                x for x in self.s.list("run") if not case_id or x["case_id"] == case_id
            ]
        }

    def case_timeline(self, case_id, **a):
        self._get("case", case_id)
        return {"case_id": case_id, "runs": self.run_list(case_id)["items"]}

    def channel_add(self, name, kind="mock", idempotency_key=None, **a):
        """Add a mock notification channel."""
        payload = {"name": name, "kind": kind}
        return self._idem(
            "channel",
            idempotency_key or name,
            payload,
            lambda: dict(payload, id=uid("channel"), created_at=now()),
        )

    def channel_list(self, **a):
        """List notification channels."""
        return {"items": self.s.list("channel")}

    def channel_test(self, channel_id, **a):
        """Test a channel without contacting a network."""
        self._get("channel", channel_id)
        return {"channel_id": channel_id, "status": "sent", "transport": "mock"}

    def notify_send(self, channel_id, message, idempotency_key, **a):
        """Record one mock notification."""
        if channel_id:
            self._get("channel", channel_id)
        payload = {"channel_id": channel_id, "message": message}
        return self._idem(
            "notification",
            idempotency_key,
            payload,
            lambda: dict(
                payload,
                id=uid("notification"),
                status="sent",
                transport="mock",
                created_at=now(),
            ),
        )

    def notify_log(self, **a):
        """List mock notification deliveries."""
        return {"items": self.s.list("notification")}

    def ads_report(self, path, **a):
        """Attach a previously exported alibaba-data ads JSON report."""
        data = json.loads(Path(path).read_text())
        return {"company_id": self.company_id, "source": path, "data": data}

    def ads_campaigns(self, path, **a):
        """Return campaigns from an exported ads report."""
        report = self.ads_report(path)
        data = report["data"]
        return {"items": data.get("campaigns", []) if isinstance(data, dict) else []}

    def cert_list(self, **a):
        """Return the intentionally unverified official-adapter placeholder."""
        return {"items": [], "status": "unverified"}

    def official_status(self, **a):
        """Return official API research status without making API calls."""
        return OFFICIAL_STATUS

    def analytics_summary(self, start, end, ad_report_path=None, **a):
        orders = self.s.list("order")
        quotes = self.s.list("quote")
        totals = {}
        for x in orders:
            t = x["total"]
            totals[t["currency"]] = str(
                __import__("decimal").Decimal(totals.get(t["currency"], "0"))
                + __import__("decimal").Decimal(t["amount"])
            )
        ads = None
        if ad_report_path:
            ads = json.loads(Path(ad_report_path).read_text())
        cases = self.s.list("case")
        responses = len([x for x in self.s.list("delivery") if x["kind"] == "reply"])
        stages = {}
        for run in self.s.list("run"):
            for step in run.get("steps", []):
                stages[step["step_id"]] = stages.get(step["step_id"], 0) + 1
        ad_rows = ads.get("campaigns", []) if isinstance(ads, dict) else []
        campaign_ids = {
            str(row.get("campaign_id", row.get("id")))
            for row in ad_rows
            if row.get("campaign_id", row.get("id")) is not None
        }
        product_ids = {
            str(product) for row in ad_rows for product in row.get("product_ids", [])
        }
        attributed = sum(
            1
            for case in cases
            if (
                str(case.get("campaign_id")) in campaign_ids
                or any(
                    str(product) in product_ids
                    for product in case.get("product_ids", [])
                )
            )
        )
        attribution = {"attributed": attributed}
        if not attributed:
            attribution["reason"] = "no matching campaign/product id"
        return {
            "period": {"start": start, "end": end},
            "source": "seller_ops SQLite",
            "inquiries": len(cases),
            "responses": responses,
            "response_rate": {
                "numerator": responses,
                "denominator": len(cases),
                "value": responses / len(cases) if cases else 0,
            },
            "orders": len(orders),
            "quotes": len(quotes),
            "amounts": totals,
            "flow_stages": stages,
            "ads": (
                {
                    "source": ad_report_path,
                    "data": ads,
                    "partial": True,
                    "period": {"start": start, "end": end},
                    "currency": ads.get("currency") if isinstance(ads, dict) else None,
                    "attribution": attribution,
                }
                if ad_report_path
                else None
            ),
        }


def call(name, args):
    args = dict(args)
    company = args.pop("company_id", None)
    try:
        service = SellerOps(company)
        fn = getattr(service, name, None)
        if not fn or name.startswith("_"):
            raise OpsError("unknown_operation", name)
        return {"ok": True, "result": fn(**args)}
    except OpsError as e:
        return {"ok": False, "error": e.error}
    except Exception as e:
        return {
            "ok": False,
            "error": {
                "code": getattr(e, "code", "invalid_request"),
                "message": str(e),
                "retryable": bool(getattr(e, "retryable", False)),
            },
        }
