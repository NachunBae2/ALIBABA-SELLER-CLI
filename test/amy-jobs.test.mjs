import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,writeFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {analysisRequest} from "../lib/amy/jobs.mjs";
import {localJudge} from "../lib/amy/local-judge.mjs";
import {empty} from "../lib/amy/ledger.mjs";
import {withStore} from "../lib/amy/store.mjs";
import {analyzeJob} from "../bin/amy-analysis.mjs";

async function fixture(t){
  const dir=await mkdtemp(join(tmpdir(),"amy-job-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const scope={account:"test-account",customer:"test-company"};
  const meta={from:"all",to:"all",observedAt:"2025-05-01T00:00:00Z"};
  const payment={id:"o",buyer:"b",currency:"EUR",minor:1,at:meta.observedAt};
  const pages=[{...meta,kind:"orders",rows:[payment]},
    {...meta,kind:"funds",rows:[{...payment,order:"o",type:"payment"}]}];
  const path=join(dir,"job.json");
  await writeFile(path,JSON.stringify({...scope,pages}));
  return {path,scope,dir,agent:{reports:dir,jobs:dir}};
}

test("server selects the job, browsing never runs it and missing judge holds paid buyers",async t=>{
  const {path,scope,dir,agent}=await fixture(t);
  assert.deepEqual(await analysisRequest(agent,{account:scope.account}),{customers:[scope.customer]});
  assert.equal((await analysisRequest(agent,scope)).state,"new");
  await assert.rejects(analysisRequest(agent,{...scope,customer:"other",path,action:"refresh"}));
  await assert.rejects(analysisRequest(agent,{...scope,account:"other",path,action:"refresh"}));
  await assert.rejects(analyzeJob(path,{reports:dir,expected:{...scope,customer:"other"}}));
  const run=await analysisRequest(agent,{...scope,path:"ignored",action:"refresh"});
  const view=await analysisRequest(agent,{...scope,run:run.id});
  assert.equal(view.confirmed.reviews.status,"연결 불가");
  assert.equal(view.confirmed.reviews.top10,undefined);
  assert.ok(!JSON.stringify(view).includes(dir));
  await withStore(dir,sql=>assert.deepEqual(sql.prepare("SELECT state FROM analysis_run").all().map(r=>r.state),["failed"]));
});

test("product judge rejects rehearsal origins, embedded credentials and inline keys",async t=>{
  const {dir,scope,path}=await fixture(t);
  const db=empty(scope.customer,scope.account);
  const config={baseUrl:"http://127.0.0.1:8000",model:"fixture"};
  const old=process.env.AMY_CHAT_ALLOW;
  process.env.AMY_CHAT_ALLOW="https://example.invalid";
  t.after(()=>{if(old==null)delete process.env.AMY_CHAT_ALLOW;else process.env.AMY_CHAT_ALLOW=old;});
  for(const invalid of [{baseUrl:"https://example.invalid"},{baseUrl:"http://127.0.0.1@example.invalid"},
    {baseUrl:"http://127.0.0.1.invalid"},{apiKey:"fixture"},{paid:true},{keyEnv:"bad-name!"}]){
    assert.throws(()=>localJudge({...config,...invalid},db));
  }
  await writeFile(path,JSON.stringify({...scope,judge:{...config,baseUrl:"https://example.invalid"}}));
  await assert.rejects(analyzeJob(path,{reports:dir}));
  await withStore(dir,sql=>assert.equal(sql.prepare("SELECT state FROM analysis_run").get().state,"failed"));
});

test("direct analysis CLI refuses a job outside SELLER_ACCOUNT before writing",async t=>{
  const {spawnSync}=await import("node:child_process");
  const {readdir}=await import("node:fs/promises");
  const {dir,path,scope}=await fixture(t);
  const run=account=>spawnSync(process.execPath,["bin/amy-analysis.mjs",path],{
    env:{...process.env,AMY_REPORTS:dir,SELLER_ACCOUNT:account},encoding:"utf8"
  });
  const denied=run("other");
  assert.equal(denied.status,1);
  assert.match(denied.stderr,/분석 실패/);
  assert.deepEqual(await readdir(dir),["job.json"]);
  assert.equal(run(scope.account).status,0);
});
