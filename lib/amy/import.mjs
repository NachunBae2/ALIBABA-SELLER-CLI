import {readFile} from "node:fs/promises";
import {join} from "node:path";
import {current,hash,ingest,reconcile,sources} from "./ledger.mjs";

function amount(value){
  if(typeof value==="number")return Number.isFinite(value)?value:null;
  if(typeof value!=="string")return null;
  const text=value.trim();
  if(!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(text))return null;
  const parsed=Number(text);
  return Number.isFinite(parsed)?parsed:null;
}
function minor(value,currency){
  if(!currency)return null;
  const number=amount(value);
  if(number==null)return null;
  try{
    const digits=new Intl.NumberFormat("en",{style:"currency",currency}).resolvedOptions().maximumFractionDigits;
    const amount=Math.round(number*10**digits);
    return Number.isSafeInteger(amount)?amount:null;
  }catch{return null;}
}
const present=value=>value!=null&&value!=="";
function instant(value) {
  if(value==null || value==="") return null;
  const d=new Date(/^\d+$/.test(value)?Number(value):value);
  return Number.isNaN(+d)?null:d.toISOString();
}
function quotationNumber(value){
  if(Number.isSafeInteger(value)||(typeof value==="string"&&value.trim()))return String(value);
  throw Error("공식 견적번호 필요");
}
function sentQuoteId(raw){
  if(raw?.messageSendType!=="send"||raw.messageType!==100010||typeof raw.content!=="string")return;
  let card;
  try{card=JSON.parse(raw.content);}catch{return;}
  const id=card?.params?.id;
  if(card?.cardType===8&&typeof id==="string"&&/^\d{10}$/.test(id))return id;
}
export async function privateExport(db,dir,meta) {
  const read=name=>readFile(join(dir,name),"utf8");
  const run=JSON.parse(await read(".inquiry-run.json"));
  if(!run.privateRaw||run.account!==hash(db.account)) throw Error("비공개 원본 계정 확인 필요");
  const lines=async name=>(await read(name+".jsonl")).split("\n").filter(Boolean).map(JSON.parse);
  const inquiries=(await lines("inquiries-private")).map(({item,id,cid,buyer})=>({
    item,id,cid,buyer,trade:String(item.tradeId??""),country:item.sender?.countryCode??item.countryCode,
    product:item.productId,at:instant(item.createTime)
  }));
  const summary=JSON.parse(await read("summary.json"));
  const byInquiry=new Map(inquiries.map(i=>[String(i.id),i]));
  // A message belongs to the conversation of its own inquiry. Keying by buyer
  // would let one buyer's last cid swallow every earlier conversation.
  const links=new Map(),conflicts=new Set(),cidConflicts=new Set();
  for(const l of await lines("inquiry-messages")){
    const key=String(l.message_id), inquiry=byInquiry.get(String(l.inquiry_id))??null;
    if(!present(inquiry?.buyer))continue;
    const prior=links.get(key);
    if(prior&&prior.buyer!==inquiry.buyer)conflicts.add(key);
    else if(present(prior?.cid)&&present(inquiry.cid)&&prior.cid!==inquiry.cid)cidConflicts.add(key);
    if(!prior||present(inquiry.cid))links.set(key,inquiry);
  }
  const raw=new Map((await lines("messages-private-raw")).map(m=>[String(m.messageId),m]));
  let previous,missingLink=false;
  const messages=(await lines("messages-unique")).map(m=>{
    const key=String(m.message_id);
    let link=links.get(key);
    if(conflicts.has(key)){
      missingLink=true;
      link=null;
    }else if(cidConflicts.has(key)){
      missingLink=true;
      link={buyer:link.buyer,cid:null};
    }else if(!link||!present(link.cid)){
      missingLink=true;
      // Reuse only an observed pair from this source, never a later snapshot.
      previous??=new Map(current({history:db.history.filter(h=>h.meta.kind==="messages"&&
        h.meta.source===(meta.source??sources.messages)&&Date.parse(h.meta.observedAt)<=Date.parse(meta.observedAt))})
        .filter(r=>present(r.buyer)&&present(r.cid)).map(r=>[r.id,r]));
      const old=previous.get(key);
      if(old&&(!link||old.buyer===link.buyer))link=old;
    }
    const original=raw.get(key);
    const quoteId=sentQuoteId(original);
    // Only the original outbound card can supply a quotation identifier.
    const {quoteId:ignored,...message}=m;
    return {
      ...message,...(quoteId?{quoteId}:{}),id:m.message_id,cidConflict:cidConflicts.has(key),cid:link?.cid??null,original,buyer:link?.buyer??null,
      at:instant(m.send_time),format:m.kind,auto:[true,1,"1","true"].includes(m.is_auto_reply),
      autoKnown:[true,false,1,0,"1","0","true","false"].includes(m.is_auto_reply),
      entranceSource:m.entranceSource??original?.extension?.basicMessageInfo?.entranceSource,
      role:({send:"seller",receive:"buyer"})[m.send_type]??"unknown"
    };
  });
  const {complete,...page}=meta;
  const check=(items,failure)=>!Array.isArray(items)?"미제공":items.length?failure:"실제 0";
  const history=check(summary?.incomplete_conversations,"조회 실패");
  const mapping=missingLink?"연결 불가":check(summary?.unmatched_inquiries,"연결 불가");
  // A complete inquiry list does not guarantee that its conversations were exported.
  function storePage(kind,rows,whole){
    if(!rows.length&&whole!==true){
      ingest(db,{...page,kind,state:"미제공"});
      return;
    }
    ingest(db,{...page,kind,rows,complete:whole});
  }
  storePage("inquiries",inquiries,complete);
  storePage("messages",messages,history==="실제 0"&&mapping==="실제 0"?complete:false);
  for(const [name,state] of [["history",history],["mapping",mapping]]){
    ingest(db,{...page,kind:"messages",source:"inquiries export / "+name,state,rows:[]});
  }
}

// Consume existing read-only reports. Refund cases are not cash movements.
export function reportRows(db,kind,rows,job={}) {
  if(kind==="profiles") return reconcile(db,rows.map(r=>({...r,account:r.account??db.account,
    buyer_level:r.inquiry_extra_level||r.buyer_level||null,
    buyer_level_source:r.inquiry_extra_level?"subjectListExtraInfo.sender.userNewLevel":r.buyer_level_source})));
  return rows.map(r=>{
    if(kind==="rfqQuotes"){
      const quoteId=quotationNumber(r.quoteId??r.quotationId);
      if(r.quoteId!=null&&r.quotationId!=null&&quotationNumber(r.quotationId)!==quoteId)
        throw Error("견적번호 불일치");
      return {...r,id:quoteId,quoteId,at:r.quoGmtCreate??r.at};
    }
    if(kind==="orders") return {...r,id:r["baseInfo.id"]??r.orderId??r.id,currency:r.currency??r["paymentInfo.currency"],
      minor:r.minor??minor(r["paymentInfo.totalAmount.number"],r["paymentInfo.currency"]),
      at:r.at??instant(r["baseInfo.createTimestamp"]??r["baseInfo.createTime"])};
    if(kind==="funds" && !r.type) return {...r,type:"case",order:r.orderId,at:instant(r.gmtCreate)};
    if(kind==="shipping") return {...r,id:r.id??r.orderId,order:r.orderId,
      at:instant(present(r.shippingTime)?r.shippingTime:r.createTime)};
    if(kind==="traffic"||kind==="ads"){
      const day=r.day??r.date??r["statDate.value"]??r._query_day;
      const currency=r.currency??r.spend_currency;
      const channel=r.channel??job.channel??(kind==="traffic"?"스토어":null);
      if(!day||!channel)throw Error("발생일·채널 필요");
      const campaign=r.campaign??r.campaign_id,product=r.product??r.product_id;
      return {...r,id:r.id??hash([day,campaign,product,r.keyword,channel,r.device,r.country,r.hour,r.source_query,r.level,
        r.source_table??r.table??null,r.source_filters??null]),
        day,campaign,product,channel,currency,costMinor:r.costMinor??minor(r.spend,currency),
        impressions:r.impressions??r.impsCnt,clicks:r.clicks??r.clickCnt,visitors:r.visitors??r["uvLong.value"],
        chats:r.chats??r.tm_chats};
    }
    return r;
  });
}
