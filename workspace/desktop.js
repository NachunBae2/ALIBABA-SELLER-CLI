import { tools, drafts, intent, parameters, approvalStep } from "./desktop-tools.js";

const $ = id => document.getElementById(id);
const work = $("work"), log = $("log"), account = $("account"), input = $("question");
function el(tag, text, cls) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (cls) node.className = cls;
  return node;
}
function button(label, fn) {
  const b = el("button", label);
  b.type = "button";
  b.onclick = fn;
  return b;
}
let workTool;
function syncQuick() {
  const active = $("amy").hidden ? workTool : null;
  tools.forEach(([name],i) => {
    $("quick").children[i].setAttribute("aria-pressed",String(name === active));
  });
}
let pendingResult;
function showWhenVisible(seq, show) {
  if (seq !== version) return;
  if ($("amy").hidden) show();
  else pendingResult = show;
}
$("amy").addEventListener("amy-visibility",()=>{
  if ($("amy").hidden && pendingResult) {
    const show = pendingResult;
    pendingResult = null;
    show();
  }
  syncQuick();
});
function openWork(title, subtitle, name) {
  pendingResult = null;
  workTool = name;
  if (!$("amy").hidden) window.dispatchEvent(new Event("amy-close"));
  syncQuick();
  work.replaceChildren(el("h1", title), el("p", subtitle));
  work.scrollTop = 0;
}
function home() {
  openWork("오늘의 업무", "확인이 필요한 작업과 자주 하는 업무를 모았습니다. 조회 결과는 이곳에 표시됩니다.");
  const pending = el("section", null, "today-card");
  pending.append(el("h2", "확인이 필요한 작업"), el("p", "지금 확인할 작업이 없습니다."));
  const actions = el("div", null, "empty-actions");
  const newTask = button("새 작업", () => { window.setMobileView?.("amy"); input.focus(); });
  const catalogJump = button("업무 카탈로그", () => list.scrollIntoView?.({block: "start"}));
  actions.append(newTask, catalogJump);
  pending.append(actions);
  const list = el("div", null, "catalog");
  const descriptions = ["신규 문의와 답변 상태", "확인이 필요한 케이스", "최근 7일 핵심 지표",
    "광고비와 문의 전환", "단계별 인원과 전환율", "케이스별 진행 내역"];
  work.append(pending, el("h2", "자주 하는 업무"));
  tools.forEach((tool, i) => {
    const b = button("", () => run(tool));
    b.append(el("span", String(i+1).padStart(2,"0")), el("b",tool[1]), el("small",descriptions[i]), el("i","↗"));
    list.append(b);
  });
  work.append(list, el("h2", "최근 결과"), el("p", "업무를 실행하면 최근 결과가 이곳에 표시됩니다."));
}
const labels = {
  inquiries:"신규 문의", cases:"대기 업무", metrics:"핵심 지표", stages:"판매 단계", items:"목록",
  count:"건수", counts:"상태별 건수", state:"조회 상태", status:"상태", next_action:"다음 작업",
  case_id:"케이스", inquiry_id:"문의 번호", created_us_pacific:"접수 시각 (미국 태평양)",
  reply_status:"답변", read_status:"읽음", last_message_at:"마지막 메시지", current_stage:"현재 단계",
  unanswered:"미답변", answered:"답변 완료", read:"읽음", unread:"안 읽음", ok:"조회 완료",
  unknown:"미확인", waiting:"대기", needs_review:"검토 필요", failed:"실패", query_failed:"조회 실패",
  no_data:"자료 없음", configuration_missing:"설정 필요", permission_denied:"접근 권한 없음",
};
const fmt = x => x == null ? "—" : Object.hasOwn(labels,x) ? labels[x] : String(x);
function display(data) {
  if (data === null || typeof data !== "object") return el("span",fmt(data));
  if (Array.isArray(data) && !data.length) return el("p","표시할 항목 없음");
  const list = Array.isArray(data) && data.every(row => row && typeof row === "object");
  const box = el("div", null, "result-table"), table = el("table");
  const cols = list ? [...new Set(data.flatMap(Object.keys))] : [];
  if (list) {
    const head = table.createTHead().insertRow();
    for (const col of cols) head.append(el("th",fmt(col)));
  }
  const body = table.createTBody();
  for (const [key,value] of Object.entries(data)) {
    const row = body.insertRow();
    if (!list) row.append(el("th",fmt(key)));
    for (const x of list ? cols.map(col => value[col]) : [value]) {
      const cell = row.insertCell();
      if (typeof x === "string" && /^case_[0-9a-f]{16}$/.test(x)) cell.append(button(x,()=>run(tools[5],x)));
      else cell.append(display(x));
    }
  }
  box.append(table);
  return box;
}
const number = new Intl.NumberFormat("ko-KR",{maximumFractionDigits:4});
const percent = new Intl.NumberFormat("ko-KR",{style:"percent",maximumFractionDigits:2});
function amount(value, unit) {
  return Number.isFinite(value) ? number.format(value)+unit : "미확인";
}
function report(name, data) {
  const section = el("section",null,"brief");
  const m = data.metrics;
  let conclusion, cards, caption, columns, rows;
  if (name === "amy_ads_review") {
    const {requested_dates,covered_dates,missing_date_reasons=[]} = data.coverage;
    const collected = new Set(covered_dates);
    const inquiries = amount(m.inquiries.value,"건");
    conclusion = requested_dates.length+"일 중 "+collected.size+"일 수집 · 광고 문의 "+inquiries;
    cards = [["광고 문의",inquiries],["광고비",amount(m.spend.value," "+m.spend.currency)],
      ["전환",amount(m.conversions.value,"건")],["전환율",Number.isFinite(m.conversion_rate.value) ? percent.format(m.conversion_rate.value) : "미확인"]];
    caption = "날짜별 수집 현황";
    columns = ["날짜","상태"];
    rows = requested_dates.map(date => {
      const reason = missing_date_reasons.find(item=>item.date===date)?.reason;
      return [date,collected.has(date) ? "수집 완료" : reason==="after_server_range" ? "미수집 · 집계 전" :
        reason==="no_raw_rows" ? "미수집 · 원본 없음" : "미수집"];
    });
  } else if (name === "amy_weekly_brief") {
    const inquiries = amount(m.new_inquiries.value,"건"), orders = amount(m.orders.value,"건");
    conclusion = data.period.days+"일간 신규 문의 "+inquiries+" · 주문 "+orders;
    cards = [["신규 문의",inquiries],["채팅",amount(m.tm_chats.value,"건")],["주문",orders],
      ["광고비",amount(m.ad_spend.value," "+m.ad_spend.currency)]];
    caption = "주간 집계 기준";
    columns = ["지표","집계","기준"];
    rows = [["방문자",amount(m.visitors.value,"명"),m.visitors.basis],
      ...cards.map(([label,value])=>[label,value,value==="미확인" ? "자료 부족" : "기간 합계"])];
  } else {
    if (!data.stages?.length) {
      const states = {new:"아직 분석 결과가 없습니다.",running:"판매 흐름을 분석 중입니다.",failed:"분석에 실패했습니다."};
      return el("p",states[data.state] ?? "표시할 판매 단계가 없습니다.");
    }
    const people = stage => amount(stage.count,"명")+(stage.complete===false && stage.count!=null ? " 이상" : "");
    cards = data.stages.filter(s=>["유입","대화 진전","주문서","샘플 판매"].includes(s.name)).map(s=>[s.name,people(s)]);
    conclusion = cards.filter(([label])=>label==="유입" || label==="주문서").map(pair=>pair.join(" ")).join(" · ");
    if (data.state==="부분 결과" || data.stages.some(s=>s.complete===false)) conclusion += " · 부분 결과";
    caption = "단계별 인원";
    columns = ["단계","인원","확인 상태"];
    rows = data.stages.map(s=>[s.name,people(s),s.complete===false ? s.reason || "미확인" : "확인 완료"]);
  }
  const metrics = el("dl");
  for (const [label,value] of cards) {
    const item = el("div");
    item.append(el("dt",label),el("dd",value));
    metrics.append(item);
  }
  const box = el("div",null,"result-table"), table = el("table");
  table.append(el("caption",caption));
  const head = el("thead"), header = el("tr"), body = el("tbody");
  for (const label of columns) {
    const th = el("th",label);
    th.scope = "col";
    header.append(th);
  }
  head.append(header);
  for (const [label,...values] of rows) {
    const row = el("tr"), key = el("th",label);
    key.scope = "row";
    row.append(key,...values.map(value=>el("td",value)));
    body.append(row);
  }
  table.append(head,body);
  box.append(table);
  const details = el("details");
  details.append(el("summary","자세히"),el("pre",JSON.stringify(data,null,2)));
  section.append(el("h2",conclusion),metrics,box,details);
  return section;
}
function card(title) {
  $("logo")?.remove();
  const node = el("div",null,"tool-card");
  node.append(el("b",title));
  log.append(node);
  log.scrollTop = log.scrollHeight;
  return node;
}
const confirmBox = $("confirm");
function dismiss() {
  confirmBox.hidden = true;
  confirmBox.replaceChildren();
  $("compose").hidden = false;
  $("quick").hidden = $("drafts").hidden = false;
}
function preview([label,,sample], text) {
  if (!confirmBox.hidden || input.disabled) return;
  const node = card(label+" · 미리보기");
  node.append(el("p",sample));
  let state = "미리보기";
  function render() {
    if (state === "모의 완료") {
      node.replaceChildren(el("b",label+" · 모의 완료"), el("p","실제 발송 없음"));
      dismiss();
      return;
    }
    $("compose").hidden = $("quick").hidden = $("drafts").hidden = true;
    confirmBox.hidden = false;
    confirmBox.replaceChildren(el("b", label+" · "+state), el("p",sample),
      el("small","모의 실행 · 실제 발송 없음"));
    const next = button(state === "미리보기" ? "승인 요청" : state === "승인 대기" ? "최종 확인" : "보내기 ⌘⏎", () => {
      state = approvalStep(state);
      render();
    });
    next.className = "primary";
    confirmBox.append(next, button("다른 지시", () => {
      dismiss();
      node.replaceChildren(el("b",label+" · 취소됨"));
      input.value = text || label;
      input.dispatchEvent(new Event("input"));
      input.focus();
    }));
    next.focus?.();
    confirmBox.onkeydown = event => {
      if (state === "최종 확인" && event.metaKey && event.key === "Enter" && !event.repeat) {
        event.preventDefault();
        next.click();
      }
    };
  }
  render();
}
let version = 0;
async function run([name, title], text = "") {
  if (!confirmBox.hidden || input.disabled) return;
  const args = parameters(name,text);
  if (name === "amy_case_review" && !args.case_id) {
    input.value = "케이스 검토 ";
    input.focus();
    $("notice").textContent = "case_로 시작하는 케이스 번호를 입력하거나 대기 업무에서 선택하세요.";
    return;
  }
  const store = account.value;
  if (!store) {
    $("notice").textContent = "먼저 셀러 계정을 선택하세요.";
    account.focus();
    return;
  }
  $("notice").textContent = "";
  const seq = ++version;
  const period = args.start ? args.start+" — "+args.end+" · 미국 태평양 시각" : "저장된 자료";
  const node = card(title);
  const status = el("p","계정 확인 → 조회 중…");
  const controller = new AbortController();
  const stop = button("정지", () => controller.abort());
  node.append(status,stop);
  openWork(title,period,name);
  work.append(el("p","조회 중…"));
  try {
    const response = await fetch("/codex/amy-tool", {signal:controller.signal,method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({account:store,name,args})});
    const result = response.ok ? await response.json() : {reason:response.status === 403 ? "account_mismatch" : "query_failed"};
    if (store !== account.value || !node.isConnected) return;
    if (!result.success) throw new Error(result.reason);
    const data = result.data;
    const show = () => {
      if (account.value !== store) return;
      window.closeDrawer?.();
      version++;
      openWork(title,period,name);
      window.setMobileView?.("work");
      if (data.inquiries && data.cases) {
        for (const key of ["inquiries","cases"]) {
          const part = data[key];
          work.append(el("h2",fmt(key)+" · "+(part.state === "ok" ? part.count+"건" : fmt(part.state))));
          if (part.items) work.append(display(part.items));
        }
      } else if (["amy_ads_review","amy_weekly_brief","amy_sales_funnel"].includes(name)) {
        work.append(report(name,data));
      } else work.append(display(data));
    };
    if (data.inquiries && data.cases && [data.inquiries,data.cases].some(part => part.state !== "ok")) {
      node.append(button("다시 시도", () => run([name,title],text)));
    }
    status.textContent = data.inquiries && data.cases
      ? "문의함 · "+fmt(data.inquiries.state)+" / 대기 업무 · "+fmt(data.cases.state)
      : "조회 완료 · "+period;
    node.append(button("결과 보기",show));
    const entry = button(title,show);
    $("activity").children[0].after(entry);
    if ($("activity").children.length > 7) $("activity").lastChild.remove();
    showWhenVisible(seq,show);
  } catch (error) {
    if (store !== account.value || !node.isConnected) return;
    status.textContent = controller.signal.aborted ? "결과 수신 중지" : error.message === "account_mismatch" ? "Amy 연결 계정과 선택한 계정을 확인하세요." :
      Object.hasOwn(labels,error.message) ? fmt(error.message) : "조회하지 못했습니다. 연결과 설정을 확인하세요.";
    showWhenVisible(seq,()=>openWork(title,status.textContent,name));
    node.append(button("다시 시도", () => run([name,title],text)));
  } finally {
    stop.remove();
  }
  log.scrollTop = log.scrollHeight;
}
for (const tool of tools) $("quick").append(button(tool[1],()=>run(tool)));
for (const draft of drafts) $("drafts").append(button(draft[0],()=>preview(draft)));
input.form.addEventListener("submit", e => {
  const text = input.value.trim(), item = intent(text);
  if (!item || input.disabled) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  input.value = "";
  input.dispatchEvent(new Event("input"));
  log.append(el("div",text,"user quick-question"));
  if (drafts.includes(item)) preview(item,text);
  else run(item,text);
},true);
$("home").onclick = () => { version++; home(); window.closeDrawer?.(); window.setMobileView?.("work"); };
for (const [id, action] of [["navToday", () => { version++; home(); window.closeDrawer?.(); window.setMobileView?.("work"); }],
  ["navCatalog", () => { version++; home(); window.closeDrawer?.(); window.setMobileView?.("work"); work.querySelector?.(".catalog")?.scrollIntoView?.({block:"start"}); }],
  ["navInsights", () => { window.closeDrawer?.(); if ($("amy").hidden) $("analysisTab").click(); else window.setMobileView?.("insights"); }]]) {
  $(id)?.addEventListener?.("click", action);
}
function reset() {
  version++;
  dismiss();
  $("activity").replaceChildren(el("small","실행 기록"));
  log.querySelectorAll(".tool-card,.quick-question").forEach(node => node.remove());
  home();
}
account.addEventListener("change",reset);
$("recent").addEventListener("thread-change",reset);
$("fresh").addEventListener("click",reset);
home();
