import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,rm,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {privateExport,reportRows} from "../lib/amy/import.mjs";
import {current,empty,hash,ingest} from "../lib/amy/ledger.mjs";
import {analyze} from "../lib/amy/report.mjs";

const quoteId="0123456789";
const content=(id,cardType=8)=>JSON.stringify({cardType,params:{id}});
const card={messageSendType:"send",messageType:100010,content:content(quoteId)};
const at="2025-01-01T00:00:00Z",later="2025-01-04T00:00:00Z";
async function imported(t,overrides,history){
  const dir=await mkdtemp(join(tmpdir(),"amy-quote-card-"));
  t.after(()=>rm(dir,{recursive:true}));
  const db=empty("fixture","sample");
  const meta={customer:db.customer,account:db.account,from:"all",to:"all",complete:true,observedAt:later};
  const put=(file,data)=>writeFile(join(dir,file),JSON.stringify(data));
  const lines=(name,rows)=>writeFile(join(dir,name+".jsonl"),rows.map(r=>JSON.stringify(r)).join("\n"));
  await put(".inquiry-run.json",{privateRaw:true,account:hash(db.account)});
  await put("summary.json",{incomplete_conversations:[],unmatched_inquiries:[]});
  await lines("inquiries-private",[{id:"i",buyer:"b",cid:"c",item:{createTime:later}}]);
  const ids=["card","notice"];
  await lines("inquiry-messages",ids.map(message_id=>({message_id,inquiry_id:"i"})));
  await lines("messages-private-raw",[{messageId:"card",...card,...overrides},
    {messageId:"notice",messageSendType:"send",messageType:1,content:quoteId,
      extension:{basicMessageInfo:{entranceSource:"rfq-quotation"}}}]);
  await lines("messages-unique",ids.map(message_id=>({message_id,send_type:"send",send_time:at,
    kind:"text",is_auto_reply:false,...(message_id==="card"&&Object.keys(overrides).length?{quoteId}:{})})));
  await privateExport(db,dir,meta);
  const rows=history?reportRows(db,"rfqQuotes",[history]):[{id:"q",quoteId,at}];
  ingest(db,{...meta,kind:"rfqQuotes",rows});
  const messages=current(db).filter(r=>r.kind==="messages");
  assert.equal(messages.length,2);
  const notice=messages.find(r=>r.id==="notice");
  assert.equal(notice.entranceSource,"rfq-quotation");
  assert.equal(notice.quoteId,undefined);
  const report=await analyze(db);
  return [messages.find(r=>r.id==="card").quoteId,report.quotes.linked,report.quotes.unlinked,
    report.confirmed.routeBuyers[0].route];
}

test("raw sent card preserves leading zero and links earlier history",async t=>{
  assert.deepEqual(await imported(t,{}),[quoteId,1,0,"rfq"]);
});
test("a one-digit difference leaves a valid card unlinked",async t=>{
  const other="0123456788";
  assert.deepEqual(await imported(t,{content:content(other)}),[other,0,1,"inquiry"]);
});
test("invalid cards keep the conversation without inventing a link",async t=>{
  for(const overrides of [{messageSendType:"receive"},{messageType:1},{messageType:"100010"},
    {content:content(quoteId,7)},{content:content(quoteId,"8")},{content:content("123456789")},
    {content:content("01234567890")},{content:content("012345678X")},{content:content(1234567890)},
    {content:content([quoteId])},{content:JSON.parse(card.content)},{content:"{"},{content:"null"}]){
    assert.deepEqual(await imported(t,overrides),[undefined,0,1,"inquiry"]);
  }
});

const historyRow={quotationId:"1000000001",rfqId:"9999999999",quoGmtCreate:"2025-01-01 12:00:00"};
test("history quotation number links a sent card through analysis",async t=>{
  const id=historyRow.quotationId;
  assert.deepEqual(await imported(t,{content:content(id)},historyRow),[id,1,0,"rfq"]);
});
test("a matching RFQ number alone never links a sent card",async t=>{
  const id=historyRow.rfqId;
  assert.deepEqual(await imported(t,{content:content(id)},historyRow),[id,0,1,"inquiry"]);
});
test("history and refreshed pages share a stable quotation key and preserve the clock",async()=>{
  const db=empty("fixture","sample");
  const kind="rfqQuotes";
  for(const page of [1,2]){
    const rows=reportRows(db,kind,[{...historyRow,id:String(page),quotationId:quoteId,
      at:later,buyerCountry:"ZZ"}]);
    assert.deepEqual([rows[0].id,rows[0].quoteId,rows[0].at],[quoteId,quoteId,historyRow.quoGmtCreate]);
    assert.equal(rows[0].buyerCountry,"ZZ");
    assert.equal(rows[0].rfqId,historyRow.rfqId);
    ingest(db,{kind,customer:db.customer,account:db.account,from:"all",to:"all",complete:true,
      observedAt:later,page,rows});
  }
  assert.equal(current(db).length,1);
  const result=await analyze(db);
  assert.deepEqual([result.quotes.submitted,result.quotes.unlinked,result.confirmed.routeTotals.buyers],[1,1,0]);
  assert.equal(result.quotes.submissions[0].kstMonth,"한국시간 미확정");
});
test("history rejects missing, ambiguous or invalid quotation IDs",()=>{
  const normalize=row=>reportRows(empty("fixture","sample"),"rfqQuotes",[row])[0];
  assert.throws(()=>normalize({...historyRow,quoteId}),/견적번호/);
  assert.throws(()=>normalize({rfqId:quoteId,quoGmtCreate:at}),/견적번호/);
  for(const quotationId of [" ",[quoteId],2**53])assert.throws(()=>normalize({...historyRow,quotationId}),/견적번호/);
  assert.equal(normalize({...historyRow,quoteId:historyRow.quotationId}).id,historyRow.quotationId);
  assert.equal(normalize({quoteId,at}).id,quoteId);
});
