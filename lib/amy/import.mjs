import {readFile} from "node:fs/promises";
import {join} from "node:path";
import {hash,ingest,reconcile} from "./ledger.mjs";

function instant(value) {
  if(value==null || value==="") return null;
  const d=new Date(/^\d+$/.test(value)?Number(value):value);
  return Number.isNaN(+d)?null:d.toISOString();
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
  const byInquiry=new Map(inquiries.map(i=>[String(i.id),i.buyer]));
  const links=new Map();
  for(const l of await lines("inquiry-messages")){
    const key=String(l.message_id), buyer=byInquiry.get(String(l.inquiry_id));
    links.set(key,links.has(key)&&links.get(key)!==buyer?null:buyer);
  }
  const raw=new Map((await lines("messages-private-raw")).map(m=>[String(m.messageId),m]));
  const messages=(await lines("messages-unique")).map(m=>({
    ...m,id:m.message_id,original:raw.get(String(m.message_id)),buyer:links.get(String(m.message_id)),
    at:instant(m.send_time),format:m.kind,auto:!!m.is_auto_reply,
    role:({send:"seller",receive:"buyer"})[m.send_type]??"unknown"
  }));
  ingest(db,{...meta,kind:"inquiries",rows:inquiries});
  ingest(db,{...meta,kind:"messages",rows:messages});
  for(const [i,state] of [summary.incomplete_conversations.length?"조회 실패":null,
      summary.unmatched_inquiries.length?"연결 불가":null].entries()){
    ingest(db,{...meta,kind:"messages",source:"inquiries export / "+["history","mapping"][i],
      state:state??"실제 0",rows:[]});
  }
}

// Consume existing read-only reports. Refund cases are not cash movements.
export function reportRows(db,kind,rows) {
  if(kind==="profiles") return reconcile(db,rows.map(r=>({...r,account:r.account??db.account,
    buyer_level:r.inquiry_extra_level??r.buyer_level,
    buyer_level_source:r.inquiry_extra_level!=null?"subjectListExtraInfo.sender.userNewLevel":r.buyer_level_source})));
  return rows.map(r=>{
    if(kind==="orders") return {...r,id:r["baseInfo.id"]??r.orderId??r.id,at:r.at??instant(r["baseInfo.createTime"])};
    if(kind==="funds" && r.issueStatus!=null) return {...r,type:"case",order:r.orderId,at:instant(r.gmtCreate)};
    if(kind==="shipping") return {...r,id:r.id??r.orderId,order:r.orderId,at:instant(r.shippingTime??r.createTime)};
    if(kind==="traffic"||kind==="ads") return {...r,id:r.id??hash([r.day??r.date,r.campaign_id,r.product_id,r.keyword,r.channel,r.device,r.country,r.hour]),
      day:r.day??r.date,campaign:r.campaign??r.campaign_id,product:r.product??r.product_id,
      impressions:r.impressions??r.impsCnt,clicks:r.clicks??r.clickCnt};
    return r;
  });
}
