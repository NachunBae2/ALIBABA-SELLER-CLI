// Regression tests for the four import.mjs review findings.
import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,rm,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {privateExport,reportRows} from "../lib/amy/import.mjs";
import {current,empty,hash,ingest} from "../lib/amy/ledger.mjs";

const db=()=>empty("studio","demo");
const order=numbers=>({orderId:"o1",currency:"USD",
  ...(numbers===undefined?{}:{"paymentInfo.totalAmount.number":numbers,"paymentInfo.currency":"USD"}),
  "baseInfo.createTime":"2024-01-01T00:00:00Z"});

test("(2) string order amount keeps minor units; 0 stays 0; missing stays null",()=>{
  const [text,missing,zero,zeroText,invalid,noCurrency]=reportRows(db(),"orders",[
    order("12.34"),order(undefined),order(0),order("0"),order("12.3.4"),
    {orderId:"o2","paymentInfo.totalAmount.number":"12.34","baseInfo.createTime":"2024-01-01T00:00:00Z"}]);
  assert.equal(text.minor,1234);
  assert.equal(missing.minor,null);
  assert.equal(zero.minor,0);
  assert.equal(zeroText.minor,0);
  assert.equal(invalid.minor,null);
  assert.equal(noCurrency.minor,null);
  assert.equal(reportRows(db(),"orders",[order("0.01")])[0].minor,1);
});

test("(3) empty shippingTime falls back to createTime",()=>{
  const [blank,kept,none]=reportRows(db(),"shipping",[
    {orderId:"s1",shippingTime:"",createTime:"2024-03-04T05:06:07Z"},
    {orderId:"s2",shippingTime:"2024-05-06T07:08:09Z",createTime:"2024-03-04T05:06:07Z"},
    {orderId:"s3",shippingTime:null}]);
  assert.equal(blank.at,"2024-03-04T05:06:07.000Z");
  assert.equal(kept.at,"2024-05-06T07:08:09.000Z");
  assert.equal(none.at,null);
});

test("(4) ads id separates source_filters / source table",()=>{
  const row={date:"2024-04-01",campaign_id:"c1",product_id:"p1",channel:"수동 광고",
    spend:1,spend_currency:"USD",source_table:"component_ggs_whole_site_offline_account",source_filters:"[]"};
  const [plain,narrowed,otherTable,same]=reportRows(db(),"ads",[row,
    {...row,source_filters:"[{\"campaignType\":1}]"},
    {...row,source_table:"other_site_table"},{...row}]);
  assert.notEqual(plain.id,narrowed.id);
  assert.notEqual(plain.id,otherTable.id);
  assert.equal(plain.id,same.id);
  const store=empty("studio","demo");
  const meta={account:"demo",customer:"studio",from:"2024-04-01",to:"2024-04-30",observedAt:"2024-05-01T00:00:00Z"};
  for(const r of reportRows(db(),"ads",[row,{...row,source_filters:"[{\"campaignType\":1}]"}])) ingest(store,{...meta,kind:"ads",rows:[r]});
  const facts=current(store).filter(r=>r.kind==="ads");
  assert.equal(facts.length,2);
  assert.equal(new Set(facts.map(r=>r.ref)).size,2);
});

test("(1) messages keep the cid of their own inquiry",async t=>{
  const dir=await mkdtemp(join(tmpdir(),"amy-import-fixes-"));
  t.after(()=>rm(dir,{recursive:true}));
  const account="demo",customer="studio",buyer="fixture-buyer";
  const jsonl=rows=>rows.map(r=>JSON.stringify(r)+"\n").join("");
  await writeFile(join(dir,".inquiry-run.json"),JSON.stringify({version:3,privateRaw:true,account:hash(account),id:"run"}));
  await writeFile(join(dir,"inquiries-private.jsonl"),jsonl([
    {item:{tradeId:11,createTime:Date.parse("2024-05-01T00:00:00Z")},id:"q1",cid:"room-1",buyer},
    {item:{tradeId:12,createTime:Date.parse("2024-05-02T00:00:00Z")},id:"q2",cid:"room-2",buyer}]));
  await writeFile(join(dir,"inquiry-messages.jsonl"),jsonl([
    {inquiry_id:"q1",message_id:"m1"},{inquiry_id:"q2",message_id:"m2"}]));
  await writeFile(join(dir,"messages-private-raw.jsonl"),jsonl([
    {messageId:"m1",content:"one"},{messageId:"m2",content:"two"}]));
  await writeFile(join(dir,"messages-unique.jsonl"),jsonl([
    {message_id:"m1",send_time:Date.parse("2024-05-01T01:00:00Z"),kind:"text",send_type:"receive",is_auto_reply:false},
    {message_id:"m2",send_time:Date.parse("2024-05-02T01:00:00Z"),kind:"text",send_type:"receive",is_auto_reply:false}]));
  await writeFile(join(dir,"summary.json"),JSON.stringify({incomplete_conversations:[],unmatched_inquiries:[]}));
  const store=empty(customer,account);
  await privateExport(store,dir,{customer,account,from:"2024-05-01",to:"2024-05-31",observedAt:"2024-06-01T00:00:00Z"});
  const messages=store.history.filter(h=>h.meta.kind==="messages"&&h.events.length)
    .flatMap(h=>h.events).map(e=>e.raw).sort((a,b)=>a.id.localeCompare(b.id));
  assert.deepEqual(messages.map(m=>[m.id,m.cid]),[["m1","room-1"],["m2","room-2"]]);
  assert.ok(messages.every(m=>m.buyer===buyer&&m.original.content));
});
