import test from "node:test";
import assert from "node:assert/strict";
import {finances,responses,marketing,reportHour} from "../lib/amy/metrics.mjs";
test("reportHour rejects nonexistent dates before timezone conversion",()=>{
 const invalid=["2025-02-29T00:00:00Z","2026-04-31T12:00:00+09:00"];
 assert.deepEqual(invalid.map(at=>reportHour(at,"Asia/Seoul")),[null,null]);
});
test("reportHour allows leap day to cross midnight and requires an offset and valid zone",()=>{
 const zone="Asia/Seoul";
 assert.equal(reportHour("2024-02-29T15:00:00Z",zone),"금 00시");
 assert.equal(reportHour("2024-03-01T00:00:00+09:00",zone),"금 00시");
 assert.equal(reportHour("2024-03-01T00:00:00",zone),null);
 assert.equal(reportHour("2024-03-01T00:00:00Z","Invalid/Zone"),null);
});
test("invalid ad date leaves the row and totals intact with an unknown hour",()=>{
 const row={kind:"ads",ref:1,at:"2025-02-29T00:00:00Z",zone:"Asia/Seoul",
   currency:"USD",costMinor:1200,clicks:3,actions:[{type:"inquiry",event:"i",buyer:"a"}]};
 const [group]=marketing([row]);
 assert.equal(group.details.length,1);
 for(const item of [group,group.details[0]]){
   assert.deepEqual(item.refs,[1]);
   assert.equal(item.cost,1200);
   assert.equal(item.clicks,3);
   assert.equal(item.people,1);
 }
 assert.equal(group.details[0].hour,null);
});
test("split payment, inclusive support, late partial and full refunds, currency mismatch",()=>{
 const rows=[{kind:"orders",id:"o",buyer:"a",currency:"EUR",at:"2023-01-01",zone:"UTC"}];
 const add=(type,minor,id,currency="EUR")=>rows.push({kind:"funds",order:"o",id,ref:id,type,minor,currency,at:"2023-01-02",zone:"Asia/Seoul"});
 add("payment",10,1);add("payment",10,1);add("payment",15,2);add("receipt",30,3);add("subsidy",5,4);add("refund",20,5);
 const o=finances(rows).orders[0];
 assert.deepEqual([o.paid,o.received,o.balance,o.zone,o.paidZone,o.at,o.paidAt],[25,30,10,"UTC","Asia/Seoul","2023-01-01","2023-01-02"]);
 assert.deepEqual(finances(rows).repeat,[]);
 add("refund",10,6);
 assert.deepEqual(finances(rows).buyers,[]);
 add("payment",55,7,"USD");
 assert.equal(finances(rows).unmatched.length,7);
});
test("automatic only, unanswered, consecutive questions and first reply",()=>{
 const m=(role,n,auto=false)=>({role,kind:"messages",format:"text",buyer:"x",auto,at:new Date(n*60000).toISOString(),topics:n===4?["가격"]:["가격","운임"]});
 const rows=[m("buyer",1),m("seller",2,true),m("buyer",3)];
 assert.equal(responses(rows).median,null);
 const r=responses([...rows,m("seller",4),m("buyer",5)]);
 assert.deepEqual([r.median,r.samples.length,r.pending.length,r.delayed,r.autos.length,r.samples[0].missing],[3,1,1,0,1,["운임"]]);
});
test("duplicate ad credit, inquiry chat union, missing and zero denominator",()=>{
 const row={kind:"ads",costMinor:8,currency:"USD",clicks:0,actions:[{event:"e",buyer:"a",type:"chat"},{event:"e",buyer:"a",type:"inquiry"}]};
 const [m]=marketing([{...row,ref:1},{...row,ref:2}],["a"],["a"]);
 assert.deepEqual([m.cpc,m.ctr,m.inquiries,m.chats,m.people,m.purchases,m.overlap],[null,null,1,1,1,1,1]);
});
test("empty ad actions count zero people for the group and each detail",()=>{
 const [m]=marketing([{kind:"ads",ref:1,actions:[]},{kind:"ads",ref:2,actions:[]}]);
 assert.deepEqual([m.people,...m.details.map(d=>d.people)],[0,0,0]);
});
test("missing ad actions leave only the measured empty detail at zero",()=>{
 const [m]=marketing([{kind:"ads",ref:1,actions:[]},{kind:"ads",ref:2}]);
 assert.deepEqual([m.people,...m.details.map(d=>d.people)],[null,0,null]);
});
test("unlinked and conflicting inquiries leave people unknown",()=>{
 const inquiry={type:"inquiry",event:"e"};
 const [unlinked]=marketing([{kind:"ads",ref:1,actions:[inquiry]}]);
 assert.deepEqual([unlinked.inquiries,unlinked.people,unlinked.details[0].people],[1,null,null]);
 const [conflict]=marketing([{kind:"ads",ref:1,actions:[{...inquiry,buyer:"a"}]},
   {kind:"ads",ref:2,actions:[{...inquiry,buyer:"b"}]}]);
 assert.deepEqual([conflict.inquiries,conflict.people,...conflict.details.map(d=>d.people)],[0,null,null,null]);
});
