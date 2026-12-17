import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,mkdir,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {analyzeJob} from "../bin/amy-analysis.mjs";
import {dashboard} from "../lib/amy/publish.mjs";
import {collect,current,empty,scopeKey} from "../lib/amy/ledger.mjs";

import {withStore} from "../lib/amy/store.mjs";
import {finances} from "../lib/amy/metrics.mjs";

const scope={account:"sample",customer:"fixture"};
const page={kind:"orders",from:"2024-01-01",to:"2024-01-31",refresh:true};
const all=[{complete:true}];
for(const [name,completeness,count,extra={}] of [
  ["file",all,1],["missing",undefined,2],["empty",[],2],
  ["failed",[...all,{complete:false}],2],["dump",all,1],
  ["partial",[{complete:true,start:"2024-01-15",end:page.to}],2],
  ["opt out",all,2,{complete:false}]
])test("refresh "+name,async()=>{
  const dir=await mkdtemp(join(tmpdir(),"orders-"));
  const save=(path,value)=>writeFile(join(dir,path),JSON.stringify(value)+"\n");
  await mkdir(join(dir,"raw"));
  await save("manifest.json",scope);
  for(const ids of [["A","B"],["A"]]){
    const rows=ids.map(id=>({id,buyer:id,at:"2024-01-02T00:00:00Z",currency:"EUR",minor:100}));
    await save("report.json",{rows,completeness:ids.length===2?all:completeness});
    await save("raw/misc-orders-list.jsonl",{json:{code:0,data:{pagination:{totalRecord:ids.length},
      data:ids.map(id=>({baseInfo:{id,createTime:"2024-01-02"},paymentInfo:{currency:"EUR",totalAmount:{number:"1"}}}))}}});
    const source=name==="dump"?{dump:"."}:{file:"report.json"};
    await save("job.json",{...scope,pages:[{...page,...source,...extra,observedAt:ids.length===2?"2024-02-01T00:00Z":"2024-02-02T00:00Z"}]});
    await analyzeJob(join(dir,"job.json"),{reports:dir});
    const data=await dashboard(dir,scope.account,scope.customer);
    const p=data.coverage.find(p=>p.kind==="orders");
    assert.equal(p.state,name==="failed"&&ids.length===1?"조회 실패":"확보");
    const history=await withStore(dir,sql=>sql.prepare("SELECT payload FROM ledger_page WHERE scope=? ORDER BY seq")
      .all(scopeKey(scope.customer,scope.account)).map(row=>JSON.parse(row.payload)));
    const expected=ids.length===2?2:count;
    assert.equal(finances(current({history})).orders.length,expected);
    // The order dump does not carry a linked buyer for funnel attribution.
    if(name!=="dump")assert.equal(data.confirmed.values["주문서"],expected);
  }
});
test("collect respects report completeness",async()=>{
  const db=empty(scope.customer,scope.account);
  for(const ids of [["A","B"],["A"]])await collect(db,[{...scope,...page}],()=>({rows:ids.map(id=>({id})),completeness:all}));
  assert.deepEqual(current(db).map(r=>r.id),["A"]);
});
test("manual flags cannot replace missing report checks",async()=>{
  for(const checks of [[],undefined]){
    const db=empty(scope.customer,scope.account);
    for(const ids of [["A","B"],["A"]]){
      await collect(db,[{...scope,...page,complete:true}],()=>({
        rows:ids.map(id=>({id})),completeness:checks
      }));
    }
    assert.deepEqual(current(db).map(r=>r.id),["A","B"]);
  }
});
