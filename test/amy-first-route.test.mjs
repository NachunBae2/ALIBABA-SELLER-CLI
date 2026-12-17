import test from "node:test";
import assert from "node:assert/strict";
import {firstRoutes} from "../lib/amy/routes.mjs";
import {empty,ingest,current} from "../lib/amy/ledger.mjs";
import {analyze} from "../lib/amy/report.mjs";

const early="2025-01-01T00:00:00Z",late="2025-01-04T00:00:00Z",buyer="sample";
const quote={quoteId:"Q1",at:early,zone:"UTC",zoneSource:"clock"};
const marker={buyer,quoteId:"Q1",role:"seller",cid:"c",inquiry:"i",at:late,auto:false};
const ask={buyer,at:late},reply={...ask,role:"buyer",auto:false};
const guide={buyer,role:"seller",auto:true,entranceSource:"AIVisitorReception",at:early};
function page(db,kind,rows,options={}){
  ingest(db,{customer:db.customer,account:db.account,kind,from:"all",to:"all",complete:true,
    observedAt:"2025-02-01T00:00:00Z",rows:rows.map((r,i)=>({id:String(i),...r})),...options});
}
function seed(rows={},account="one"){
  const db=empty("demo",account);
  for(const [kind,list] of Object.entries({inquiries:[],rfqQuotes:[],...rows}))page(db,kind,list);
  return db;
}
const run=db=>firstRoutes(db,current(db));
const first=rows=>run(seed(rows)).byBuyer.get(buyer);
for(const [name,rows,route,reason] of [
  ["quote before inquiry",{rfqQuotes:[quote],messages:[marker],inquiries:[ask]},"rfq","quote_match"],
  ["only linked quote",{rfqQuotes:[quote],messages:[marker]},"rfq","quote_match"],
  ["buyer first",{inquiries:[ask]},"inquiry","buyer_inquiry"],
  ["buyer direct",{messages:[reply]},"inquiry","buyer_message"],
  ["order only",{orders:[ask]},"other","order"],
  ["missing time",{inquiries:[{buyer}]},"unknown","missing_timestamp"],
  ["missing proof",{inquiries:[ask],rfqQuotes:[{...quote,buyer}]},"unknown","missing_proof"],
  ["tie",{rfqQuotes:[quote],messages:[marker],inquiries:[{buyer,at:early}]},"unknown","tie_routes"],
  ["visitor then reply",{messages:[guide,reply]},"message_guide","visitor_auto_reception"],
  ["buyer then visitor",{inquiries:[{buyer,at:early}],messages:[{...guide,at:late}]},"inquiry","buyer_inquiry"],
  ["quote then visitor",{rfqQuotes:[quote],messages:[marker,{...guide,at:late}]},"rfq","quote_match"],
  ["other automation",{messages:[{...guide,entranceSource:"welcome"},reply]},"other","auto_outreach"],
  ["unknown automation",{messages:[{...guide,auto:undefined},reply]},"unknown","auto_flag_unknown"],
  ["unknown source",{messages:[{...guide,entranceSource:null},reply]},"unknown","auto_source_unknown"],
  ["guide then quote then reply",{messages:[guide,marker,reply],rfqQuotes:[{...quote,at:"2025-01-02T00:00:00Z"}]},"message_guide","visitor_auto_reception"],
  ["no inference",{inquiries:[{...ask,text:"rfq quotation",validRFQ:9}]},"inquiry","buyer_inquiry"]
])test(name,()=>{const b=first(rows);assert.equal(b.route,route);assert.equal(b.reason,reason);});

test("one buyer, repeated inquiries and subsequent quote with evidence",()=>{
  const out=run(seed({inquiries:[{buyer,at:early},ask],messages:[marker],rfqQuotes:[{...quote,at:late}]}));
  assert.equal(out.byBuyer.size,1);
  const b=out.byBuyer.get(buyer);
  assert.equal(b.route,"inquiry");
  assert.equal(b.laterContacts.length,2);
  const q=b.laterContacts.find(c=>c.route==="rfq");
  assert.equal(q.cid,"c");
  assert.ok(q.ref&&q.linkRef&&q.observedAt&&q.source==="rfq history");
});
test("same quote across buyers, exact IDs only, scoped by account",()=>{
  const rows={rfqQuotes:[quote],messages:[marker,{...marker,buyer:"second"}]};
  const out=run(seed(rows));
  assert.equal(out.linked,0);
  assert.deepEqual([...out.byBuyer.values()].map(b=>b.reason),["buyer_conflict","buyer_conflict"]);
  const other=run(seed({rfqQuotes:[quote],messages:[{...marker,quoteId:"Q10"}],inquiries:[ask]},"two"));
  assert.equal(other.unlinked,1);
  assert.equal(other.byBuyer.get(buyer).route,"inquiry");
});
test("orphan approvals do not count people, duplicate collection counts once",()=>{
  const rows=["A","B","A"].map(quoteId=>({...quote,quoteId,approved:true}));
  const db=seed({rfqQuotes:rows});
  page(db,"rfqQuotes",rows);
  const out=run(db);
  assert.deepEqual([out.submitted,out.linked,out.unlinked,out.unlinkedApproved,out.byBuyer.size],[2,0,2,2,0]);
});
test("two quotes per buyer, one acquisition",()=>{
  const out=run(seed({rfqQuotes:[quote,{...quote,quoteId:"Q2"}],messages:[marker,{...marker,quoteId:"Q2"}]}));
  assert.deepEqual([out.submitted,out.linked,out.byBuyer.size],[2,2,1]);
});
test("incomplete pages, missing history and no profile inference",()=>{
  const db=seed({inquiries:[ask]});
  page(db,"rfqQuotes",[quote],{page:3});
  assert.equal(run(db).byBuyer.get(buyer).reason,"coverage_partial");
  const old=empty("demo","two");
  page(old,"inquiries",[ask],{complete:false});
  assert.equal(run(old).collected,false);
  page(old,"rfqQuotes",[]);
  assert.equal(run(old).byBuyer.get(buyer).route,"unknown");
  assert.equal(first({profiles:[{buyer,activity:{validRFQ:5}}],messages:[{...reply,format:"system"}]}),undefined);
});
test("raw clock preserved, source and Korean months reconcile including unknown tiers",()=>{
  const raw="2024-12-31 23:00:00";
  const rows=[["Gold","field"],["Silver","field"],["일반","field"],["Gold"],[undefined],["other","field"]]
    .map(([rfqTier,rfqTierSource],i)=>({quoteId:String(i),quoGmtCreate:raw,rfqTier,rfqTierSource,
      supplier:"Gold Supplier",zone:"UTC",zoneSource:i?"clock":null}));
  const out=run(seed({rfqQuotes:rows}));
  assert.equal(out.submissions[0].at,raw);
  assert.deepEqual(out.months,[{month:"2024-12",total:6,gold:1,silver:1,unknown:4}]);
  assert.deepEqual(out.kstMonths.map(m=>[m.month,m.total]),[["2025-01",5],["한국시간 미확정",1]]);
  for(const groups of [out.months,out.kstMonths]){
    for(const m of groups)assert.equal(m.gold+m.silver+m.unknown,m.total);
    assert.equal(groups.reduce((n,m)=>n+m.total,0),out.submitted);
  }
  assert.equal(out.submitted,out.linked+out.unlinked);
});
test("unknown zone interval crosses contact only when close",()=>{
  const rows={rfqQuotes:[{quoteId:"Q1",quoGmtCreate:"2025-01-01 00:00:02"}],messages:[marker]};
  assert.equal(first({...rows,inquiries:[ask]}).route,"rfq");
  assert.equal(first({...rows,inquiries:[{buyer,at:early}]}).reason,"time_zone_unknown");
});
test("intake and eight stages are unchanged in both modes",async()=>{
  const db=seed({inquiries:[ask],messages:[marker]});
  const before=await analyze(db);
  page(db,"rfqQuotes",[quote]);
  const after=await analyze(db);
  for(const mode of ["confirmed","inferred"]){
    assert.equal(after[mode].people[0].first,before[mode].people[0].first);
    assert.equal(after[mode].routeBuyers[0].route,"rfq");
    assert.equal(after.stageNames.length,8);
    assert.deepEqual(after[mode].values,before[mode].values);
  }
});

test("required quote fields and official provenance",()=>{
  const db=seed();
  assert.throws(()=>page(db,"rfqQuotes",[{quoteId:"Q"}]),/시각/);
  assert.throws(()=>page(db,"rfqQuotes",[{at:early}]),/견적번호/);
  assert.throws(()=>page(db,"rfqQuotes",[quote],{source:"rfq keyword"}),/출처/);
  assert.equal(first({messages:[{...reply,autoKnown:false}]}).reason,"auto_flag_unknown");
});
test("a page gap in the underlying messages cannot certify the first route",()=>{
  const db=seed({inquiries:[ask]});
  page(db,"messages",[reply],{complete:false});
  assert.equal(run(db).byBuyer.get(buyer).reason,"coverage_partial");
});
test("all missing tiers reconcile across known and unknown clocks",()=>{
  const out=run(seed({rfqQuotes:[quote,{quoteId:"Q2",at:"2024-02-29 23:00:00"}]}));
  for(const months of [out.months,out.kstMonths]){
    assert.equal(months.reduce((n,m)=>n+m.unknown,0),2);
    assert.ok(months.every(m=>m.unknown===m.total));
  }
  console.log("submissions",out.submitted,"linked",out.linked,"unlinked",out.unlinked,"source and KST totals 2");
});

test("late unproven or disputed quotes never override an earlier inquiry",()=>{
  for(const messages of [[],[marker,{...marker,buyer:"other"}]]){
    const b=first({inquiries:[{buyer,at:early}],messages,rfqQuotes:[{buyer,quoteId:"Q1",at:"2025-06-30 00:00:00"}]});
    assert.equal(b.route,"inquiry");
    assert.equal(b.laterContacts[0].reason,messages.length?"buyer_conflict":"missing_proof");
  }
  assert.equal(first({inquiries:[ask],rfqQuotes:[{...quote,buyer}]}).reason,"missing_proof");
});
test("zone-free inquiries, messages and orders span all possible offsets",()=>{
  const at="2026-03-01 03:00:00";
  for(const kind of ["inquiries","messages","orders"]){
    const rows={rfqQuotes:[{...quote,at:"2026-03-01 10:00:00",zone:"Asia/Seoul"}],messages:[marker]};
    rows[kind]=[...(rows[kind]??[]),{...reply,at}];
    assert.equal(first(rows).reason,"time_zone_unknown");
    rows[kind].at(-1).zone="UTC";
    assert.equal(first(rows).route,"rfq");
  }
});
test("quote identifiers reject unsafe numbers and non-scalar coercions",()=>{
  for(const quoteId of [2**53,1.5,true,{},["Q"]])assert.throws(()=>seed({rfqQuotes:[{...quote,quoteId}]}),/견적번호/);
  assert.equal(run(seed({rfqQuotes:[Number.MAX_SAFE_INTEGER,"9007199254740992","9007199254740993"].map(quoteId=>({...quote,quoteId}))})).submitted,3);
});

test("a history buyer hint alone cannot create a buyer",async()=>{
  const db=seed({rfqQuotes:[{...quote,buyer,approved:true}]});
  const report=await analyze(db);
  const out=run(db);
  assert.deepEqual([out.submitted,out.unlinked,out.unlinkedApproved,out.byBuyer.size],[1,1,1,0]);
  for(const mode of ["confirmed","inferred"])
    assert.deepEqual(report[mode].routeTotals,{buyers:0,qualified:0,purchase:0});
});
test("embedded offsets settle chronology without certifying the Korean month",()=>{
  for(const at of [early,"2025-01-01T09:00:00+09:00","2024-12-31T19:00:00-0500"]){
    const out=run(seed({rfqQuotes:[{quoteId:"Q1",at}],messages:[marker],inquiries:[{buyer,at:"2025-01-01T01:00:00Z"}]}));
    assert.equal(out.byBuyer.get(buyer).route,"rfq");
    assert.equal(out.submissions[0].kstMonth,"한국시간 미확정");
  }
});
test("message quote IDs cannot match by object or numeric coercion",()=>{
  for(const quoteId of [["Q1"],{},true,2**53,1.5]){
    const out=run(seed({rfqQuotes:[{...quote,quoteId:String(quoteId)}],messages:[{...marker,quoteId}]}));
    assert.equal(out.linked,0);
  }
  assert.equal(run(seed({rfqQuotes:[{...quote,quoteId:"7"}],messages:[{...marker,quoteId:7}]})).linked,1);
});
test("reject nonexistent calendar dates before applying offsets",()=>{
  for(const suffix of ["Z","+09:00"]){
    const out=run(seed({messages:[marker],rfqQuotes:[{...quote,at:"2025-02-30T00:00:00"+suffix}]}));
    assert.equal(out.submissions[0].sourceMonth,"월 미확인");
    assert.equal(out.byBuyer.get(buyer).route,"unknown");
  }
  assert.equal(run(seed({rfqQuotes:[{...quote,at:"2025-12-31T23:59:59-05:00"}]})).submissions[0].sourceMonth,"2025-12");
});
test("fractional wall seconds retain their order against UTC instants",()=>{
  for(const zone of ["UTC","+00:00"]){
    const rows={messages:[marker],inquiries:[{buyer,at:"2025-01-01T00:00:00.500Z"}]};
    for(const [fraction,expected] of [["9","inquiry"],["50","unknown"],["099","rfq"]])
      assert.equal(first({...rows,rfqQuotes:[{...quote,zone,at:"2025-01-01 00:00:00."+fraction}]}).route,expected);
  }
});
