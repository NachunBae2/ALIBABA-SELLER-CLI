import {firstRoutes} from "./routes.mjs";
import {reviews} from "./screening.mjs";
export {reviews};
import {current,coverage,hash} from "./ledger.mjs";
import {channels,catalog,finances,marketing,responses,unique} from "./metrics.mjs";
import {classify,paths,flows,purposes,stages,reasons} from "./funnel.mjs";

const reached=(m,n)=>m.path.some(e=>e.stage===n);
export function insights(ms,ads){
  const count=(group,n)=>group.filter(m=>reached(m,n)).length;
  const negotiation=ms.filter(m=>reached(m,4)&&!reached(m,5));
  const stalled=negotiation.filter(m=>m.path.at(-1).stage===4);
  const direct=ms.filter(m=>reached(m,5)&&!reached(m,4));
  const samples=ms.filter(m=>reached(m,6));
  const multiple=ms.filter(m=>m.orders.length>1);
  const known=ms.filter(m=>m.level!=="미확인");
  const measured=ads.filter(a=>a.linked!=null);
  return [
    [`협의 후 진전 미확인 ${stalled.length}명 · 협의 생략 주문 ${direct.length}명`,
      `협의 후 미주문 ${negotiation.length}명 중 관찰 기간과 직행을 구분`,stalled.length?"마지막 조건 검토":"직행 근거 확인","추가 진전 인원"],
    ...purposes.map(p=>{
      const g=ms.filter(m=>m.label?.primary===p&&reached(m,4));
      const mismatches=g.filter(m=>!reached(m,5)&&m.label.signals.includes("조건 불일치"));
      return [`${p} 협의 ${g.length}명 → 주문 ${count(g,5)}명`,`미주문 조건 불일치 ${mismatches.length}명 · 원인 단정 불가`,
        mismatches.length?"요청과 견적 재대조":"협의 근거 확보","목적별 주문 도달률"];
    }),
    [`샘플 ${samples.length}명 · 후속 ${count(samples,7)}명 · 본 오더 논의 ${count(samples,8)}명`,
      "후속 반응만으로 발주 확정 불가",samples.length?"수령 이후 의사 확인":"샘플 용도 확인","추가 결제"],
    [`복수 주문서 ${multiple.length}명 · 재구매 ${multiple.filter(m=>m.repeat).length}명`,
      "환불과 분할 결제에 영향",multiple.length?"잔액 대조":"주문번호 대조","양수 잔액 주문"],
    [`등급 확인 ${known.length}/${ms.length}명`,`미확인 ${ms.length-known.length}명은 별도 집단`,
      known.length<ms.length?"문의 목록 재대조":"조회 시점 비교","공식 등급 확보율"],
    [measured.length?`문의·채팅 중복 ${measured.reduce((n,a)=>n+a.overlap,0)}명·구간`:"광고 회원 연결 미확인",
      "연결된 구간만 비교 가능",measured.length?"경로별 교집합 검토":"회원 연결 확인","연결률"]
  ];
}

export async function analyze(db,options={}){
  const {now=new Date().toISOString(),judge,rules="v1",stageNames=stages,days=30}=options;
  const rows=current(db),finance=finances(rows);
  const {byBuyer,...quotes}=firstRoutes(db,rows);
  const contacts=new Map([...byBuyer].map(([buyer,event])=>[hash([db.scope,buyer]).slice(0,12),event]));
  const members=await classify(db,rows,finance,options);
  const ids=new Map(rows.filter(r=>r.buyer).map(r=>[hash([db.scope,r.buyer]).slice(0,12),r.buyer]));
  const conditions=new Map(members.flatMap(m=>m.label?.conditions??[]).map(c=>[c.ref,c.topics]));
  const response=responses(rows.map(r=>({...r,topics:r.topics??conditions.get(r.ref)})),options.delayMinutes);
  const responseKnown=coverage(db).some(p=>p.kind==="messages"&&["확보","실제 0"].includes(p.state));
  const previous=db.runs.at(-1);
  const gaps=coverage(db).filter(p=>!["확보","실제 0"].includes(p.state));
  const fingerprints=Object.fromEntries(rows.map(r=>[r.ref,hash([r.raw,r.meta.provisional])]));
  const changed=unique([...Object.keys(previous?.fingerprints??{}),...Object.keys(fingerprints)])
    .filter(k=>previous?.fingerprints[k]!==fingerprints[k]);
  const rawVersion=hash([fingerprints,coverage(db)]);
  const run={quotes,purposes,reasons,channels,now,rules,model:judge?.model??"미연결",rawVersion,stageNames,days,coverage:coverage(db),
    state:gaps.length||members.some(m=>m.state!=="완료")?"부분 결과":"완료",catalog,response,responseKnown,
    unmatched:finance.unmatched,changes:[],fingerprints};
  run.failureCounts={};
  for(const {failureCode} of members)if(failureCode)
    run.failureCounts[failureCode]=(run.failureCounts[failureCode]??0)+1;
  const counts=fields=>Object.fromEntries(Object.entries(Object.groupBy(fields,f=>f)).map(([name,items])=>[name,items.length]));
  run.schemaFieldCounts=counts(members.flatMap(m=>m.schemaFields??[]));
  run.schemaAttemptCounts=counts(members.flatMap(m=>m.schemaAttempts?.flat()??[]));
  // Count each buyer once, before making confirmed and inferred views.
  const diagnostics=members.flatMap(m=>m.stageAudit?.stageDiagnostics??[]);
  run.stageDiagnostics=Object.values(Object.groupBy(diagnostics,d=>d.type+":"+d.allowed))
    .map(group=>({...group[0],count:group.length}));
  run.droppedStageCount=members.reduce((n,m)=>n+(m.stageAudit?.droppedStageCount??0),0);
  run.signalMismatches=members.filter(m=>m.signalMismatch).map(m=>({id:m.id,...m.signalMismatch}));
  if(db.runId)db.snapshots=members;
  run.id=db.runId??hash([db.scope,now,rawVersion,rules,run.model,db.runs.length]);
  for(const mode of ["confirmed","inferred"]){
    const snapshots=paths(members,now,{inferred:mode==="inferred",days});
    // Keep the intake cohort and stage evidence independent from quote-only contacts.
    const byId=new Map(snapshots.map(m=>[m.id,m]));
    const routeBuyers=[...new Set([...byId.keys(),...contacts.keys()])].map(id=>{
      const m=byId.get(id);
      const firstContact=contacts.get(id)??{route:"unknown",reason:"missing_source",laterContacts:[]};
      if(m)m.firstContact=firstContact;
      return {id,...firstContact,qualified:m?.label?.qualified==null?null:m.qualified,purchase:!!m?.purchase};
    });
    const routeTotals={buyers:routeBuyers.length,qualified:snapshots.filter(m=>m.qualified).length,
      purchase:snapshots.filter(m=>m.purchase).length};
    const people=snapshots.filter(m=>m.first);
    const screening=reviews(snapshots);
    screening.undated=snapshots.filter(m=>!m.first);
    const ads=marketing(rows,people.filter(m=>m.qualified).map(m=>ids.get(m.id)),finance.buyers,people.filter(m=>m.label && m.qualified!==null).map(m=>ids.get(m.id)));
    const fundsKnown=coverage(db).some(p=>p.kind==="funds"&&["확보","실제 0"].includes(p.state)&&p.source!=="orders refunds")
      ||rows.some(r=>r.kind==="funds"&&["receipt","payment"].includes(r.type));
    if(!fundsKnown)for(const ad of ads)for(const item of [ad,...ad.details])item.purchases=item.cpp=null;
    const values={buyers:fundsKnown?finance.buyers.length:null,repeat:fundsKnown?finance.repeat.length:null,median:response.median,
      qualified:people.filter(m=>m.qualified).length};
    for(const m of snapshots)for(const o of m.orders)for(const key of ["paid","received","balance","settled"]){
      if(o[key]!=null)values[key+" "+o.currency]=(values[key+" "+o.currency]??0)+o[key];
    }
    for(const a of ads)for(const k of ["ctr","cpc","cpi","linked","cpq","cpp"])
      values[[a.channel,a.currency,a.zone,a.level,a.from,a.to,k].join(" ")]=a[k];
    stageNames.forEach((s,i)=>values[s]=people.filter(m=>reached(m,i+1)).length);
    run[mode]={people,routeBuyers,routeTotals,ads,values,fundsKnown,edges:flows(people),reviews:screening,insights:insights(people,ads.filter(a=>a.channel?.includes("광고")))};
    if(!fundsKnown)run[mode].insights=run[mode].insights.filter((_,i)=>![5,6].includes(i));
    const before=previous?.[mode].values;
    if(before)for(const key of unique([...Object.keys(before),...Object.keys(values)])){
      if(before[key]!==values[key])run.changes.push({mode,key,before:before[key],after:values[key],
        reason:changed.length?unique(rows.filter(r=>changed.includes(r.ref)).map(r=>r.kind+" "+(r.type??""))).join(", "):"판정·기준 변경",refs:changed});
    }
  }
  db.runs.push(run);
  return run;
}
