import test from "node:test";
import assert from "node:assert/strict";
import {classify,flows,paths,purposes,amyJudge} from "../lib/amy/funnel.mjs";
import {empty,ingest,current} from "../lib/amy/ledger.mjs";
import {finances} from "../lib/amy/metrics.mjs";
test("direct route, unpaid is not exit, latest unknown, KST, no inferred backfill",async()=>{
 const db=empty("lab","store");
 function add(kind,rows,observedAt="2024-02-01"){
   ingest(db,{kind,rows,account:"store",customer:"lab",from:"all",to:"all",observedAt});
 }
 const e={buyer:"f",id:1,at:"2024-01-01T18:00Z"};
 add("messages",[{...e,format:"text",role:"buyer",body:"private"}]);
 add("orders",[{...e,at:"2024-01-03",sample:true}]);
 add("profiles",[{...e,level:"L1"}]);
 add("profiles",[{...e,level:null}],"2024-02-02");
 let calls=0;
 const judge={model:"fixture",anonymize:s=>s.replace("private","masked"),async decide({events}){
   calls++;
   if(calls===1)throw Error();
   assert.equal(events[0].text,"masked");
   return {verdict:"confirmed",primary:purposes[0],secondary:[],qualified:true,evidence:events[0].ref,
     stages:[{stage:3,ref:events[0].ref,verdict:"inferred",sentence:1,reason:"fixture"}],
     conditions:[],signals:[],request:"",reply:"",summary:"",gap:"",next:""};
 }};
 const run=rules=>classify(db,current(db),finances(current(db)),{rules,judge});
 assert.equal((await run())[0].state,"실패");
 const members=await run();
 const [m]=paths(members,"2024-04-01");
 assert.deepEqual([m.state,m.lastKST,m.level,m.exit,m.path.map(e=>e.stage)],["완료","2024-01-02 03:00","미확인",null,[1,5]]);
 assert.deepEqual(flows([m]),[{from:1,to:5,all:1,qualified:1}]);
 assert.equal(paths(members,"2024-04-01",{inferred:true})[0].path.length,3);
 await run();
 assert.equal(calls,2);
 await run("v2");
 add("funds",[{...e,order:1,currency:"USD",minor:1,type:"refund"}]);
 await run("v2");
 assert.equal(calls,4);
 assert.equal(Object.keys(db.cache).length,3);
 assert.equal(amyJudge({model:"external"}),null);
});

test("unverified event rejected, correction bound to input and rules",async()=>{
 const db=empty("test","sample");
 ingest(db,{account:"sample",customer:"test",kind:"messages",from:"all",to:"all",observedAt:"2025-01-01",
   rows:[{buyer:"fiction",id:"m",role:"buyer",format:"text",body:"fiction",at:"2024-12-01"}]});
 const rows=current(db),finance=finances(rows);
 const label={verdict:"confirmed",primary:purposes[1],secondary:[],qualified:true,evidence:"absent",
   stages:[],conditions:[],signals:[],request:"",reply:"",summary:"",gap:"",next:""};
 const judge={model:"fixture",anonymize:s=>s,decide:async()=>label};
 const [m]=await classify(db,rows,finance,{judge});
 assert.equal(m.state,"검토 필요");
 assert.equal(m.failureCode,"schema");
 assert.deepEqual(m.schemaFields,["evidence"]);
 const corrections=[{id:m.id,inputHash:m.inputHash,rules:"v1",at:"2025-02-01",label:{...label,evidence:rows[0].ref}}];
 const [reviewed]=await classify(db,rows,finance,{corrections});
 assert.equal(reviewed.reviewedAt,"2025-02-01");
 assert.equal((await classify(db,rows,finance,{corrections,rules:"v2"}))[0].state,"미판정");
});
