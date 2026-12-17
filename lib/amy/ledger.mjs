import {reportComplete} from "./reader.mjs";
import { createHash } from "node:crypto";
export const hash = x => createHash("sha256").update(JSON.stringify(x)).digest("hex");
export const sources = {
  inquiries: "inquiries export", messages: "inquiries export", profiles: "inquiries list",
  terms: "상담 조건", orders: "orders list", funds: "orders refunds", shipping: "logistics orders",
  traffic: "store-summary", ads: "ads daily", rfqQuotes: "rfq history"
};
export const states = ["확보","실제 0","미제공","권한 제한","조회 실패","연결 불가"];
export const scopeKey = (customer,account) => {
  if (![customer,account].every(x=>typeof x==="string" && x.trim())) throw Error("고객사·계정 필수");
  return hash([customer,account]);
};
export function empty(customer,account) {
  return {scope:scopeKey(customer,account),customer,account,pages:{},history:[],cache:{},runs:[]};
}
export async function update(...args) {
  const {updateStore}=await import("./store.mjs");
  return updateStore(...args);
}

const activityFields=["productViews","validInquiries","answeredInquiries","loginDays","validRFQ"];
export function profile(row) {
  return {...row, statedCompany:row.statedCompany??null,
    verifiedBusiness:row.verified===true ? row.officialBusiness??null : null,
    activityPeriod:row.activityPeriod??null,
    activity:Object.fromEntries(activityFields.map(k=>[k,Number.isFinite(row.activity?.[k])
      ? row.activity[k] : Object.hasOwn(row.activity??{},k)?"미표시":"미확보"]))};
}
export const keyOf = ({kind,source=sources[kind],from,to,page=1})=>hash([kind,source,from,to,page]);
export const success = p=>p && states.indexOf(p.state)>=0 && states.indexOf(p.state)<2;
export function ingest(db,p) {
  const {kind,source=sources[kind],from,to,page=1,observedAt,rows=[],zone=null,units={},provisional=false,complete}=p;
  if (!Object.hasOwn(sources,kind)||!source||!from||!to||!Number.isInteger(page)||page<1||
      !Number.isFinite(Date.parse(observedAt))||p.account!==db.account||p.customer!==db.customer||
      !Array.isArray(rows)||complete!==undefined&&typeof complete!=="boolean") throw Error("수집 범위 오류");
  if(kind==="rfqQuotes" && source!==sources.rfqQuotes)throw Error("공식 견적 출처 필요");
  const state=p.state??(rows.length?"확보":Array.isArray(p.rows)?"실제 0":"미제공");
  // A zero-row page cannot also be a truncated read: that combination would either wipe good
  // rows or silently keep them, so it is rejected instead of guessed at.
  if(!states.includes(state)||!!rows.length!==(state==="확보")||state==="실제 0"&&(!p.rows||complete===false))
    throw Error("상태 오류");
  const meta={kind,source,from,to,page,observedAt,count:rows.length,zone,units,provisional,complete,state};
  const events=rows.map(raw=>{
    if(raw.id==null||!String(raw.id).trim()||raw.account!=null&&raw.account!==db.account||
      raw.customer!=null&&raw.customer!==db.customer) throw Error("원본 행 오류");
    if(kind==="rfqQuotes"){
      if(!Number.isSafeInteger(raw.quoteId)&&(typeof raw.quoteId!=="string"||!raw.quoteId.trim()))
        throw Error("공식 견적번호 필요");
      const at=raw.quoGmtCreate??raw.at;
      if(typeof at!=="string"||!at.trim())throw Error("견적 제출 시각 필요");
      raw={...raw,at};
    }
    const ref=hash([db.scope,kind,source,String(raw.id),kind==="profiles"?observedAt:null]);
    return {ref,raw};
  });
  const key=keyOf(p);
  if(!db.pages[key]||Date.parse(db.pages[key].observedAt)<=Date.parse(observedAt)) db.pages[key]=meta;
  const previous=db.history.findLast(h=>keyOf(h.meta)===key);
  if(previous && hash(previous)===hash({meta,events}))return;
  db.history.push({meta,events});
}
function sentQuoteId(raw){
  if(raw?.messageSendType!=="send"||raw.messageType!==100010||typeof raw.content!=="string")return;
  let card;
  try{card=JSON.parse(raw.content);}catch{return;}
  const id=card?.params?.id;
  if(card?.cardType===8&&typeof id==="string"&&/^\d{10}$/.test(id))return id;
}
// Read export-only evidence without changing the raw input used by saved reviews.
function messageFields(raw){
  if(!Object.hasOwn(raw,"original")&&raw.message_id==null)return raw;
  return {...raw,quoteId:sentQuoteId(raw.original),
    autoKnown:[true,false,1,0,"1","0","true","false"].includes(raw.is_auto_reply),
    entranceSource:raw.original?.extension?.basicMessageInfo?.entranceSource??raw.entranceSource};
}
// A page key is authoritative at its latest complete success: 확보 with an explicit
// complete:true claim, or 실제 0 (a page that read zero rows holds none). Rows that page key
// observed before that instant are superseded, so [A,B] -> [A] drops B. Partial reads
// (complete:false) and legacy snapshots that never claim completeness still merge, and a
// refused or failed read never clears the last good rows. The authoritative snapshot itself is
// kept even when another entry shares its observation instant.
const authoritative=p=>!!p&&success(p)&&(p.state==="실제 0"||p.complete===true);
export function current(db) {
  const latest=new Map();
  for(const entry of db.history){
    const {meta}=entry;
    if(!authoritative(meta))continue;
    const key=keyOf(meta),at=Date.parse(meta.observedAt),seen=latest.get(key);
    if(!seen||seen.at<=at)latest.set(key,{at,entry});
  }
  const result=new Map();
  for(const entry of db.history){
    const {events,meta}=entry,win=latest.get(keyOf(meta)),at=Date.parse(meta.observedAt);
    if(win&&(at<win.at||at===win.at&&win.entry!==entry))continue;
    for(const {ref,raw} of events) {
      const old=result.get(ref);
      if(old&&Date.parse(old.meta.observedAt)>at)continue;
      const fields=meta.kind==="profiles"?profile(raw):meta.kind==="messages"?messageFields(raw):raw;
      result.set(ref,{...fields,id:String(raw.id),kind:meta.kind,ref,raw,meta,
        at:raw.at??null,zone:raw.zone??meta.zone});
    }
  }
  return [...result.values()];
}
export function coverage(db) {
  return Object.keys(sources).flatMap(kind=>{
    const pages=Object.values(db.pages).filter(p=>p.kind===kind);
    if(kind==="rfqQuotes"&&!pages.length)return [];
    return pages.length?pages:[{kind,state:"미제공"}];
  });
}
// An unchecked empty refresh cannot supersede an earlier page, even after a failed retry.
export function checkEmptyReport(db,job,result){
  if(result.rows?.length!==0)return;
  if(result.complete===false)throw Error("조회 실패");
  if(result.complete===true||(result.state??job.state)!=null)return;
  const key=keyOf(job);
  if(db.history.some(({meta,events})=>events.length&&keyOf(meta)===key))throw Error("조회 실패");
}
// Jobs declare every expected page. Checkpoint even a denied or missing one.
export async function collect(db,jobs,read,checkpoint=async()=>{}) {
  for(const job of jobs) {
    if(!job.refresh && success(db.pages[keyOf(job)])) continue;
    let result;
    try {
      const data=await read(job)??{state:"미제공"};
      if(states.includes(data.state)&&!success(data)&&!data.rows?.length){
        result=data;
      }else{
        result={...data,complete:reportComplete(data,{...job,complete:job.complete??data.complete})};
        checkEmptyReport(db,job,result);
      }
    }
    catch(e) {result={state:[401,403].includes(e.status)?"권한 제한":e.code==="ENOTCONN"?"연결 불가":"조회 실패"};}
    ingest(db,{...job,...result,observedAt:result.observedAt??new Date().toISOString()});
    await checkpoint(db);
  }
}

export function reconcile(db,items) {
  const inquiries=new Map();
  for(const {events,meta} of db.history){
    if(meta.kind!=="inquiries")continue;
    for(const {raw} of events){
      const id=String(raw.id);
      const old=inquiries.get(id);
      if(old===null||old?.buyer&&raw.buyer&&old.buyer!==raw.buyer)inquiries.set(id,null);
      else if(raw.buyer)inquiries.set(id,raw);
    }
  }
  return items.map(item=>{
    const q=inquiries.get(String(item.inquiry_id));
    const matched=!!q?.buyer && item.account===db.account && (!item.buyer||item.buyer===q.buyer)
      && (!q.trade || String(item.trade_id)===String(q.trade));
    return {id:item.inquiry_id,trade:item.trade_id,reportedBuyer:item.buyer,matched,
      buyer:matched?q.buyer:null,level:matched?item.buyer_level||null:null,
      levelSource:item.buyer_level_source,reportedLevel:item.buyer_level};
  });
}
