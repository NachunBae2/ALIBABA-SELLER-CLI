import {routeLabels,routeGroups,filterRoutes,menus,salesTabs,has,countries,monthlyCharts,screeningIdentity} from "./amy-view.js";

const $=id=>document.getElementById(id);
const root=$("amy"),tab=$("analysisTab"),account=$("account"),home=$("home");
let homeLabel=null;
function el(tag,cls,...children){
  const node=document.createElement(tag);
  if(cls)node.className=cls;
  node.append(...children.flat().filter(c=>c!=null));
  return node;
}
const div=(cls,...children)=>el("div",cls,...children);
const hint=(...children)=>el("small","",...children);
const h=(...children)=>el("h3","",...children);
function button(label,fn,cls=""){
  const b=el("button",cls,label);
  b.onclick=fn;
  return b;
}
function select(title,values,value,fn){
  const s=el("select");
  s.setAttribute("aria-label",title);
  for(const v of values)s.add(new Option(v,v));
  s.value=value;
  s.onchange=()=>fn(s.value);
  return el("label","",title,s);
}
const panel=(title,...children)=>el("section","sheet",h(title),...children);
const fold=(title,...children)=>el("details","",el("summary","",title),...children);
function stateCard({title,description,icon="!",tone="info",actions=[],alert=false}){
  const card=div("amy-state-card"+(tone==="error"?" is-error":""),el("span","amy-state-icon",icon),h(title),
    description?hint(description):null,actions.length?div("amy-state-actions",...actions):null);
  if(alert)card.setAttribute("role","alert");
  return card;
}
const fmt=x=>x==null||x===""?"—":typeof x==="number"?Number(x.toFixed(3)).toLocaleString("ko-KR"):String(x);
function table(headers,rows){
  const line=(cells,tag)=>el("tr","",cells.map(x=>el(tag,"",x instanceof Node?x:fmt(x))));
  const box=div("scroll",el("table","",el("thead","",line(headers,"th")),el("tbody","",rows.map(r=>line(r,"td")))));
  box.tabIndex=0;
  box.setAttribute("role","region");
  box.setAttribute("aria-label","가로로 스크롤 가능한 표 · "+headers.slice(0,3).join(" · "));
  return box;
}
const rate=(n,total)=>hint(total?" ("+Number((100*n/total).toFixed(1))+"%)":" (—)");
const dist=values=>Object.entries(Object.groupBy(values,x=>x??"미확인")).map(([k,v])=>k+" "+v.length).join(" · ");
const labels={rfqQuotes:"RFQ 견적 이력",inquiries:"문의·대화방",messages:"메시지",profiles:"회원 프로필",terms:"상담 조건",orders:"주문서",funds:"자금",shipping:"배송",traffic:"스토어",ads:"광고"};
let run,customers,customer,index=0,mode="confirmed",country="",shipping="전체",version=0;
let data,people,names,reviewById;
const post=async body=>{
  const response=await fetch("/codex/analysis",{method:"POST",headers:{"Content-Type":"application/json"},
    body:JSON.stringify({account:account.value,...body})});
  if(!response.ok)throw Error();
  return response.json();
};
function close(){
  version++;
  root.hidden=true;
  root.dispatchEvent(new Event("amy-visibility"));
  root.replaceChildren();
  $("title").hidden=false;
  tab.textContent="인사이트";
  tab.setAttribute("aria-pressed","false");
  if(home && homeLabel!=null){home.textContent=homeLabel;homeLabel=null;}
  root.setAttribute("aria-busy","false");
  window.setMobileView?.("work");
}
window.addEventListener("amy-close",close);
tab.onclick=()=>root.hidden?load():close();
account.addEventListener("amy-bound",()=>{if(!root.hidden)load();});
async function load(selected,refresh=false){
  const token=++version;
  if(home && homeLabel==null){homeLabel=home.textContent;home.textContent="인사이트";}
  root.hidden=false;
  root.dispatchEvent(new Event("amy-visibility"));
  $("title").hidden=true;
  tab.textContent="업무로";
  tab.setAttribute("aria-pressed","true");
  window.setMobileView?.("insights");
  root.setAttribute("aria-busy","true");
  root.replaceChildren(div("amy-loading",h(refresh?"비공개 자료 분석 중…":"분석 결과 조회 중…"),
    div("skeleton-row"),div("skeleton-row"),div("skeleton-row")));
  root.scrollTop=0;
  country="";shipping="전체";
  if(!account.value || account.amyBound!==account.value){
    const mismatch=Boolean(account.value);
    root.replaceChildren(stateCard({
      icon:"!", tone:mismatch?"error":"info",
      title:mismatch?"연결 계정을 확인하세요":"계정을 먼저 고르세요",
      description:mismatch?"선택한 계정이 Amy 연결 계정과 다릅니다. 상단에서 연결된 계정을 선택하세요.":"상단에서 셀러 계정을 선택하면 분석 결과를 불러옵니다.",
      actions:[button("계정 선택",()=>{if(account.disabled)return;account.focus?.();try{account.showPicker?.();}catch{}},"primary")]
    }));
    root.setAttribute("aria-busy","false");
    return;
  }
  try{
    const list=selected?customers:(await post({})).customers;
    if(token!==version)return;
    customers=list;
    customer=selected??list[0];
    if(!customer)throw Error();
    const completed=refresh?await post({customer,action:"refresh"}):null;
    if(token!==version)return;
    const snapshot=await post({customer,run:completed?.id});
    if(token!==version)return;
    run=snapshot;
    if(!run.confirmed){
      const failed=run.state==="failed", running=run.state==="running";
      const titles={new:"첫 분석을 실행하세요.",running:"분석 진행 중",failed:"연결 불가 · 작업 설정과 원본을 확인하세요."};
      const descriptions={new:"아직 분석 결과가 없습니다. 분석을 실행하면 결과를 여기에 표시합니다.",running:"판매 흐름과 바이어 신호를 분석하고 있습니다. 잠시 후 다시 조회해 주세요.",failed:"분석 작업 설정과 원본 데이터 연결을 확인한 뒤 다시 실행해 주세요."};
      const actions=running?[button("결과 다시 조회",()=>load(customer),"primary")]:failed?[button("다시 조회",()=>load(customer),"primary")]:run.state==="new"?[(()=>{const analyze=button("분석 실행",()=>load(customer,true),"primary");analyze.disabled=!run.canRefresh;return analyze;})()]:[];
      root.replaceChildren(controls(),stateCard({
        icon:"!", tone:failed?"error":"info", alert:failed,
        title:titles[run.state]??"분석 대기",
        description:descriptions[run.state]??"분석 결과를 기다리고 있습니다.",
        actions
      }));
    }else render();
    root.setAttribute("aria-busy","false");
  }catch{
    if(token===version){
      const title=refresh?"연결 불가 · 작업 설정과 원본을 확인하세요.":"계정 선택 또는 분석 결과 연결 필요";
      const description=refresh?"분석 작업 설정과 원본 데이터 연결을 확인한 뒤 다시 실행해 주세요.":"계정 연결과 네트워크를 확인한 뒤 다시 조회해 주세요.";
      const actions=[
        customers?.includes(selected)?select("고객사",customers,selected,load):null,
        refresh?button("분석 다시 실행",()=>load(selected,true),"primary"):button("다시 조회",()=>load(selected),"primary")
      ].filter(Boolean);
      root.replaceChildren(stateCard({icon:"!",tone:"error",alert:true,title,description,actions}));
      root.setAttribute("aria-busy","false");
    }
  }
}
function detail(group,title){
  const previous=document.activeElement;
  const box=el("dialog","",div("actions",h(title+" · "+group.length+"명"),button("닫기",()=>box.close())),
    group.map(m=>buyer(m,true)));
  box.onclose=()=>{box.remove();previous?.focus?.();};
  root.append(box);
  box.showModal();
}
function buyer(m,opened=false){
  const l=m.label;
  const identity=screeningIdentity(m);
  const row=reviewById.get(m.id);
  const summary=[identity.country,m.product,identity.level+" (조회 "+identity.date+")",m.purchase?"구매":"구매 미확인",l?.primary].filter(Boolean).join(" · ");
  const content=fold(m.id+"   /   "+summary,
    m.firstContact?routeEvidence(m.firstContact):null,
    m.signalMismatch?div("mismatch",el("b","",m.signalMismatch.kind),m.signalMismatch.reason,
      m.signalMismatch.ref?hint("근거 "+m.signalMismatch.ref.slice(0,12)):null):null,
    m.reviewHold?h(m.reviewHold):m.failureCode==="schema"?h("검토 필요 · 보류"):m.state==="미판정"?h("미판정 · 보류"):["실패","검토 필요"].includes(m.state) ? h("판정 실패 · 보류") : scoreBreakdown(row, m),
    m.reviewHold?div("retained",hint("남은 판정 근거 · "+(l?.signals?.join(" · ")||"선정 신호 없음")),
      table(["단계","근거 사건","판정","사유"],m.reviewEvidence.map(e=>[names[e.stage-1],e.ref.slice(0,12),e.verdict,e.reason]))):null,
    div("facts",[
      ["회원 국가 / 배송국",identity.country+" / "+fmt(m.shipping)],["첫 유입",m.first],["마지막 바이어 텍스트 KST",m.lastKST],
      ["공식 등급",identity.level+" · "+fmt(m.levelSource)+" · "+identity.date],
      ["언급 상호",m.stated?"기재 · 소속 미확정":"미확인"],["공식 사업정보",m.verified?"검증됨":"미확인"],
      ["판정",l?[l.primary,...l.secondary,l.verdict].filter(Boolean).join(" · "):[m.state,m.failureCode,m.schemaFields?.join(", "),"미확인"].filter(Boolean).join(" · ")],
      ["사업 근거",l?.evidence?.slice(0,12)],["검토 시점",m.reviewedAt],["요청",l?.request],["실제 답변",l?.reply],["결과",l?.summary],
      ["아쉬운 점",l?.gap],["다음 제안",l?.next],["우선 근거",row?.priority.join(" · ")],
      ["이탈",m.exit],["활동 조회일",m.activityAt],["활동 기간",m.period??"미확인 · 순위 제외"]
    ].map(([k,v])=>div("",hint(k),div("",fmt(v))))),
    m.activity?table(["상품 조회","유효 문의","답변 문의","로그인 일수","유효 RFQ"],[Object.values(m.activity)]):null,
    table(["근거 시각","단계","근거 사건","문장","판정","사유"],m.path.map(e=>[e.at,names[e.stage-1],e.ref.slice(0,12),e.sentence,e.verdict,e.reason])),
    m.terms.length?table(["조건 사건","시각","구분","수량","단위","금액","통화","검토"],
      m.terms.map(t=>[t.ref.slice(0,12),t.at,t.side,t.quantity,t.unit,t.minor,t.currency,t.reviewed?"완료":"대기"])):null,
    m.deliveries.length?table(["배송 사건","시각","상태"],m.deliveries.map(t=>[t.ref.slice(0,12),t.at,t.status])):null,
    m.orders.map(o=>div("",h("주문 "+o.ref.slice(0,12)+" · "+fmt(o.currency)+" 최소 단위"),
      table(["주문일","주문 당시 등급","주문액","결제일","결제액","수금","잔액","정산"],[[o.at+" "+fmt(o.zone),o.level,o.minor,
        fmt(o.paidAt)+" "+fmt(o.paidZone),o.paid,o.received,o.balance,o.settled]]),
      table(["거래 사건","시각","유형","금액"],o.events.map(e=>[e.ref.slice(0,12),e.at,e.type,e.minor])))));
  content.open=opened;
  return content;
}
function count(group,total,n,label){
  return button(div("",group.length,rate(group.length,total)),()=>detail(group,label??names[n-1]),"count");
}
const filterStage=(group,n)=>group.filter(m=>has(m,n));
function funnel(group){
  const groups=[["전체",group],["유효",group.filter(m=>m.qualified)],
    ...run.purposes.map(p=>[p,group.filter(m=>m.label?.primary===p)])];
  return table(["집단",...names],groups.map(([label,g])=>[label,...names.map((_,i)=>count(filterStage(g,i+1),g.length,i+1))]));
}
function svg(w,h){
  const node=document.createElementNS("http://www.w3.org/2000/svg","svg");
  node.setAttribute("viewBox","0 0 "+w+" "+h);
  return (tag,attrs,text)=>{
    if(!tag)return node;
    const item=document.createElementNS(node.namespaceURI,tag);
    for(const [k,v] of Object.entries(attrs))item.setAttribute(k,v);
    if(text!=null)item.textContent=text;
    node.append(item);
    return item;
  };
}
function sankey(){
  const draw=svg(1080,264),x=n=>60+(n-1)*136;
  const max=Math.max(1,...data.edges.map(e=>e.all));
  for(const e of data.edges){
    const a=x(e.from),forward=typeof e.to==="number";
    const b=forward?x(e.to):720+run.reasons.indexOf(e.to)*100;
    const y=forward?105:226;
    const mid=forward?105-26*(Math.abs(e.to-e.from)-1):204;
    const path=forward?`M${a},105 C${a},${mid} ${b},${mid} ${b},105`:
      `M${a},105 C${a},200 ${b},150 ${b},226`;
    for(const [value,stroke] of [[e.all,"#bcc5c6"],[e.qualified,"#07897c"]]){
      if(value)draw("path",{d:path,stroke,"stroke-width":Math.max(1,32*value/max),opacity:forward?.77:.42,fill:"none"});
    }
    if(forward)draw("text",{x:(a+b)/2,y:Math.max(14,(mid*3+y)/4-19),"text-anchor":"middle"},e.all+" / "+e.qualified);
  }
  names.forEach((name,i)=>{
    draw("rect",{x:x(i+1)-4,y:83,width:8,height:44,rx:3,fill:"currentColor"});
    draw("text",{x:x(i+1),y:149,"text-anchor":"middle"},name);
  });
  run.reasons.forEach((r,i)=>{
    draw("text",{x:720+i*100,y:245,"text-anchor":"middle"},r+" "+people.filter(m=>m.exit===r).length);
  });
  return div("scroll",draw());
}
function scoreBreakdown(row, member) {
  if (!row?.points || row.buyerMessageDays == null) return null;
  function evidenceLink(e) {
    const order = member.orders.find(o => o.ref === e.order);
    const event = order?.events.find(t => t.ref === e.ref);
    const info = div("event-info", e.at, div("", e.reason),
      order ? div("", "주문 " + order.ref.slice(0,12) + " · " + order.currency +
        " 최소 단위 · 거래액 " + fmt(event?.minor) + " · 환불 후 잔액 " + fmt(order.balance)) : null,
      e.sentence ? div("", "근거 문장 " + e.sentence) : null);
    info.hidden = true;
    const link = button(e.ref.slice(0,12), () => {
      info.hidden = !info.hidden;
      link.setAttribute("aria-expanded", String(!info.hidden));
    }, "event-link");
    link.setAttribute("aria-expanded", "false");
    return div("",link,info);
  }
  return div("breakdown", h("스크리닝 " + row.score + "점"),
    hint("바이어 직접 발신 " + row.buyerMessageDays + "일 · 마지막 발신일 " + (row.lastBuyerDate ?? "미확인") + " (KST)"),
    row.points.map(item => {
      const summary = item.title + "   " + item.earned + " / " + item.max + "점";
      if (!item.earned) return div("unscored", summary + " · 확정 근거 없음");
      return fold(summary + " · 근거 " + item.evidence.length + "건",
        table(["익명 사건","근거 시각","문장","근거","연결 주문"], item.evidence.map(e =>
          [evidenceLink(e), e.at, e.sentence, e.reason, e.order?.slice(0,12)])));
    }));
}

function screening() {
  const {status, warning, pending=[], distribution, candidates, top10, top} = data.reviews;
  function warningBanner(text) {
    const node = div("screen-alert",text);
    node.setAttribute("role","alert");
    return node;
  }
  if(run.droppedStageCount>0 && !run.signalMismatches)
    return panel("바이어 스크리닝",warningBanner("제외된 항목의 영향을 확인하려면 분석을 갱신하세요."));
  if (status==="연결 불가" || (!status && [...people,...(data.reviews.undated??[])].some(m=>["실패","검토 필요"].includes(m.state)))) {
    const section = panel("바이어 스크리닝", warningBanner(status ?? "판정 실패가 포함된 이전 결과입니다. 분석을 다시 실행하세요."));
    section.classList.add("screening");
    return section;
  }
  if (!distribution || candidates.some(c => c.buyerMessageDays == null)) return panel("바이어 스크리닝", "새 채점 기준을 적용하려면 분석을 다시 실행하세요.");
  const members = new Map([...people, ...(data.reviews.undated ?? [])].map(m => [m.id, m]));
  const histogram = div("histogram");
  const max = Math.max(1, ...distribution.map(d => d.count));
  for (const {score, count} of distribution) {
    const bar = el("progress");
    bar.max = max;
    bar.value = count;
    bar.setAttribute("aria-label", score + "점 " + count + "명");
    const block = div("score-bin", hint(score+"점"), bar, el("b","",count+"명"));
    histogram.append(button(block, () => detail(
      candidates.filter(c => c.score === score).map(c => members.get(c.id)), score+"점")));
  }
  function list(title, rule, rows, kind) {
    const box = div("screen-list " + kind, h(title), hint(rule));
    if (!rows.length) box.append(div("none", "해당 회원 없음"));
    rows.forEach((row, i) => {
      const m = members.get(row.id);
      const identity = screeningIdentity(m);
      const rank = kind === "ranking" ? String(i+1).padStart(2,"0") : row.purchase ? "구매" : "미주문";
      const content = div("screen-row",
        el("span","position",rank), el("span","nation",identity.country),
        el("span","alias",m.id), div("grade",identity.level,hint("조회 "+identity.date)),
        el("strong","score",row.score+"점"), el("span","arrow","›"));
      const open = button(content, () => detail([m], title + " · 채점 근거"));
      open.title = "채점 근거와 거래 기록 보기";
      box.append(open);
    });
    return box;
  }
  const holds = warning ? div("screen-holds",warningBanner(warning),
    hint("판정 대기 · 점수 분포와 두 선정 목록에서 제외했습니다."),
    pending.map(row=>{
      const m=members.get(row.id);
      const identity=screeningIdentity(m);
      return button(div("hold-row",el("strong","",row.rank),el("span","alias",row.id),
        el("span","",identity.country+" · "+identity.level+" ("+identity.date+")"),
        el("b","",row.reviewHold??[row.status,row.failureCode,m.schemaFields?.join(", ")].filter(Boolean).join(" · "))),()=>detail([m],"판정 대기"));
    })) : null;
  const mismatches=[...members.values()].filter(m=>m.signalMismatch);
  const section = panel("바이어 스크리닝 · "+(warning?"채점 완료 ":"")+candidates.length+"명",
    hint("유효 바이어와 환불 후 실구매자를 중복 없이 집계합니다. 점수별 인원 또는 회원을 선택해 근거를 확인하세요."),
    data.reviews.undated?.length ? div("",hint("최초 유입일 미확인 구매자 "+data.reviews.undated.length+"명 포함 · 월별 집계 제외")) : null,
    h("점수별 인원 분포"), histogram, holds,
    mismatches.length?button("신호-단계 불일치 "+mismatches.length+"명 · 근거 보기",
      ()=>detail(mismatches,"신호-단계 불일치"),"mismatch-link"):null,
    div("screen-lists",
      list("전체 점수 상위 10명", "점수 높은 순 · 동점은 바이어 직접 발신일 수가 많은 순 → 마지막 발신일이 최근인 순(KST) → 익명 ID순",top10,"ranking"),
      list("후속 검토 · 구매 5 + 미주문 5", "구매 후 재문의한 회원과 수량·시한이 구체적인 미주문 회원을 기존 우선순위로 각각 최대 5명 선정",top,"shortlist")),
    fold("전체 리뷰 후보", ...candidates.map(c => buyer(members.get(c.id)))));
  section.classList.add("screening");
  return section;
}

function monthly(group) {
  const charts = monthlyCharts(group, run.coverage, names, data.fundsKnown);
  const grid = div("months");
  for (const {title, qualified, columns, rows} of charts) {
    const chart = el("section", "month-chart " + (qualified ? "qualified" : "all"), el("h4", "", el("span", "", title)));
    for (const {name, cells} of rows) {
      const row = div("barrow", el("b", "", name));
      for (const {month, members, label, height, peak} of cells) {
        const bar = svg(48, 90);
        bar("rect", {x:10, y:87-height, width:28, height, rx:3});
        bar("text", {x:24, y:81-height, "text-anchor":"middle"}, label);
        const caption = [title, month, name].join(" · ");
        const b = button(bar(), () => detail(members, caption), peak ? "bar peak" : "bar");
        b.disabled = label === "—";
        b.setAttribute("aria-label", caption + (b.disabled ? " 미수집" : " " + label + "명"));
        row.append(b);
      }
      chart.append(row);
    }
    chart.append(div("month-axis", hint("첫 문의 월"), columns.map(({month, age}) =>
      div("", month.slice(2).replace("-", "."), age < run.days ? hint(age + "일") : null)
    )));
    grid.append(chart);
  }
  return panel("첫 문의 월별 성과",
    hint("전체 기간 도달 기준 · 행별 최댓값 강조 · 미수집 — · 최근 유입은 최소 관찰 일수 표시"),
    div("scroll", grid));
}
function sales(){
  const buyers=people.filter(m=>m.purchase);
  return [panel("단계별 도달",funnel(people),h("실제 이동 경로"),hint("전체 / 유효 · 이탈은 전체 인원 기준"),sankey(),
    hint("유효 기준   "+run.purposes.join(" · ")+" 중 근거가 있는 주목적")),
    monthly(people),
    screening(),
    data.fundsKnown?panel("구매자 등급별 후속 성과",table(["등급","구매","후속 반응","본 오더 논의","재결제"],Object.entries(Object.groupBy(buyers,m=>m.level))
      .map(([k,g])=>[k,g.length,...[7,8].map(n=>count(filterStage(g,n),g.length,n)),count(g.filter(m=>m.repeat),g.length,0,"재결제")])),
      hint("본 오더 성사 "+buyers.filter(m=>m.bulk).length+"명 · 재구매 "+buyers.filter(m=>m.repeat).length+"명")):panel("구매자 등급별 후속 성과","수금 원장 미확보"),
    panel("인사이트",table(["관찰 사실","해석과 한계","제안","다음 확인 지표"],data.insights)),metrics()];
}
function geography(){
  const g=people.filter(m=>shipping==="전체"||(m.shipping||"미상")===shipping);
  const subset=g.filter(m=>m.country===country);
  return [panel("회원 국가별 도달 · "+g.length+"명",
    select("배송국",["전체",...new Set(people.map(m=>m.shipping||"미상"))],shipping,v=>{shipping=v;country="";render();}),
    table(["회원 국가","유입","유효",...names.slice(3),"등급","품목","이탈 사유"],countries(g).map(([k,group])=>[
      button(k,()=>{country=k;render();},"count"),count(group,group.length,1),count(group.filter(m=>m.qualified),group.length,1,"유효"),
      ...[4,5,6,7,8].map(n=>count(filterStage(group,n),group.length,n)),dist(group.map(m=>m.level)),
      dist(group.map(m=>m.product)),dist(group.filter(m=>m.exit).map(m=>m.exit))]))),
    ...(country?[h(country),monthly(subset),panel("개별 리뷰",subset.filter(m=>m.qualified||m.purchase).map(m=>buyer(m)))]:[])];
}
function marketing(){
  function factLink(d){
    const ref=d.refs[0], ids=new Set(run.attribution?.[ref]?.map(l=>l.buyer));
    if(!ids.size)return ref.slice(0,12);
    const group=[...people,...data.reviews.undated].filter(m=>ids.has(m.id));
    return button(ref.slice(0,12),()=>detail(group,"귀속 근거 · "+ref.slice(0,12)),"event-link");
  }
  const columns=["노출","클릭","방문","일별 방문자 합","문의 건","채팅 건","문의자","채팅 인원","연결 인원","유효","구매","미연결 건","미연결 인원","비용","CTR","CPC","문의자 단가","연결률","유효 단가","구매 단가"];
  const values=a=>[a.impressions,a.clicks,a.visits,a.dailyVisitors,a.inquiries,a.chats,a.inquirers,a.chatters,a.people,a.qualified,a.purchases,a.unlinked,a.unlinkedPeople,a.cost,a.ctr,a.cpc,a.cpi,a.linked,a.cpq,a.cpp];
  const groups=routeGroups(data.routeBuyers,data.routeTotals);
  const routeRows=groups?Object.fromEntries(groups.map(g=>[g.route,g])):null;
  const funnelSummary=el("section","sheet",
    div("sheet-head",h("요약 수치"),el("span","mock-tag","모의 데이터")),
    hint("채널별 집계와 회원 연결 구간을 분리한 요약입니다. 카드 수치는 모의 데이터 기준입니다."),
    div("funnel-summary",["inquiry","message_guide","rfq"].map(route=>{
      const g=routeRows?.[route];
      const value=route==="rfq"&&!run.quotes?.collected?"미수집":g?fmt(g.buyers)+"명":"미확인";
      return div("funnel-card",hint(routeLabels[route]),el("b","",value));
    })));
  return [funnelSummary,
    hint("채널별 집계와 회원 연결 구간 분리 · 비용은 통화 최소 단위 · 방문자 일별 합은 기간 고유 인원과 다름"),
    ...run.channels.map(c=>{
      const groups=data.ads.filter(a=>a.channel===c);
      return panel(c,groups.length?groups.map(a=>div("",hint([a.from,a.to,a.currency,a.zone,a.level??"전체",a.partialRank?"부분 순위":""].map(fmt).join(" · ")),
        table(columns,[values(a)]),fold("캠페인 · 상품 · 검색어 · 국가 · 기간별 근거",table(["출처","사건","발생일","요일·시각","보고일","캠페인","상품","검색어","국가",...columns],
          a.details.map(d=>[d.source,factLink(d),d.day,d.hour,d.reported,d.campaign,d.product,d.keyword,d.country,...values(d)]))))):hint("— 미제공"));
    }),metrics()];
}
function metrics(){
  const r=run.response;
  return el("section","sheet",div("sheet-head",h("지표와 근거"),el("span","mock-tag","모의 데이터")),hint("금액은 통화 최소 단위 · 미대조 "+run.unmatched.length+"건"),
    run.catalog.map(c=>fold(c.title+"   "+Object.entries(data.values).filter(([k])=>k.split(" ").includes(c.key)).map(([k,v])=>k.replace(c.key,"")+" "+fmt(v)).join(" / "),
      div("",c.scope+" · "+c.formula),div("",c.source+" · "+c.caution+" · "+c.next),
      c.key==="median"?table(["첫 질문","질문 사건","답변 사건","분","답변","미해결"],r.samples.map(s=>[s.start,s.questions.map(k=>k.slice(0,8)).join(", "),s.reply.slice(0,8),s.minutes,s.answered.join(),s.missing.join()])):
        c.source.startsWith("주문")?button("거래 근거",()=>detail(people.filter(m=>m.orders.length),c.title)):
          div("",data.ads.map(a=>div("",a.channel+" · "+a.refs.map(k=>k.slice(0,8)).join(" → ")))))),
    run.responseKnown?hint("응대 표본 "+r.samples.length+" · 자동응답 "+r.autos.length+" · 미답변 "+r.pending.length+" · 지연 "+r.delayed):hint("메시지 미확보"),
    fold("이전 분석과 달라진 값",table(["지표","이전","현재","이유"],run.changes.filter(c=>c.mode===mode).map(c=>[c.key,c.before,c.after,c.reason]))));
}
function controls(){
  const refresh=button(run.confirmed?"분석 갱신":"분석 실행",()=>load(customer,true),"refresh");
  refresh.disabled=!run.canRefresh || run.state==="running";
  const showRefresh=run.confirmed || run.state!=="new";
  const choose=(label,next,active)=>{
    const b=button(label,()=>{index=next;render();root.scrollTop=0;},active?"chosen":"");
    b.setAttribute("aria-pressed",String(active));
    b.disabled=!run.confirmed;
    return b;
  };
  const nav=el("nav","primary-menu",choose(menus[0],0,index!==2),choose(menus[1],2,index===2));
  nav.setAttribute("aria-label","분석 메뉴");
  const tabs=index===2?null:div("tabs",salesTabs.map((name,i)=>choose(name,i,index===i)));
  return div("analysis-header",div("actions",nav,div("job-controls",select("고객사",customers,customer,load),showRefresh?refresh:null)),tabs);
}
const routeReasons={
  buyer_inquiry:"바이어 문의",buyer_message:"바이어 직접 발신",order:"주문",official_contact:"기타 공식 접점",
  visitor_auto_reception:"방문객 자동 응대",auto_outreach:"자동 안내 선발신",auto_flag_unknown:"자동 여부 미확인",
  auto_source_unknown:"자동 안내 출처 미확인",quote_match:"견적번호 일치",buyer_conflict:"견적 바이어 충돌",
  missing_proof:"견적 연결 근거 부족",missing_source:"출처 미확인",coverage_partial:"전 기간 수집 미완료",
  missing_timestamp:"시각 미확인",time_zone_unknown:"시간대 미확인",tie_routes:"동시 접점 경로 충돌"
};
const routeReason=code=>routeReasons[code]??"사유 미확인";
function routeEvidence(contact){
  const describe=e=>div("facts",hint([routeLabels[e.route],routeReason(e.reason),e.at,e.zone,e.zoneSource,
    e.source,e.ref,e.quoteId&&"견적 "+e.quoteId,e.inquiry&&"문의 "+e.inquiry,e.cid&&"대화 "+e.cid,
    e.linkRef,e.observedAt&&"관찰 "+e.observedAt].filter(Boolean).join(" · ")));
  return fold("최초 접점 근거",describe(contact),
    fold("후속 접촉 "+contact.laterContacts.length+"건",contact.laterContacts.map(describe)));
}
function routePanel(){
  const q=run.quotes,rows=data.routeBuyers;
  if(!rows||!q)return hint("RFQ 견적 이력 미수집 · 재분석 필요");
  const groups=routeGroups(rows,data.routeTotals);
  const summary=el("section","sheet",div("sheet-head",h("최초 유입 경로"),el("span","mock-tag","모의 데이터")));
  const result=(n,total)=>fmt(n)+" ("+(total?Number((100*n/total).toFixed(1))+"%":"—")+")";
  if(!groups)summary.append(h("합계 불일치"));
  else summary.append(table(["경로","고유 바이어","유효 (비율)","실구매 (비율)","유효 미판정"],groups.map(g=>
    g.route==="rfq"&&!q.collected?["RFQ","미수집",null,null,null]:
      [routeLabels[g.route],g.buyers,result(g.qualified,g.buyers),result(g.purchase,g.buyers),g.pending])));
  summary.append(hint("방문객 자동 응대 "+rows.filter(r=>r.route==="message_guide").length+"명 · 자동 안내 선발신 "+
    rows.filter(r=>r.route==="other"&&r.reason==="auto_outreach").length+"명"));
  const link=el("a","","My Quotes");
  link.href="https://mysourcing.alibaba.com/rfq/quotation/rfq_quotation_list_v2.htm";
  link.target="_blank";
  link.rel="noopener noreferrer";
  summary.append(h("RFQ 제출 이력"),div("actions",link,hint("Quotes Management에서 History 선택")));
  const balanced=months=>months.every(m=>m.gold+m.silver+m.unknown===m.total)&&
    months.reduce((n,m)=>n+m.total,0)===q.submitted;
  const monthsTable=months=>table(["월","Gold RFQs","Silver RFQs","등급 미확인","제출"],
    months.map(m=>[m.month,m.gold,m.silver,m.unknown,m.total]));
  if(!q.collected)summary.append(hint("RFQ 견적 이력 미수집"));
  else if(q.submitted!==q.linked+q.unlinked||!balanced(q.months)||!balanced(q.kstMonths))summary.append(h("합계 불일치"));
  else {
    summary.append(div("","제출 "+q.submitted+"건 · 연결 "+q.linked+"건 · 바이어 미연결 "+q.unlinked+
      "건 · 신규 발굴 "+rows.filter(r=>r.route==="rfq").length+"명"),
      div("","바이어 연결 없는 승인 "+q.unlinkedApproved+"건"));
    if(q.unlinked)summary.append(hint("미연결 제출이 있어 일부 바이어의 최초 접점이 더 앞설 수 있음"));
    summary.append(h("알리바바 표시 시각 기준"),monthsTable(q.months),fold("한국시간 기준",monthsTable(q.kstMonths)));
  }
  const list=div("");
  function show(label){
    const filtered=filterRoutes(rows,label);
    if(window.innerWidth<640){
      const cards=filtered.map(r=>{
        const card=fold(r.id+" · "+routeLabels[r.route],routeReason(r.reason),routeEvidence(r));
        card.className="route-card";
        return [card];
      });
      list.replaceChildren(table(["바이어 · 경로 및 근거"],cards));
    }else{
      list.replaceChildren(table(["바이어","경로","사유","상세"],filtered.map(r=>
        [r.id,routeLabels[r.route],routeReason(r.reason),routeEvidence(r)])));
    }
  }
  show("전체");
  summary.append(fold("바이어별 최초 접점",select("경로",["전체",...Object.values(routeLabels)],"전체",show),list));
  return summary;
}

function render(){
  data=run[mode];people=data.people;names=run.stageNames;
  reviewById=new Map(data.reviews.candidates.map(c=>[c.id,c]));
  const gaps=run.coverage.filter(p=>!["확보","실제 0"].includes(p.state));
  const periods=run.coverage.filter(p=>!gaps.includes(p));
  const start=periods.map(p=>p.from).sort()[0],end=periods.map(p=>p.to).sort().at(-1);
  const causes=Object.entries(run.failureCounts??{}).map(([code,n])=>code+" "+n+"명");
  const fields=Object.entries(run.schemaFieldCounts??{}).map(([field,n])=>field+" "+n+"명");
  root.replaceChildren(controls(),
    div("actions",hint(fmt(start)+" ~ "+fmt(end)+"  /  분석 "+run.now.slice(0,16).replace("T"," ")+" UTC · "+run.state),
      select("판정",["확정만","추정 포함"],mode==="confirmed"?"확정만":"추정 포함",v=>{mode=v==="확정만"?"confirmed":"inferred";render();})),
    ...(causes.length?[hint("판정 오류 · "+causes.join(" / "))]:[]),
    ...(fields.length?[hint("형식 검토 필요 · "+fields.join(" / "))]:[]),
    fold("누락 "+gaps.length+"구간   ·   "+["완료","미판정","검토 필요","실패"].filter(s=>s!=="검토 필요"||people.some(m=>m.state===s)).map(s=>s+" "+people.filter(m=>m.state===s).length+"명").join("  /  "),
      hint(run.rules+" · "+run.model+" · "+run.id.slice(0,12)),
      table(["자료","출처","시작","끝","페이지","행","조회 시점","상태"],run.coverage.map(p=>[labels[p.kind],p.source,p.from,p.to,p.page,p.count,p.observedAt,p.state]))),
    ...(index===0?[routePanel()]:[]),
    ...(index!==2&&!people.length&&!periods.some(p=>p.kind==="inquiries"&&p.state==="실제 0")?
      [panel("분석 대기","연결된 회원의 유입 근거가 없습니다."), index===0 && (reviewById.size || data.reviews.pending?.length) ? screening() : "", metrics()]:[sales,geography,marketing][index]()));
}
