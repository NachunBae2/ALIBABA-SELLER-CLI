export const unique=xs=>[...new Set(xs)];
export const byTime=(a,b)=>Date.parse(a.at)-Date.parse(b.at);
export const ratio=(x,y)=>{const q=Number.isFinite(x)&&Number.isFinite(y)&&y>0?x/y:null;return Number.isFinite(q)?q:null;};
const sum=(rows,key)=>rows.length&&rows.every(r=>Number.isFinite(r[key]))?
  rows.reduce((v,r)=>v+r[key],0):null;
export function finances(rows) {
  const orders=new Map(),unmatched=[],tx=new Map(),conflicts=new Set();
  for(const o of rows.filter(r=>r.kind==="orders").sort(byTime)){
    const id=String(o.order??o.id);
    if(!orders.has(id)) orders.set(id,{...o,id,transactions:[]});
    else if(o.buyer){
      const previous=orders.get(id);
      if(!previous.buyer&&!previous.conflict) previous.buyer=o.buyer;
      else if(previous.buyer!==o.buyer){previous.buyer=null;previous.conflict=true;}
    }
  }
  for(const t of rows.filter(r=>r.kind==="funds").sort((a,b)=>Date.parse(a.meta?.observedAt)-Date.parse(b.meta?.observedAt))){
    const key=String(t.transaction??t.id);
    if(tx.has(key)&&String(tx.get(key).order)!==String(t.order)) conflicts.add(key);
    tx.set(key,t);
  }
  for(const [key,t] of tx) {
    const order=orders.get(String(t.order));
    if(conflicts.has(key)||!order?.buyer||!t.currency||!Number.isSafeInteger(t.minor)||t.minor<0||
      !["payment","receipt","subsidy","refund","settlement","fee"].includes(t.type)||
      t.buyer && t.buyer!==order.buyer||t.provisional||t.meta?.provisional||t.success===false){
      unmatched.push(t.ref);continue;
    }
    order.transactions.push(t);
  }
  for(const o of orders.values()){
    if(!o.buyer)unmatched.push(o.ref);
    const ts=o.transactions;
    const currencies=unique([o.currency,...ts.map(t=>t.currency)].filter(Boolean));
    if(currencies.length!==1){unmatched.push(...ts.map(t=>t.ref));o.transactions=[];continue;}
    o.currency=currencies[0];
    const of=k=>ts.filter(t=>t.type===k).sort(byTime);
    const amount=k=>sum(of(k),"minor");
    o.paid=amount("payment");
    const receipt=amount("receipt"),subsidy=amount("subsidy");
    o.received=receipt==null?(o.paid==null?null:o.paid+(subsidy??0)):
      receipt+(of("receipt").every(t=>t.includesSupport===false)?subsidy??0:0);
    o.balance=o.received==null?null:o.received-(amount("refund")??0);
    o.settled=amount("settlement");
    const first=of("payment")[0]??of("receipt")[0];
    o.paidAt=first?.at;
    o.paidZone=first?.zone;
    o.purchase=!!o.buyer&&o.balance>0;
  }
  const purchases=[...orders.values()].filter(o=>o.purchase);
  const buyers=unique(purchases.map(o=>o.buyer));
  return {orders:[...orders.values()],buyers,repeat:buyers.filter(b=>purchases.filter(o=>o.buyer===b).length>1),unmatched};
}

export function responses(messages,delayMinutes=1440){
  const samples=[],pending=[],autos=[];
  for(const group of Object.values(Object.groupBy(messages.filter(m=>m.kind==="messages"&&m.buyer&&!m.cidConflict&&
    m.format==="text"&&Number.isFinite(Date.parse(m.at))),m=>JSON.stringify([m.buyer,m.cid])))){
    let open;
    for(const m of group.sort(byTime)){
      if(m.auto){autos.push(m.ref);continue;}
      if(m.role==="buyer" && m.question!==false){
        open??={start:m.at,questions:[],topics:[]};
        open.questions.push(m.ref);
        open.topics=unique([...open.topics,...m.topics??[]]);
      }else if(open&&m.role==="seller"){
        samples.push({...open,reply:m.ref,minutes:(Date.parse(m.at)-Date.parse(open.start))/60000,
          answered:open.topics.filter(k=>m.topics?.includes(k)),missing:open.topics.filter(k=>!m.topics?.includes(k))});
        open=null;
      }
    }
    if(open)pending.push(open);
  }
  samples.sort((a,b)=>a.minutes-b.minutes);
  const n=samples.length;
  return {samples,pending,autos,delayed:samples.filter(x=>x.minutes>delayMinutes).length,
    median:n?(samples[Math.floor(n/2)].minutes+samples[Math.floor((n-1)/2)].minutes)/2:null};
}
export const channels=["스토어","자연 검색","AI 광고","브랜드 광고","수동 광고"];
export function reportHour(at,zone){
  if(!zone||!at||!/(Z|[+-]\d\d:\d\d)$/.test(at))return null;
  try{
    // Check the source date in isolation so a valid offset may still cross midnight.
    const date=at.slice(0,10);
    if(new Date(date+"T00:00:00Z").toISOString().slice(0,10)!==date)return null;
    return new Intl.DateTimeFormat("ko-KR",{timeZone:zone,weekday:"short",hour:"2-digit",hourCycle:"h23"}).format(new Date(at));
  }catch{return null;}
}
export function marketingEvents(rows){
  const facts=rows.filter(r=>["traffic","ads"].includes(r.kind)&&!r.summary);
  const owners=new Map();
  for(const r of facts) for(const a of r.actions??[]){
    if(!a.event)continue;
    const key=JSON.stringify([a.type,a.event]);
    const prev=owners.get(key);
    if(!owners.has(key))owners.set(key,{...a,ref:r.ref});
    else if(prev?.buyer!==a.buyer) owners.set(key,null);
  }
  const actions=[...owners.values()].filter(Boolean);
  return {facts,actions};
}
export function marketing(rows,qualified=[],buyers=[],assessed=null){
  const {facts,actions}=marketingEvents(rows);
  const byFact=Object.groupBy(actions,e=>e.ref);
  function totals(group){
    const events=group.flatMap(r=>byFact[r.ref]??[]);
    const linked=events.filter(e=>e.buyer);
    const people=unique(linked.map(a=>a.buyer));
    const count=type=>events.filter(e=>e.type===type).length;
    const ids=type=>unique(linked.filter(e=>e.type===type).map(e=>e.buyer));
    const measured=group.length>0&&group.every(r=>Array.isArray(r.actions));
    const cost=group[0]?.currency?sum(group,"costMinor"):null;
    const clicks=sum(group,"clicks"),impressions=sum(group,"impressions");
    const q=assessed&&!people.some(b=>assessed.includes(b))?null:people.filter(b=>qualified.includes(b)).length;
    const b=people.filter(b=>buyers.includes(b)).length;
    const unlinkedEvents=events.filter(e=>!e.buyer);
    const unlinkedPeople=measured&&unlinkedEvents.every(e=>e.anonymousPerson)
      ?unique(unlinkedEvents.map(e=>e.anonymousPerson)).length:null;
    const linkedCost=sum(group.filter(r=>byFact[r.ref]?.some(e=>e.buyer)),"costMinor");
    const partialRank=group.some(r=>r.keyword&&r.meta?.page===1&&!r.completeRank);
    return {cost,clicks,impressions,visits:sum(group,"visits"),dailyVisitors:sum(group,"visitors"),partialRank,
      ctr:ratio(clicks,impressions),cpc:ratio(cost,clicks),cpi:ratio(cost,ids("inquiry").length),
      inquiries:measured?count("inquiry"):sum(group,"inquiries"),chats:measured?count("chat"):sum(group,"chats"),
      inquirers:ids("inquiry").length||(measured&&!count("inquiry")?0:null),
      chatters:ids("chat").length||(measured&&!count("chat")?0:null),
      people:people.length||(measured&&group.every(r=>r.actions.length===0)?0:null),
      qualified:people.length?q:null,purchases:people.length?b:null,
      linked:ratio(linked.length,events.length),unlinkedPeople,unlinked:measured?events.length-linked.length:null,
      overlap:ids("chat").filter(x=>ids("inquiry").includes(x)).length,
      cpq:ratio(cost==null?null:linkedCost,q),cpp:ratio(cost==null?null:linkedCost,b),refs:group.map(r=>r.ref)};
  }
  const groups=Object.values(Object.groupBy(facts,r=>JSON.stringify([r.channel,r.currency,r.zone,r.level,r.meta?.from,r.meta?.to])));
  return groups.map(group=>{
    const {channel,currency,zone,meta,level}=group[0];
    return {channel,currency,zone,level,from:meta?.from,to:meta?.to,...totals(group),
      details:group.map(r=>({campaign:r.campaign,product:r.product,keyword:r.keyword,country:r.country,
        day:r.day,hour:reportHour(r.at,r.zone),reported:r.reported,source:r.meta?.source,...totals([r])}))};
  });
}

const definitions=[
 ["paid","고객 결제액","결제 성공액 합","지원 제외","결제일 확인"],
 ["received","지원 포함 수금","수금 합 또는 결제 + 지원","지원 중복 제외","지원 포함 여부 대조"],
 ["balance","환불 후 잔액","수금 − 확정 환불","신청 제외","과거 환불 재조회"],
 ["settled","판매자 정산","정산 거래 합","수수료 중복 차감 금지","전자명세 대조"],
 ["buyers","실구매자","양수 잔액 주문의 회원 수","전액 환불 제외","미대조 검토"],
 ["repeat","재구매자","양수 잔액 주문번호 2개 이상 회원 수","분할 결제 제외","중복 주문 확인"],
 ["ctr","클릭률","클릭 ÷ 노출","비율 평균 금지","소재 비교"],
 ["cpc","클릭 단가","비용 ÷ 클릭","통화 분리","입찰 검토"],
 ["cpi","문의자 단가","비용 ÷ 고유 문의자","채팅 합산 금지","연결률 확인"],
 ["linked","연결률","회원 연결 사건 ÷ 전체 사건","미연결 별도","귀속 확인"],
 ["cpq","유효 문의 단가","비용 ÷ 연결 유효 회원","부분 연결 주의","미판정 검토"],
 ["cpp","구매당 비용","비용 ÷ 연결 구매 회원","인과관계 미확인","환불 대조"],
 ["median","응대 시간","첫 질문 → 첫 담당자 답변 분 중앙값","자동응답·미답변 제외","가격·운임·납기 대조"]
];
export const catalog=definitions.map(([key,title,formula,caution,next],i)=>({key,title,formula,caution,next,
  source:i<6?"주문서 → 자금 원장":i<12?"스토어·광고 → 회원 연결":"메시지",
  scope:i<6?"거래번호 중복 제거 후 주문별 · 미대조 제외":i<12?"같은 기간·통화 · 분모 0과 미제공 제외":"회원·대화별 연속 질문 묶음"}));
