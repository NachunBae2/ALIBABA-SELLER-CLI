import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,mkdir,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {analyzeJob} from "../bin/amy-analysis.mjs";
import {dashboard} from "../lib/amy/publish.mjs";
import {collect,current,empty,update} from "../lib/amy/ledger.mjs";
import {finances} from "../lib/amy/metrics.mjs";

const scope={customer:"fixture",account:"sample"};
const page={kind:"orders",from:"2024-01-01",to:"2024-01-31",refresh:true};
const checked={completeness:[{complete:true,from:page.from,to:page.to}]};
const order=id=>({id,buyer:id,at:"2024-01-02T00:00Z",currency:"EUR",minor:100});
for(const [name,flags,state] of [
  ["unknown",{},"조회 실패"],["verified",checked,"실제 0"],["partial",{complete:false},"조회 실패"],
  ["verified dump",{},"실제 0"],["recovery",{},"조회 실패"]
])test("empty report refresh: "+name,async()=>{
  const dir=await mkdtemp(join(tmpdir(),"empty-orders-"));
  const save=(path,value)=>writeFile(join(dir,path),JSON.stringify(value)+"\n");
  const run=async(day,rows,extra={},dump=false)=>{
    await save("report.json",{rows,...extra});
    await save("job.json",{...scope,pages:[{...page,...(dump?{dump:"."}:{file:"report.json"}),
      observedAt:"2024-02-0"+day+"T00:00Z"}]});
    await analyzeJob(join(dir,"job.json"),{reports:dir});
  };
  await run(1,[order("A")]);
  await mkdir(join(dir,"raw"));
  await save("manifest.json",scope);
  await save("raw/misc-orders-list.jsonl",{json:{code:0,data:{pagination:{totalRecord:0},data:[]}}});
  await run(2,[],flags,name==="verified dump");
  if(name==="recovery")await run(3,[order("B")],checked);
  const data=await dashboard(dir,scope.account,scope.customer);
  const ids=name.startsWith("verified")?[]:[name==="recovery"?"B":"A"];
  assert.equal(data.coverage.find(p=>p.kind==="orders").state,name==="recovery"?"확보":state);
  assert.equal(data.confirmed.values["주문서"],ids.length);
  await update(dir,scope.customer,scope.account,db=>{
    const orders=finances(current(db)).orders;
    assert.deepEqual(orders.map(o=>o.id),ids);
    assert.equal(orders.reduce((n,o)=>n+o.minor,0),ids.length*100);
    return {};
  });
});
test("collect retains orders until zero is confirmed",async()=>{
  const db=empty(scope.customer,scope.account);
  const run=result=>collect(db,[{...scope,...page}],()=>result);
  await run({rows:[order("A")]});
  await run({rows:[]});
  await run({rows:[]});
  assert.deepEqual(current(db).map(r=>r.id),["A"]);
  await run({state:"실제 0",rows:[]});
  assert.deepEqual(current(db),[]);
});
test("dump without completeness retains the previous profile",async()=>{
  const dir=await mkdtemp(join(tmpdir(),"empty-profiles-"));
  const save=(path,value)=>writeFile(join(dir,path),JSON.stringify(value)+"\n");
  await mkdir(join(dir,"raw"));
  await save("manifest.json",scope);
  await save("raw/inquiries.jsonl",{replay:{kind:"inquiry"},json:{list:[]}});
  await save("profiles.json",{rows:[{id:"P"}]});
  for(const [day,source] of [[1,{file:"profiles.json"}],[2,{dump:"."}]]){
    await save("job.json",{...scope,pages:[{...page,kind:"profiles",...source,observedAt:"2024-02-0"+day+"T00:00Z"}]});
    await analyzeJob(join(dir,"job.json"),{reports:dir});
  }
  await update(dir,scope.customer,scope.account,db=>{
    assert.deepEqual(current(db).map(r=>r.id),["P"]);
    assert.equal(Object.values(db.pages)[0].state,"조회 실패");
    return {};
  });
});
