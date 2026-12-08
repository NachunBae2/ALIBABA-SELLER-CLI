"""Redacted view models and server-rendered Korean HTML."""

from datetime import datetime, timedelta, timezone
from html import escape
import json
import os
from pathlib import Path
import sys

from engine.pacific_tz import pacific
from seller_ops.service import SellerOps


NAV = (("setup", "세팅"), ("channels", "알림 채널"), ("flow", "플로우"), ("board", "현황판"), ("ai", "AI 연결"), ("report", "보고"))


def _masked(value):
    if value is None:
        return None
    return str(value)[:1] + "***"


def _active(service):
    return next((item for item in service.s.list("flow") if item.get("active")), None)


def companies(stores):
    items = []
    for company in stores:
        with SellerOps(company) as service:
            setup = service.setup_status()["stages"]
            flow = _active(service)
            board = service.ops_board()["items"]
            start, end = default_report_period()
            recent = service.analytics_summary(start, end)
            items.append({
                "company_id": company,
                "setup_done": sum(row["state"] == "done" for row in setup),
                "setup_total": 6,
                "active_flow": None if not flow else {"name": flow["name"], "version": flow["version"]},
                "waiting_count": sum(row.get("waiting_reason") is not None for row in board),
                "review_count": sum(run.get("state") == "needs_review" for run in service.s.list("run")),
                "channel_kinds": sorted({row["kind"] for row in service.s.list("channel")}),
                "notification_failures": sum(row.get("status") == "failed" for row in service.s.list("notification")),
                "recent_period": {"start": start, "end": end},
                "response_rate": recent["response_rate"],
                "quote_conversion_rate": recent["quote_conversion_rate"],
            })
    return {"companies": items}


def setup(company):
    with SellerOps(company) as service:
        return {"company_id": company, **service.setup_status()}


def channels(company):
    with SellerOps(company) as service:
        channels_by_id = {item["id"]: item for item in service.channel_list()["items"]}
        records = []
        for item in service.notify_log()["items"][-50:]:
            records.append({**item, "channel": (channels_by_id.get(item["channel_id"]) or {}).get("name"), "case_link": None if not item.get("case_id") else f'/c/{company}/case/{item["case_id"]}'})
        return {"company_id": company, "channels": list(channels_by_id.values()), "records": records}


def flow(company):
    with SellerOps(company) as service:
        return _flow(service, company)


def _flow(service, company):
    versions = [{"id": item["id"], "name": item["name"], "version": item["version"], "active": item["active"]} for item in service.s.list("flow")]
    active = _active(service)
    described = service.flow_describe(active["id"]) if active else None
    counts = {}
    for run in service.s.list("run"):
        node = run.get("current_step_id")
        if node:
            counts[node] = counts.get(node, 0) + 1
    if described:
        for node in described["nodes"]:
            node["case_count"] = counts.get(node["id"], 0)
    return {"company_id": company, "versions": versions, "active_flow": described}


def board(company, status=None, overdue=False):
    with SellerOps(company) as service:
        return _board(service, company, status, overdue)


def _board(service, company, status, overdue):
    runs = {run["case_id"]: run for run in service.s.list("run")}
    now_value = datetime.now(timezone.utc)
    items = []
    for row in service.ops_board()["items"]:
        run = runs.get(row["case_id"], {})
        state = "confirmed" if row.get("deal_stage") == "order_confirmed" else "review" if run.get("state") == "needs_review" else "complete" if run.get("state") == "completed" else "waiting"
        due = row.get("due_at")
        is_overdue = False
        if due:
            try:
                is_overdue = datetime.fromisoformat(due.replace("Z", "+00:00")) < now_value
            except ValueError:
                pass
        item = {**row, "status": state, "overdue": is_overdue}
        notifications = service.notify_log(case_id=row["case_id"])["items"]
        item["notification"] = notifications[-1] if notifications else None
        if (not status or status == state) and (not overdue or is_overdue):
            items.append(item)
    return {"company_id": company, "filters": {"status": status, "overdue": overdue}, "items": items}


def case(company, case_id):
    with SellerOps(company) as service:
        return _case(service, company, case_id)


def _case(service, company, case_id):
    raw = service.s.get("case", case_id)
    if not raw:
        return None
    extraction = service.case_extract(case_id)
    definitions = {item["key"] for item in service.s.list("field")}
    present = [{"field": key, "state": "present", "masked": _masked(value)} for key, value in extraction["fields_present"].items()]
    missing_names = sorted(set(extraction.get("fields_missing", [])) | (definitions - set(extraction["fields_present"])))
    missing = [{"field": key, "state": "missing", "masked": None} for key in missing_names]
    timeline = []
    for run in service.run_list(case_id)["items"]:
        timeline.append({"at": run.get("created_at"), "type": "message", "summary": "메시지 내용 가림"})
        for step in run.get("steps", []):
            timeline.append({"at": run.get("created_at"), "type": "step", "kind": step.get("kind"), "status": step.get("status")})
    orders = service.order_draft_list(case_id)["items"]
    order_ids = {item["id"] for item in orders}
    quotes = [item for item in service.s.list("quote") if item["order_id"] in order_ids]
    docs = {item["id"]: item for item in service.s.list("doc")}
    deliveries = []
    for row in service.s.cx.execute("SELECT data FROM outbox WHERE kind='send-file'"):
        payload = json.loads(row[0])
        if payload.get("case_id") == case_id:
            document = docs.get(payload.get("doc_id"), {})
            deliveries.append({"language": document.get("language"), "version": document.get("version")})
    grouped = {}
    for delivery in deliveries:
        key = (delivery["language"], delivery["version"])
        grouped[key] = grouped.get(key, 0) + 1
    public_history = {"quantity", "currency", "status", "incoterm"}
    history = [
        {**item, "from": _masked(item.get("from")), "to": _masked(item.get("to"))}
        if item.get("field") not in public_history else item
        for item in extraction.get("field_history", [])
    ]
    return {
        "company_id": company,
        "case_id": case_id,
        "position": service.case_position(case_id),
        "timeline": timeline,
        "fields": present + missing,
        "field_history": history,
        "orders": orders,
        "quotes": quotes,
        "deliveries": [{"language": key[0], "version": key[1], "count": count} for key, count in grouped.items()],
        "notifications": service.notify_log(case_id=case_id)["items"],
        "watch": raw.get("watch"),
    }


def mcp_client_config():
    server = Path(__file__).resolve().parents[2] / "accio" / "gateway-server" / "mcp_server.py"
    if not server.is_file():
        return None
    return {"mcpServers": {"alibaba-seller-ops": {"command": sys.executable, "args": [str(server)], "env": {"SELLER_OPS_HOME": "<로컬 경로>"}}}}


def ai(company):
    with SellerOps(company) as service:
        rows = service.s.cx.execute("SELECT called_at,tool_name,area,access,success,error_code FROM tool_calls ORDER BY id DESC LIMIT 50").fetchall()
        calls = [dict(row) for row in rows]
        example = mcp_client_config()
        error = None if example is not None else {
            "code": "mcp_server_not_found",
            "message": "MCP 서버 파일을 찾을 수 없습니다. 소스 checkout에서 실행하거나 서버 경로를 수동으로 설정하세요.",
        }
        return {"company_id": company, "client_config": example, "config_error": error, "tool_calls": calls}


def default_report_period():
    fixed_today = os.environ.get("SELLER_OPS_TODAY")
    today = datetime.fromisoformat(fixed_today).date() if fixed_today else datetime.now(pacific()).date()
    days_since_saturday = (today.weekday() - 5) % 7 or 7
    end = today - timedelta(days=days_since_saturday)
    return (end - timedelta(days=6)).isoformat(), end.isoformat()


def report(company, start=None, end=None):
    with SellerOps(company) as service:
        default_start, default_end = default_report_period()
        start, end = start or default_start, end or default_end
        result = service.report_dashboard(start, end)
        return {"company_id": company, "start": start, "end": end, "summary": result}


def _layout(company, title, content):
    links = "" if not company else "".join(f'<a href="/c/{escape(company)}/{path}">{label}</a>' for path, label in NAV)
    return f'''<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>{escape(title)}</title><style>body{{font-family:system-ui,sans-serif;max-width:1100px;margin:auto;padding:24px;color:#172033}}nav a{{margin-right:16px}}table{{border-collapse:collapse;width:100%;margin:16px 0}}th,td{{border:1px solid #ccd3df;padding:8px;text-align:left;vertical-align:top}}.card{{border:1px solid #ccd3df;border-radius:8px;padding:14px;margin:12px 0}}.muted{{color:#64748b}}.bad{{color:#b91c1c;font-weight:bold}}code,pre{{background:#f1f5f9;padding:3px}}pre{{white-space:pre-wrap}}ul.flow{{list-style:none;padding:0}}ul.flow li{{border-left:4px solid #64748b;padding:10px;margin:8px}} </style></head><body><header><a href="/">고객사 목록</a><nav>{links}</nav></header><main><h1>{escape(title)}</h1>{content}</main></body></html>'''


def html_page(kind, data):
    company = data.get("company_id")
    e = lambda value: escape("" if value is None else str(value))
    if kind == "home":
        ratio = lambda r: "—" if not r["denominator"] else f'{r["numerator"]}/{r["denominator"]} ({r["value"]:.0%})'
        rows = "".join(f'<tr><td><a href="/c/{e(x["company_id"])}/setup">{e(x["company_id"])}</a></td><td>{x["setup_done"]}/{x["setup_total"]}</td><td>{e((x["active_flow"] or {}).get("name"))} v{e((x["active_flow"] or {}).get("version"))}</td><td>{x["waiting_count"]}</td><td>{x["review_count"]}</td><td>{e(ratio(x["response_rate"]))}</td><td>{e(ratio(x["quote_conversion_rate"]))}</td><td>{x["notification_failures"]}</td></tr>' for x in data["companies"])
        return _layout(None, "고객사 목록", f'<table><tr><th>고객사</th><th>세팅 진행</th><th>활성 플로우</th><th>답변 대기</th><th>검토 필요</th><th>최근 주 응대율</th><th>최근 주 견적 전환율</th><th>최근 전송 실패</th></tr>{rows}</table>')
    if kind == "setup":
        rows = "".join(f'<tr><td>{e(x["stage"])} · {e(x["label"])}</td><td>{e(x["state"])}</td><td>{e("; ".join(b["message"] for b in x["blockers"]))}</td><td>{e(", ".join(b["fix_tool"] for b in x["blockers"]))}</td><td>{e((x.get("evidence") or {}).get("checked_at"))} {e((x.get("evidence") or {}).get("result"))}</td></tr>' for x in data["stages"])
        return _layout(company, "단계별 세팅", f'<p>AI에게 시킬 다음 일을 확인합니다.</p><table><tr><th>단계</th><th>상태</th><th>막힘 사유</th><th>고칠 도구</th><th>마지막 검증</th></tr>{rows}</table>')
    if kind == "flow":
        versions = "".join(f'<li>{e(x["name"])} v{e(x["version"])} {"(활성)" if x["active"] else ""}</li>' for x in data["versions"])
        active = data["active_flow"]
        nodes = "<p>활성 플로우가 없습니다.</p>"
        if active:
            edge_map = {}
            for edge in active["edges"]:
                edge_map.setdefault(edge["from"], []).append(f'{edge["condition"]} → {edge["to"]}')
            nodes = '<ul class="flow">' + "".join(f'<li><strong>{e(x["kind"])} · {e(x["label"])}</strong> · 지금 이 단계 문의 {x["case_count"]}건<br>질문: {e(x["question"]) or "-"}<br>필드: {e(", ".join(x["fields"])) or "-"}<br>분기: {e("; ".join(edge_map.get(x["id"], []))) or "-"}</li>' for x in active["nodes"]) + "</ul>"
        return _layout(company, "활성 플로우", f'<h2>버전 목록</h2><ul>{versions}</ul>{nodes}')
    if kind == "channels":
        channels_rows = "".join(f'<tr><td>{e(x["kind"])}</td><td>{e(x["name"])}</td><td>{e(x.get("target"))}</td><td>{e((x.get("secret") or {}).get("kind"))}:{e((x.get("secret") or {}).get("name"))}</td><td>{e((x.get("last_test") or {}).get("ok"))} {e((x.get("last_test") or {}).get("error_code"))} {e((x.get("last_test") or {}).get("checked_at"))}</td></tr>' for x in data["channels"])
        records = "".join(f'<tr><td>{e(x.get("channel"))}</td><td>{e(x["event_type"])}</td><td><a href="{e(x.get("case_link"))}">{e(x.get("case_id"))}</a></td><td>{e(x["status"])}</td><td>{e(x["attempts"])}</td><td>{e(x.get("error_code"))}</td><td>{e(x["created_at"])}</td></tr>' for x in data["records"])
        return _layout(company, "알림 채널", f'<h2>채널 목록</h2><table><tr><th>종류</th><th>이름</th><th>가린 target</th><th>secret_ref</th><th>마지막 연결 시험</th></tr>{channels_rows}</table><h2>최근 전송 기록</h2><table><tr><th>채널</th><th>이벤트</th><th>문의</th><th>상태</th><th>시도 수</th><th>오류 코드</th><th>시각</th></tr>{records}</table>')
    if kind == "board":
        rows = "".join(f'<tr class="{"bad" if x["overdue"] else ""}"><td><a href="/c/{e(company)}/case/{e(x["case_id"])}">{e(x["case_id"])}</a></td><td>{"확정" if x["status"] == "confirmed" else e(x["status"])}</td><td>{e(x["current_stage"])}</td><td>{e(x["deal_stage"])}</td><td>{e((x.get("notification") or {}).get("status"))} ({e((x.get("notification") or {}).get("attempts"))})</td><td>{e(x["waiting_reason"])}</td><td>{e(x["next_action"])}</td><td>{e(x["assignee"])}</td><td>{e(x["due_at"])}</td><td>{e(x["last_message_at"])}</td></tr>' for x in data["items"])
        filters = '<p>필터: <a href="?status=waiting">대기</a> · <a href="?status=review">검토 필요</a> · <a href="?status=complete">완료</a> · <a href="?overdue=1">기한 경과</a></p>'
        return _layout(company, "운영 현황판", filters + f'<table><tr><th>문의</th><th>상태</th><th>현재 단계</th><th>거래 단계</th><th>알림</th><th>대기 이유</th><th>다음 행동</th><th>담당자</th><th>기한</th><th>마지막 메시지</th></tr>{rows}</table>')
    if kind == "case":
        position = data["position"]
        fields = "".join(f'<tr><td>{e(x["field"])}</td><td>{e(x["state"])}</td><td>{e(x["masked"])}</td></tr>' for x in data["fields"])
        timeline = "".join(f'<li>{e(x.get("at"))} · {e(x["type"])} · {e(x.get("kind") or x.get("summary"))} · {e(x.get("status"))}</li>' for x in data["timeline"])
        history = "".join(f'<li>{e(x["field"])}: {e(x["from"])}→{e(x["to"])}</li>' for x in data["field_history"])
        orders = "".join(f'<li>{e(x["id"])} · 소계 {e((x.get("items_subtotal") or {}).get("currency"))} {money((x.get("items_subtotal") or {}).get("amount"))} · 운임 {"확인 대기" if x.get("shipping_fee", {}).get("status") == "pending" else e(x.get("shipping_fee"))} · 최종 총액 {money((x.get("final_total") or {}).get("amount")) or "비어 있음"}</li>' for x in data["orders"])
        quotes = "".join(f'<li>{e(x["id"])} · 소계 {e((x.get("items_subtotal") or {}).get("currency"))} {money((x.get("items_subtotal") or {}).get("amount"))} · 운임 {"확인 대기" if x.get("freight", {}).get("status") == "pending" else e(x.get("freight"))} · 최종 총액 {money((x.get("final_total") or {}).get("amount")) or "비어 있음"}</li>' for x in data["quotes"])
        deliveries = "".join(f'<li>언어 {e(x["language"])} · 판본 {e(x["version"])} · {x["count"]}회</li>' for x in data["deliveries"])
        notifications = "".join(f'<li>{e(x["event_type"])} · {e(x["status"])} · 시도 {e(x["attempts"])} · {e(x.get("created_at"))}</li>' for x in data["notifications"])
        watch = data.get("watch") or {}
        content = f'<p>현재 위치: {e(position.get("current_node"))}</p><p>거래 단계: {e(position.get("deal_stage"))}</p><p>다음 행동: {e(position.get("next_action"))}</p><p>지나온 경로: {e(" → ".join(position.get("path", [])))}</p><p>감지 출처: {e(watch.get("source"))} · {e(watch.get("detected_at"))}</p><h2>타임라인</h2><ul>{timeline}</ul><h2>필드</h2><table><tr><th>필드</th><th>present/missing</th><th>가린 값</th></tr>{fields}</table><h2>필드 정정 이력</h2><ul>{history}</ul><h2>주문 초안</h2><ul>{orders}</ul><h2>견적</h2><ul>{quotes}</ul><h2>문서 발송 기록</h2><ul>{deliveries}</ul><h2>알림 기록</h2><ul>{notifications}</ul>'
        return _layout(company, "문의 상세 " + data["case_id"], content)
    if kind == "ai":
        rows = "".join(f'<tr><td>{e(x["called_at"])}</td><td>{e(x["tool_name"])}</td><td>{e(x["area"])}</td><td>{e(x["access"])}</td><td>{"성공" if x["success"] else "오류 " + e(x["error_code"])}</td></tr>' for x in data["tool_calls"])
        error = data.get("config_error")
        config = f'<p class="bad">{e(error["message"])}</p><p>오류 코드: <code>{e(error["code"])}</code></p>' if error else f'<pre>{e(json.dumps(data["client_config"], ensure_ascii=False, indent=2))}</pre>'
        return _layout(company, "AI 연결", f'<h2>MCP 클라이언트 설정 예시</h2>{config}<h2>최근 도구 호출 50건</h2><table><tr><th>시각</th><th>도구 이름</th><th>영역</th><th>읽기/쓰기</th><th>결과</th></tr>{rows}</table>')
    summary = data["summary"]
    ratio = lambda r: "—" if not r["denominator"] else f'{r["numerator"]}/{r["denominator"]} ({r["value"]:.0%})'
    cards = "".join(f'<div class="card"><strong>{label}</strong><br>{value}</div>' for label, value in (("신규 문의", str(summary["inquiries"])), ("응대율", ratio(summary["response_rate"])), ("견적 전환율", ratio(summary["quote_conversion_rate"])), ("견적 대비 확정 주문", ratio(summary["quote_to_confirmed_rate"]))))
    amounts = "".join(f'<tr><td>{e(currency)}</td><td>{money(row["quote_subtotal"])}</td><td>{money(row["confirmed_order_amount"])}</td><td>{row["unconfirmed_count"]}</td></tr>' for currency, row in sorted(summary["amounts"].items()))
    ads = summary["ads"]
    spend = "".join(f'<tr><td>{e(currency)}</td><td>{money(value)}</td><td>{"—" if ads["total_by_currency"] is None else money(ads["total_by_currency"].get(currency))}</td></tr>' for currency, value in sorted((ads["covered_total_by_currency"] or {}).items()))
    links = "".join(f'<tr><td>{e(x["from"])}→{e(x["to"])}</td><td>{x["numerator"]}{"/" + str(x["denominator"]) if x["denominator"] is not None else ""}</td><td>{e(x.get("reason"))}</td></tr>' for x in summary["data_links"])
    stages = "".join(f'<tr><td><a href="/c/{e(company)}/board?node={e(node)}">{e(node)}</a></td><td>{count}</td></tr>' for node, count in summary["flow_stages"].items())
    deal_stages = "".join(f'<tr><td>{e(stage)}</td><td>{count}</td></tr>' for stage, count in summary["deal_stages"].items())
    definitions = "".join(f'<li><strong>{e(key)}</strong>: {e(value)}</li>' for key, value in summary["definitions"].items())
    form = f'<form method="get"><label>시작 <input type="date" name="start" value="{e(data["start"])}"></label> <label>종료 <input type="date" name="end" value="{e(data["end"])}"></label> <button>조회</button></form>'
    missing_reasons = ", ".join(f'{row.get("date")}: {row.get("reason")}' for row in ads["coverage"].get("missing_date_reasons", []))
    campaign_coverage = ads["coverage"].get("table_coverage", {}).get("campaign_day", {})
    coverage = f'<p>{"부분 집계" if ads["partial"] else "전체 집계"} · 빠진 날짜: {e(", ".join(ads["coverage"]["missing_dates"]) or "없음")} · 빠진 날짜 사유: {e(missing_reasons or "없음")} · 서버 제공 마지막 날짜: {e(ads["coverage"].get("server_available_until"))} · incomplete={e(ads["coverage"]["incomplete"])} · no_raw_rows={e(ads["coverage"]["no_raw_rows"])} · 캠페인 소진: {e(ads.get("campaign_total_by_currency")) if ads.get("campaign_total_by_currency") is not None else "—"} ({e(campaign_coverage.get("reason"))}) · 시간대 {e(ads["report_timezone"])}</p>'
    return _layout(company, "성과 대시보드", form + cards + f'<h2>금액</h2><table><tr><th>통화</th><th>견적 소계</th><th>확정 주문 금액</th><th>미확정 건수</th></tr>{amounts}</table><h2>광고</h2>{coverage}<table><tr><th>통화</th><th>covered 합계</th><th>기간 합계</th></tr>{spend}</table><h2>데이터 연결</h2><table><tr><th>연결</th><th>실제 링크</th><th>귀속하지 않은 이유</th></tr>{links}</table><h2>노드별 건수</h2><table>{stages}</table><h2>거래 단계별 건수</h2><table>{deal_stages}</table><h2>정의</h2><ul>{definitions}</ul><p class="muted">출처 {e(summary["source"])} · 기간 {e(data["start"])}~{e(data["end"])} · 보고 시간대 {e(summary["report_timezone"])} · {e(summary.get("timezone_difference"))}</p>')


def money(value):
    if value is None:
        return ""
    try:
        return f'{float(value):,.2f}'
    except (TypeError, ValueError):
        return escape(str(value))
