import test from "node:test";
import assert from "node:assert/strict";
import {empty,ingest} from "../lib/amy/ledger.mjs";
import {analyze,reviews} from "../lib/amy/report.mjs";
test("priority shortlist has independent quotas and preserves short groups",()=>{
 const rows=Array.from({length:12},(_,i)=>({id:i,purchase:i<9,orders:i<9?[{}]:[],qualified:true,
   repeat:i===8,label:{signals:["후속 문의","구체 수량","시한"]}}));
 const {top}=reviews(rows);
 assert.equal(top.length,8);
 assert.equal(top[0].id,8);
});
test("frozen previous results, refund reason and no message body in output",async()=>{
 const db=empty("test","shop");
 const add=(kind,id,extra)=>ingest(db,{customer:"test",account:"shop",kind,from:"all",to:"all",observedAt:"2024-02-01",
   rows:[{id,buyer:"fake-person",at:"2024-01-01",minor:20,currency:"EUR",...extra}]});
 add("orders","o",{sample:true});
 add("messages","m",{body:"hidden-fixture",format:"text",role:"buyer"});
 add("funds",1,{order:"o",type:"payment"});
 const a=await analyze(db);
 add("funds",2,{order:"o",type:"refund"});
 const b=await analyze(db);
 assert.deepEqual([a.confirmed.values.buyers,b.confirmed.values.buyers],[1,0]);
 assert.match(b.changes[0].reason,/refund/);
 assert.doesNotMatch(JSON.stringify(b),/hidden-fixture|fake-person/);
 assert.notDeepEqual(a.confirmed.insights,b.confirmed.insights);
});
