import test from "node:test";
import assert from "node:assert/strict";
import {empty, hash, ingest} from "../lib/amy/ledger.mjs";
import {analyze, reviews} from "../lib/amy/report.mjs";
import {purposes} from "../lib/amy/funnel.mjs";
import {screeningIdentity} from "../workspace/amy-view.js";

const day = n => new Date(Date.UTC(2025,0,n)).toISOString();
const order = (ref,n) => ({ref, balance:100, events:[
  {ref:ref+"-pay",at:day(n),type:"payment",minor:100}
]});
function member(id, opts={}) {
  const {orders=[],qualified=true,signals=[],stages=[],when=1} = opts;
  return {id,orders,qualified,purchase:orders.some(o=>o.balance>0),repeat:orders.length>1,
    label:{qualified,primary:qualified?purposes[0]:null,verdict:"confirmed",
      evidence:"purpose-"+id,evidenceAt:day(when),signals,stages}};
}
const stage = (n,when,verdict="confirmed") => ({stage:n,ref:"event-"+n,at:day(when),verdict,sentence:2});
// A completed non-business classification still allows ledger-only payment points.
const assessed={model:"fixture",anonymize:s=>s,decide:({events})=>({
  verdict:"confirmed",qualified:false,primary:null,secondary:[],evidence:events[0].ref,signals:[],
  stages:[],conditions:[],request:"",reply:"",summary:"",gap:"",next:""
})};
const candidate = m => reviews([m]).candidates[0];

test("screening union counts a qualified purchaser once and distribution reconciles",()=>{
  const both=member("both",{orders:[order("o",2)]});
  const unqualified=member("buyer",{qualified:false,orders:[order("p",2)]});
  const {candidates,distribution}=reviews([both,member("valid"),both,unqualified,member("none",{qualified:false})]);
  assert.deepEqual(candidates.map(m=>m.id),["both","valid","buyer"]);
  assert.deepEqual(distribution,[{score:55,count:1},{score:35,count:1},{score:20,count:1}]);
  assert.equal(distribution.reduce((n,g)=>n+g.count,0),candidates.length);
});

test("100 points only with six confirmed facts, no inferred credit or premature reaction",()=>{
  const m=member("all",{orders:[order("o",3),order("p",6)],stages:[stage(4,2),stage(7,4),stage(8,5)]});
  const full=candidate(m);
  assert.equal(full.score,100);
  assert.deepEqual(full.points.map(p=>p.earned),[35,15,20,10,10,10]);
  assert.ok(full.points.every(p=>p.evidence.every(e=>e.ref&&e.at)));
  assert.deepEqual(full.points[5].evidence.map(e=>e.order),["o","p"]);
  assert.equal(full.points[4].evidence[0].sentence,2);
  m.label.stages[2].verdict="inferred";
  assert.equal(candidate(m).score,90);
  m.label.stages=[stage(4,2,"inferred"),stage(7,2),stage(8,8,"inferred")];
  assert.equal(candidate(m).score,65);
  m.label.verdict="inferred";
  assert.equal(candidate(m).score,30);
  m.orders[0].events=[];
  m.orders[1].events[0].ref=null;
  assert.equal(candidate(m).score,0);
});

test("order deduplication, split payment, partial and late full refunds refresh the screening",async()=>{
  const db=empty("fixture","sample");
  const add=(kind,id,n,extra={})=>ingest(db,{account:db.account,customer:db.customer,
    observedAt:day(n),kind,from:"all",to:"all",
    rows:[{id,buyer:"fiction",at:day(n),minor:100,currency:"EUR",...extra}]});
  add("orders","order1",1);
  add("orders","order1",1);
  add("funds","splitA",2,{order:"order1",type:"payment"});
  add("funds","splitB",3,{order:"order1",type:"payment"});
  const score=async()=> (await analyze(db,{judge:assessed})).confirmed.reviews.top10[0]?.score;
  assert.equal(await score(),20);
  add("orders","order2",4);
  add("funds","receive",5,{order:"order2",type:"receipt"});
  add("funds","partial",6,{order:"order2",type:"refund",minor:25});
  assert.equal(await score(),30);
  add("funds","final",7,{order:"order2",type:"refund",minor:75});
  assert.equal(await score(),20);
  add("funds","full",8,{order:"order1",type:"refund",minor:200});
  assert.equal(await score(),undefined);
});

test("score precedes active dates, then last buyer date and anonymous ID for ties", () => {
  const activity = (id, when, buyerMessageDays, lastBuyerDate) => ({
    ...member(id, {when}), buyerMessageDays, lastBuyerDate
  });
  const rows = [
    activity("a", 9, 1, "2025-01-09"),
    activity("z", 1, 3, "2025-01-03"),
    activity("c", 7, 2, "2025-01-06"),
    activity("d", 3, 2, "2025-01-07"),
    activity("b", 2, 2, "2025-01-07"),
    member("higher", {stages:[stage(4,1)]})
  ];
  for (const input of [rows, rows.toReversed()]) {
    assert.deepEqual(reviews(input).top10.map(m=>m.id), ["higher","z","b","d","c","a"]);
  }
});

test("tied purchasers count direct buyer dates across rooms at KST midnight and ignore same-day time", async () => {
  const db = empty("fixture","sample");
  const meta = {account:db.account, customer:db.customer, from:"all", to:"all", observedAt:day(25)};
  const id = buyer => hash([db.scope, buyer]).slice(0,12);
  const buyers = ["many","early","late","single","inactive"];
  const [first, second] = buyers.slice(1,3).sort((a,b)=>id(a).localeCompare(id(b)));
  ingest(db, {...meta,kind:"orders", rows:buyers.map(buyer=>({id:buyer,buyer,at:day(1),currency:"EUR"}))});
  ingest(db, {...meta,kind:"funds", rows:buyers.map((buyer,i)=>({
    id:buyer,order:buyer,type:"payment",at:day(2+i),currency:"EUR",minor:100
  }))});
  const rows = [];
  const send = (buyer, at, extra={}) => rows.push({
    id:rows.length+1,buyer,at,cid:"one",role:"buyer",format:"text",body:"fixture",...extra
  });
  send("many","2025-01-02T14:59:59Z");
  send("many","2025-01-02T15:00:00Z");
  send("many",day(4));
  for (const buyer of [first,second]) send(buyer,day(2));
  send(first,"2025-01-07T00:00:00+09:00");
  send(second,"2025-01-07T23:59:00+09:00");
  send("single","2025-01-08T15:00:00Z");
  send("single",day(9),{cid:"two"});
  send("single",day(9));
  for (const buyer of ["single","inactive"]) {
    send(buyer,day(10),{auto:true});
    send(buyer,day(11),{format:"system"});
    send(buyer,day(12),{body:"  \n "});
    send(buyer,day(13),{body:null});
    send(buyer,day(14),{role:"seller"});
    send(buyer,day(15),{role:"system"});
  }
  ingest(db,{...meta,kind:"messages",rows:rows.reverse()});
  const run = await analyze(db,{judge:assessed});
  for (const view of [run.confirmed,run.inferred]) {
    const list = view.reviews.top10;
    assert.ok(list.every(m=>m.score===20));
    assert.deepEqual(list.map(m=>m.id),["many",first,second,"single","inactive"].map(id));
    assert.deepEqual(list.map(m=>m.buyerMessageDays),[3,2,2,1,0]);
    assert.deepEqual(list.map(m=>m.lastBuyerDate),["2025-01-04","2025-01-07","2025-01-07","2025-01-09",null]);
  }
});

test("top ten is unrestricted while separate 5+5 uses existing eligibility",()=>{
  const paid=Array.from({length:12},(_,i)=>member("p"+i,{orders:[order("o"+i,2)],signals:["후속 문의"]}));
  const open=Array.from({length:8},(_,i)=>member("n"+i,{signals:["구체 수량","시한"]}));
  const {top10,top}=reviews([...paid,...open,member("no-signal")]);
  assert.equal(top10.length,10);
  assert.ok(top10.every(m=>m.purchase));
  assert.equal(top.filter(m=>m.purchase).length,5);
  assert.equal(top.filter(m=>!m.ordered).length,5);
  assert.ok(!top.some(m=>m.id==="no-signal"));
});

test("confirmed-only evidence in both modes comes from the actual member timeline",async()=>{
  const db=empty("fixture","sample");
  ingest(db,{account:db.account,customer:db.customer,observedAt:day(10),kind:"messages",from:"all",to:"all",
    rows:[1,2,3].map(n=>({id:n,buyer:"fiction",at:day(n),role:"buyer",format:"text",body:"fixture"}))});
  const judge={model:"fixture",anonymize:s=>s,decide:({events})=>({
    verdict:"confirmed",qualified:true,primary:purposes[0],secondary:[],evidence:events[0].ref,
    signals:[],conditions:[],request:"",reply:"",summary:"",gap:"",next:"",
    stages:[{stage:4,ref:events[1].ref,sentence:1,verdict:"confirmed",reason:"fixture"},
      {stage:8,ref:events[2].ref,sentence:1,verdict:"inferred",reason:"fixture"}]
  })};
  const run=await analyze(db,{judge});
  for(const view of [run.confirmed,run.inferred]){
    const row=view.reviews.top10[0];
    assert.equal(row.score,50);
    assert.equal(row.lastBuyerDate,"2025-01-03");
    assert.equal(row.points[1].evidence[0].at,day(2));
    assert.equal(row.points[0].evidence[0].ref,view.people[0].label.evidence);
    assert.equal(row.points[0].evidence[0].at,day(1));
  }
});

test("official grade and member country never fall back to shipping country or a low grade",()=>{
  assert.deepEqual(screeningIdentity({country:"jp",level:"L0",observed:day(2)}),
    {country:"🇯🇵 JP",level:"L0",date:"2025-01-02"});
  for(const country of ["미상","ZZ",null,"unknown",""]){
    assert.deepEqual(screeningIdentity({country,shipping:"DE",level:null,observed:day(3)}),
      {country:"미확인",level:"미확인",date:"2025-01-03"});
  }
  assert.equal(screeningIdentity({}).date,"미확인");
});

test("purchaser with missing order date remains in screening without an invented month",async()=>{
  const db=empty("fixture","sample");
  const meta={account:db.account,customer:db.customer,from:"all",to:"all",observedAt:day(4)};
  ingest(db,{...meta,kind:"orders",rows:[{id:"o",buyer:"fiction",currency:"EUR"}]});
  ingest(db,{...meta,kind:"funds",rows:[{id:"p",order:"o",at:day(3),currency:"EUR",minor:75,type:"payment"}]});
  const {confirmed}=await analyze(db,{judge:assessed});
  assert.equal(confirmed.people.length,0);
  assert.equal(confirmed.reviews.undated[0].month,null);
  assert.deepEqual(confirmed.reviews.distribution,[{score:20,count:1}]);
});

test("Alibaba UK is displayed as GB without changing the source or accepting other aliases", () => {
  const raw = {country:"UK"};
  assert.equal(screeningIdentity(raw).country, "🇬🇧 GB");
  assert.equal(raw.country, "UK");
  for (const country of [" uk ", "GB"]) {
    assert.equal(screeningIdentity({country}).country, "🇬🇧 GB");
  }
  for (const country of ["EU", "UKR", "ZZ", "XX"]) {
    assert.equal(screeningIdentity({country}).country, "미확인");
  }
});

test("one review hold is counted once and never ranked on two paid orders alone",()=>{
  const failed={...member("hold",{orders:[order("a",1),order("b",2)],signals:["후속 문의"]}),
    state:"검토 필요",failureCode:"bad_json"};
  const result=reviews([failed,failed,member("ready")]);
  assert.equal(result.warning,"불완전(AI 판정 1명 실패: bad_json 1명)");
  assert.deepEqual(result.pending,[{id:"hold",status:"판정 실패",rank:"보류",failureCode:"bad_json"}]);
  assert.deepEqual(result.top10.map(c=>c.id),["ready"]);
  assert.deepEqual(result.top,[]);
  const all=reviews([failed]);
  assert.equal(all.status,"연결 불가");
  assert.ok(!("top10" in all || "top" in all || "distribution" in all));
  assert.equal(reviews([failed,member("personal",{qualified:false})]).status,"불완전");
});
