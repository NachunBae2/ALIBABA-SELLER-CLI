import { tools, shortcuts, drafts, intent, parameters, approvalStep } from "./desktop-tools.js";

const $ = id => document.getElementById(id);
const log = $("log"), account = $("account"), input = $("question"), confirmBox = $("confirm");
function el(tag, text, cls) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (cls) node.className = cls;
  return node;
}
function icon(name, size = "") {
  const node = document.createElementNS("http://www.w3.org/2000/svg","svg");
  const use = document.createElementNS(node.namespaceURI,"use");
  node.setAttribute("class",("i "+size).trim());
  node.setAttribute("aria-hidden","true");
  use.setAttribute("href","#i-"+name);
  node.append(use);
  return node;
}
function button(label, fn, cls) {
  const b = el("button", label, cls);
  b.type = "button";
  b.onclick = fn;
  return b;
}

const labels = {
  inquiries:"문의", cases:"대기 업무", count:"건수", counts:"상태별 건수", state:"조회 상태", status:"상태",
  next_action:"다음 작업", case_id:"케이스", inquiry_id:"문의 번호", created_us_pacific:"접수 시각 (미국 태평양)",
  reply_status:"답변", read_status:"읽음", last_message_at:"마지막 메시지", current_stage:"현재 단계",
  deal_stage:"거래 단계", waiting_reason:"대기 이유", review_started_at:"검토 시작", missing_fields:"빠진 정보",
  timeline:"진행 내역", overdue:"기한", sequence:"순서", steps:"단계", kind:"종류", at:"시각",
  unanswered:"미답변", answered:"답변 완료", read:"읽음", unread:"안 읽음", ok:"조회 완료",
  unknown:"미확인", new:"신규", open:"진행 중", closed:"종료", completed:"완료", running:"진행 중", skipped:"건너뜀",
  waiting:"대기", needs_review:"검토 필요", failed:"실패", unstarted:"미착수",
  order_draft:"주문 초안", quote_draft:"견적 초안", quote_ready:"견적 준비됨", order_confirmed:"주문 확정",
  condition:"조건 확인", send_document:"자료 전달", ask_missing:"빠진 정보 요청", wait_for_reply:"회신 대기",
  create_order_draft:"주문 초안 작성", create_quote:"견적 작성", notify:"알림", assign:"담당자 지정",
  follow_up:"후속 연락", handoff:"담당자 인계", freight_check:"운임 확인",
  company_name:"회사명", quantity:"수량", language:"언어", currency:"통화", incoterm:"거래 조건", street:"주소",
  city:"도시", postal_code:"우편번호", country:"국가", recipient:"수신인", phone:"전화번호", email:"이메일",
};
// Server reason codes. Unlisted codes are shown as they are rather than hidden.
const reasons = {
  unavailable:"받은 값이 없음", no_rows:"이 기간의 원본 없음", currency_unparsed:"통화를 읽지 못함",
  currency_unverified:"통화 확인 안 됨", unknown_currency:"통화 확인 안 됨", mixed_currency:"통화가 섞여 있음",
  non_usd_currency:"USD가 아닌 통화", no_spend_rows:"광고비 원본 없음", source_missing:"원본 없음",
  response_missing:"응답 없음", capture_incomplete:"수집이 끝나지 않음", inquiry_capture_incomplete:"문의 수집이 끝나지 않음",
  inquiry_total_missing:"문의 합계 없음", inquiry_identity_or_date_missing:"문의 번호나 날짜 없음",
  order_identity_missing:"주문 번호 없음", order_date_missing:"주문 날짜 없음",
  daily_visitor_missing_or_duplicate:"일별 방문자가 빠지거나 겹침", account_daily_period_incomplete:"일별 자료가 기간을 다 채우지 못함",
  account_raw_pagination_incomplete:"원본을 끝까지 받지 못함", account_zero_conflicts_with_detail_spend:"계정 합계와 상세 광고비가 다름",
  manifest_page_missing:"수집 기록 없음", manifest_period_invalid:"수집 기간 오류", manifest_period_mismatch:"수집 기간이 다름",
  query_failed:"조회 실패", no_data:"자료 없음", configuration_missing:"설정 필요", configuration_invalid:"설정 오류",
  permission_denied:"접근 권한 없음", invalid_store:"저장소를 읽을 수 없음", case_not_found:"케이스를 찾을 수 없음",
  timeout:"응답 시간 초과", filtered:"이번 조회에서 제외됨", cli_failed:"조회 명령 실패", run_not_found:"분석 기록 없음",
  after_server_range:"집계 전", no_raw_rows:"원본 없음",
  account_mismatch:"Amy 연결 계정과 선택한 계정을 확인하세요.", account_missing:"계정 정보 없음",
};
const named = (map, key) => Object.hasOwn(map,key) ? map[key] : String(key);
const why = code => named(reasons,code);
function fmt(x) {
  if (x == null) return "—";
  if (typeof x === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(x)) return x.slice(0,16).replace("T"," ")+(x.endsWith("Z") ? " UTC" : "");
  return named(labels,x);
}

function grid(caption, columns, rows) {
  const box = el("div",null,"answer-table"), table = el("table");
  if (caption) table.append(el("caption",caption));
  const head = el("thead"), header = el("tr"), body = el("tbody");
  for (const label of columns) {
    const th = el("th",label);
    th.scope = "col";
    header.append(th);
  }
  head.append(header);
  for (const values of rows) {
    const row = el("tr");
    row.append(...values.map(value => {
      const cell = el("td",typeof value === "object" ? null : value);
      if (value && typeof value === "object") cell.append(value);
      return cell;
    }));
    body.append(row);
  }
  table.append(head,body);
  box.append(table);
  return box;
}
function cell(x) {
  if (x === null || typeof x !== "object") {
    return typeof x === "string" && /^case_[0-9a-f]{16}$/.test(x) ? button(x,() => run(tools[5],x),"link") : fmt(x);
  }
  if (Object.hasOwn(x,"value") && Object.hasOwn(x,"reason")) return x.value ?? "미확인 · "+why(x.reason);
  if (!Array.isArray(x)) return grid("",["항목","내용"],Object.entries(x).map(([key,value]) => [fmt(key),cell(value)]));
  if (!x.length) return "없음";
  if (x.every(row => row && typeof row === "object")) return list(x);
  return x.map(fmt).join(", ");
}
function list(items) {
  const columns = [...new Set(items.flatMap(Object.keys))];
  return grid("",columns.map(fmt),items.map(item => columns.map(key => cell(item[key]))));
}
function para(strong, text) {
  const p = el("p");
  p.append(el("b",strong));
  if (text) p.append(el("span",text));
  return p;
}
// One inbox area. A null count always carries the reason it could not be read.
function area(key, part) {
  const name = fmt(key);
  if (part.state !== "ok") return [para(name+" 미확인"," · "+why(part.state))];
  const counts = Object.entries(part.counts ?? {}).filter(([,n]) => n).map(([state,n]) => fmt(state)+" "+n+"건").join(" · ");
  return [para(name+" "+part.count+"건",counts && " · "+counts),
    ...(part.items?.length ? [list(part.items)] : [el("p",key === "inquiries" ? "이 기간에 새 문의가 없습니다." : "대기 중인 업무가 없습니다.")])];
}

const number = new Intl.NumberFormat("ko-KR",{maximumFractionDigits:4});
const percent = new Intl.NumberFormat("ko-KR",{style:"percent",maximumFractionDigits:2});
const known = metric => Number.isFinite(metric?.value);
const amount = (metric, unit) => known(metric) ? (unit === "%" ? percent.format(metric.value) : number.format(metric.value)+unit) : "미확인";
const explained = (metric, unit) => amount(metric,unit)+(!known(metric) && metric?.reason ? " · "+why(metric.reason) : "");
function report(name, data) {
  const m = data.metrics;
  if (name === "amy_ads_review") {
    const {requested_dates,covered_dates,missing_date_reasons=[]} = data.coverage;
    const collected = new Set(covered_dates), facts = el("ul");
    for (const [label,metric,unit] of [["광고 문의",m.inquiries,"건"],["광고비",m.spend," "+m.spend.currency],
      ["전환",m.conversions,"건"],["전환율",m.conversion_rate,"%"]]) facts.append(el("li",label+" "+explained(metric,unit)));
    return [para(requested_dates.length+"일 중 "+collected.size+"일 수집 · 광고 문의 "+amount(m.inquiries,"건")),facts,
      grid("날짜별 수집 현황",["날짜","상태"],requested_dates.map(date => {
        const reason = missing_date_reasons.find(item => item.date === date)?.reason;
        return [date,collected.has(date) ? "수집 완료" : "미수집"+(reason ? " · "+(reason === "unknown" ? "사유 미확인" : why(reason)) : "")];
      }))];
  }
  if (name === "amy_weekly_brief") {
    return [para(data.period.days+"일간 신규 문의 "+amount(m.new_inquiries,"건")+" · 주문 "+amount(m.orders,"건")),
      grid("주간 집계 기준",["지표","집계","기준"],[["신규 문의",m.new_inquiries,"건"],["채팅",m.tm_chats,"건"],["주문",m.orders,"건"],
        ["방문자",m.visitors,"명"],["광고비",m.ad_spend," "+m.ad_spend.currency]].map(([label,metric,unit]) =>
        [label,amount(metric,unit),known(metric) ? metric.basis || "기간 합계" : metric.reason ? why(metric.reason) : "자료 부족"]))];
  }
  if (!data.stages?.length) {
    const states = {new:"아직 분석 결과가 없습니다.",running:"판매 흐름을 분석 중입니다.",failed:"분석에 실패했습니다."};
    return [el("p",states[data.state] ?? "표시할 판매 단계가 없습니다.")];
  }
  const people = stage => amount({value:stage.count},"명")+(stage.complete === false && stage.count != null ? " 이상" : "");
  const partial = data.state === "부분 결과" || data.stages.some(stage => stage.complete === false);
  return [para(data.stages.filter(stage => ["유입","주문서"].includes(stage.name)).map(stage => stage.name+" "+people(stage)).join(" · ")+
    (partial ? " · 부분 결과" : "")),
    grid("단계별 인원",["단계","인원","확인 상태"],data.stages.map(stage =>
      [stage.name,people(stage),stage.complete === false ? stage.reason || "미확인" : "확인 완료"]))];
}
function answer(name, data) {
  const box = el("div",null,"answer");
  if (name === "amy_morning_inbox" && data.inquiries && data.cases) box.append(...area("inquiries",data.inquiries),...area("cases",data.cases));
  else if (data.metrics || name === "amy_sales_funnel") box.append(...report(name,data));
  else if (name === "amy_read" && data.state) box.append(...area("cases",data));
  else if (data.case_id) {
    const {case_id,status,timeline=[],...facts} = data;
    box.append(para(case_id+" · "+fmt(status)),cell(facts),grid("진행 내역",["차례","단계","상태","시각"],
      timeline.flatMap(round => (round.steps?.length ? round.steps : [round]).map(step =>
        [round.sequence+(step.kind ? "-"+step.sequence : ""),step.kind ? fmt(step.kind) : "시작",fmt(step.status),fmt(step.at)]))));
  }
  else box.append(cell(data));
  return box;
}

let shortcut;
function mark() {
  const insights = !$("amy").hidden;
  shortcuts.forEach((_,i) => $("quick").children[i].setAttribute("aria-current",!insights && i === shortcut ? "page" : "false"));
  $("navInsights").setAttribute("aria-current",insights ? "page" : "false");
  $("chatTab").setAttribute("aria-pressed",String(!insights));
}
$("amy").addEventListener("amy-visibility",mark);
function leaveInsights() {
  if (!$("amy").hidden) window.dispatchEvent(new Event("amy-close"));
  window.closeDrawer?.();
}

// A turn made by this page: the request as typed, then its progress and answer.
function turn(label, text) {
  const node = el("article",null,"tool-card"), body = el("div");
  if (text) node.append(el("div",text,"user"));
  node.append(body);
  window.openView?.(label);
  log.append(node);
  return {node,body};
}
function dismiss() {
  confirmBox.hidden = true;
  confirmBox.replaceChildren();
  $("compose").hidden = false;
  for (const b of $("quick").children) b.disabled = false;
}
function preview([label,,sample], text) {
  if (!confirmBox.hidden || input.disabled) return;
  leaveInsights();
  const {body} = turn(label+" 초안",text);
  let state = "미리보기";
  function render() {
    const finished = state === "모의 완료", box = el("div",null,"answer");
    box.append(para(label+" · "+state,finished ? " · 실제 발송 없음" : ""));
    if (finished) box.append(el("pre",sample));
    body.replaceChildren(box);
    if (finished) {
      dismiss();
      input.focus();
      return;
    }
    $("compose").hidden = true;
    confirmBox.hidden = false;
    for (const b of $("quick").children) b.disabled = true;
    const next = button(state === "미리보기" ? "승인 요청" : state === "승인 대기" ? "최종 확인" : "보내기 ⌘⏎", () => {
      state = approvalStep(state);
      render();
    },"primary");
    confirmBox.replaceChildren(el("b",label+" · "+state),el("p",sample),el("small","모의 실행 · 실제 발송 없음"),
      button("다른 지시", () => {
        dismiss();
        body.replaceChildren(para(label+" · 취소됨"));
        input.value = text || label;
        input.dispatchEvent(new Event("input"));
        input.focus();
      }),next);
    next.focus?.();
    confirmBox.onkeydown = event => {
      // Focus moves to the next step, so a held Enter must never press it.
      if (event.key === "Enter" && event.repeat) event.preventDefault();
      else if (state === "최종 확인" && event.metaKey && event.key === "Enter") {
        event.preventDefault();
        next.click();
      }
    };
  }
  render();
  window.toEnd?.();
}

let active;
// Unbound shortcuts share the page scope. Saved chats have independent reads.
let reads = new WeakMap();
// Visible pending-work cards include in-flight reads and retry prompts, unlike the cache.
const pendingCards = new Map();
let refreshing, owner;
function row(label, value) {
  const node = el("div",null,"step");
  node.append(el("span",label),el("q",value));
  return node;
}
async function run(tool, text = "", {asked = "", index, replaced, retryDetails} = {}) {
  if (!confirmBox.hidden || input.disabled && account.value) return;
  const [name] = tool, args = parameters(name,text);
  const title = shortcuts[tools.indexOf(tool)]?.[0] ?? tool[1];
  leaveInsights();
  if (name === "amy_case_review" && !args.case_id) {
    input.value = "케이스 검토 ";
    input.focus();
    $("notice").textContent = "case_로 시작하는 케이스 번호를 입력하거나 대기 업무에서 선택하세요.";
    return;
  }
  const store = account.value;
  if (!store) {
    $("notice").textContent = "먼저 셀러 계정을 선택하세요.";
    window.openAccount?.();
    return;
  }
  $("notice").textContent = "";
  if (owner !== store) {
    reads = new WeakMap();
    owner = store;
  }
  const scope = window.readScope ?? log;
  if (!reads.has(scope)) reads.set(scope,new Map());
  const results = reads.get(scope);
  if (index != null) {
    active?.abort();
    window.startView?.();
    reset();
    shortcut = index;
    mark();
  }
  const period = args.start ? args.start+" — "+args.end+" · 미국 태평양 시각" : "저장된 자료";
  const saved = index != null && results.get(name);
  if (saved && saved.period === period) {
    window.openView?.(title);
    log.append(saved.node,...(saved.details?.values() ?? []));
    if (saved.details) {
      pendingCards.set(name,saved.node);
      for (const [id,detail] of saved.details) pendingCards.set(id,detail);
    }
    window.toEnd?.();
    log.scrollTop = 0;
    return;
  }
  const list = refreshing ?? results.get("amy_read");
  const isDetail = name === "amy_case_review";
  if (isDetail) list?.details?.delete(args.case_id);
  else results.delete(name);
  const controller = active = new AbortController();
  const {node,body} = turn(title,asked);
  replaced?.replaceWith(node);
  // Detach superseded cards before awaiting fetch. Late replies fail the isConnected check.
  if (name === "amy_read") {
    for (const card of pendingCards.values()) card.remove();
    pendingCards.clear();
    pendingCards.set(name,node);
  } else if (isDetail) {
    pendingCards.get(args.case_id)?.remove();
    pendingCards.set(args.case_id,node);
  }
  const steps = el("details",null,"steps run"), summary = el("summary"), state = el("span",title+" 조회 중…");
  const panel = el("div",null,"pn"), detail = el("details"), line = el("summary"), verb = el("span","자료 조회 중"), raw = el("pre");
  line.append(verb,el("q",name),icon("next","s12"));
  detail.append(line,raw);
  summary.append(state,icon("next","s12"));
  panel.append(row("셀러 계정",store),row("조회 범위",period),detail);
  steps.append(summary,panel);
  steps.open = true;
  const stop = button("조회 중지",() => controller.abort(),"pb halt");
  body.append(steps,stop);
  window.toEnd?.();
  const retry = (label = "다시 시도", details) => {
    const b = button(null,() => { if (!confirmBox.hidden || input.disabled) return; run(tool,text,{asked,replaced:node,retryDetails:details}); },"pb retry");
    b.append(icon("redo","s16"),el("span",label));
    return b;
  };
  const meta = el("div",null,"meta");
  const entry = {node,period};
  if (name === "amy_read") {
    // Stage details during refresh without making an unfinished list restorable.
    entry.details = new Map(retryDetails ?? (replaced && replaced === list?.node && list.period === period ? list.details : []));
    refreshing = entry;
  }
  try {
    const response = await fetch("/codex/amy-tool",{signal:controller.signal,method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({account:store,name,args})});
    const result = response.ok ? await response.json() : {reason:response.status === 403 ? "account_mismatch" : "query_failed"};
    if (store !== account.value || !node.isConnected) return;
    if (controller.signal.aborted) throw controller.signal.reason;
    if (!result.success) throw new Error(result.reason);
    const data = result.data, shown = answer(name,data);
    state.textContent = title+" 조회함";
    verb.textContent = "자료 조회함";
    raw.textContent = JSON.stringify(data,null,2);
    steps.open = false;
    if (window.copyButton) meta.append(window.copyButton(() => shown.innerText));
    if (data.inquiries && data.cases && [data.inquiries,data.cases].some(part => part.state !== "ok")) meta.append(retry());
    else meta.append(retry("다시 조회"));
    meta.append(el("time",new Date().toLocaleTimeString("ko-KR",{timeStyle:"short"})+" 조회"));
    body.append(shown,meta);
    if (name === "amy_read") {
      entry.ids = new Set(data.items?.map(item => item.case_id));
      // A detail opened during this request may already be visible or still loading.
      for (const [id,card] of pendingCards) {
        if (id === name || entry.ids.has(id)) continue;
        card.remove();
        pendingCards.delete(id);
      }
      for (const [id,detail] of entry.details) {
        if (!entry.ids.has(id)) {
          entry.details.delete(id);
          continue;
        }
        pendingCards.set(id,detail);
        if (!detail.isConnected) log.append(detail);
      }
    }
    if (isDetail) {
      if (list?.period === period && (list === refreshing || list.ids?.has(args.case_id))) list.details.set(args.case_id,node);
    } else {
      results.set(name,entry);
    }
  } catch (error) {
    if (store !== account.value || !node.isConnected) return;
    const stopped = controller.signal.aborted, reason = Object.hasOwn(reasons,error.message) ? why(error.message) : "";
    state.textContent = title+(stopped ? " 조회 중지함" : " 조회 실패");
    verb.textContent = "자료 조회";
    line.append(el("span",stopped ? "중지" : "실패","bad"));
    raw.textContent = stopped ? "사용자가 중지했습니다." : reason || "연결 또는 설정 문제";
    // Only this card's retry can carry successful details across a failed list.
    // Discard inherited results from the last successful list, not new reads.
    if (entry.details && !retryDetails) {
      for (const [id,detail] of entry.details) {
        if (!detail.isConnected) entry.details.delete(id);
      }
    }
    meta.append(retry("다시 시도",entry.details));
    body.append(el("div",stopped ? "조회를 중지했습니다. 받은 결과는 없습니다." :
      "조회하지 못했습니다. "+(reason || "연결과 설정을 확인하세요."),stopped ? "answer" : "answer error"),meta);
  } finally {
    if (refreshing === entry) refreshing = undefined;
    steps.className = "steps";
    stop.remove();
    if (active === controller) active = undefined;
  }
  // Start a long answer at its heading instead of its last row.
  log.scrollTop = Math.min(log.scrollHeight-log.clientHeight,node.offsetTop);
}

shortcuts.forEach(([label,name],index) => {
  const b = button(null,() => run(tools[index],"",{index}),"row");
  b.append(icon(name),el("span",label));
  $("quick").append(b);
});
for (const draft of drafts) {
  const b = button(null,() => preview(draft),"mi");
  b.setAttribute("role","menuitem");
  b.append(icon("rfq"),el("span",draft[0]));
  $("drafts").append(b);
}
input.form.addEventListener("submit", event => {
  const text = input.value.trim(), item = intent(text);
  if (!text || input.disabled) return;
  shortcut = undefined;
  mark();
  if (!item) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  input.value = "";
  input.dispatchEvent(new Event("input"));
  if (drafts.includes(item)) preview(item,text);
  else run(item,text,{asked:text});
},true);
$("chatTab").onclick = leaveInsights;
$("navInsights").onclick = () => {
  window.closeDrawer?.();
  if ($("amy").hidden) $("analysisTab").click();
};
$("analysisTab").addEventListener("click",() => window.closeDrawer?.());
function reset() {
  refreshing = undefined;
  active?.abort();
  pendingCards.clear();
  shortcut = undefined;
  mark();
  dismiss();
  log.querySelectorAll(".tool-card").forEach(node => node.remove());
}
window.clearPendingReads = () => {
  const hadList = pendingCards.has("amy_read");
  for (const card of pendingCards.values()) card.remove();
  pendingCards.clear();
  refreshing = undefined;
  if (!hadList) return;
  // Keep the shortcut available without carrying over the old card or its retry closure.
  const action = el("div",null,"tool-card");
  const retry = button("대기 업무 다시 조회",() => run(tools[1],"",{replaced:action}),"pb retry");
  action.append(retry);
  log.append(action);
  pendingCards.set("amy_read",action);
};
account.addEventListener("change",() => { reads = new WeakMap(); reset(); });
$("recent").addEventListener("thread-change",reset);
$("fresh").addEventListener("click",reset);
mark();
