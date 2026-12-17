import test from "node:test";
import assert from "node:assert/strict";
import {readFile,writeFile,stat} from "node:fs/promises";
import {join} from "node:path";
import {sandbox} from "../scripts/amy-e2e.mjs";
import {analysisRequest} from "../lib/amy/jobs.mjs";
import {dashboard} from "../lib/amy/publish.mjs";
import {withStore} from "../lib/amy/store.mjs";
import {analyzeJob} from "../bin/amy-analysis.mjs";
import {scopeKey} from "../lib/amy/ledger.mjs";

test("product CLI and dashboard share SQLite snapshots, evidence, attribution and scoped cache",async t=>{
  const fixture=await sandbox();
  t.after(()=>fixture.close());
  const {agent,reports,paths,requests,account,secret}=fixture;
  const customer="가상 A",scope=scopeKey(customer,account);
  const request=options=>analysisRequest(agent,{account,customer,...options});
  assert.equal((await request({})).state,"new");
  assert.equal(requests.length,0);
  const first=await analyzeJob(paths[customer],{reports});
  assert.equal(requests.length,15);
  for(const req of requests){
    assert.ok(req.authorized);
    assert.equal(req.url,"/v1/chat/completions");
    assert.doesNotMatch(req.raw,/SyntheticContact|example.invalid|555 010|가상 A|bulk-m1|quote-0/);
  }
  const a=await request({run:first.id});
  assert.equal(a.state,"완료");
  const {people,values,ads,reviews}=a.confirmed;
  assert.deepEqual(a.stageNames.map(k=>values[k]),[15,0,0,14,6,6,6,1]);
  assert.equal(a.inferred.values[a.stageNames[7]],2);
  assert.equal(values.qualified,14);
  assert.equal(reviews.top10.length,10);
  assert.equal(reviews.top.length,10);
  for(const country of ["JP","DE","미상"])assert.equal(people.filter(m=>m.country===country).length,5);
  assert.deepEqual([ads[0].people,ads[0].qualified,ads[0].purchases],[15,14,6]);
  const links=a.attribution[ads[0].refs[0]];
  assert.equal(links.length,15);
  assert.ok(links.every(l=>people.some(m=>m.id===l.buyer)));
  const second=await request({action:"refresh"});
  assert.notEqual(first.id,second.id);
  assert.equal(requests.length,15);
  assert.equal((await request({})).id,second.id);
  assert.deepEqual(await request({run:first.id}),a);
  const b=await request({customer:"가상 B",action:"refresh"});
  assert.equal(requests.length,16);
  assert.equal((await request({customer:"가상 B"})).confirmed.people.length,1);
  await assert.rejects(request({customer:"가상 B",run:first.id}));
  await assert.rejects(request({run:b.id}));
  await assert.rejects(dashboard(reports,"other",customer,first.id));
  const failed=await request({customer:"가상 C",action:"refresh"});
  assert.equal(requests.length,17);
  const denied=await request({customer:"가상 C"});
  assert.deepEqual(denied.failureCounts,{auth:15});
  assert.equal(denied.confirmed.reviews.status,"연결 불가");
  assert.equal(denied.confirmed.reviews.top10,undefined);
  await withStore(reports,sql=>{
    assert.deepEqual(sql.prepare("PRAGMA foreign_key_check").all(),[]);
    for(const [table,n] of Object.entries({analysis_run:2,buyer_snapshot:30,label_cache:15,marketing_fact:2,attribution:30})){
      assert.equal(sql.prepare("SELECT count(*) n FROM "+table+" WHERE scope=?").get(scope).n,n);
    }
    const state=id=>sql.prepare("SELECT state FROM analysis_run WHERE run=?").get(id).state;
    assert.equal(state(first.id),"ready");
    assert.equal(state(failed.id),"failed");
    assert.equal(sql.prepare("SELECT sum(total) n FROM monthly_country WHERE scope=? AND run=? AND stage=1").get(scope,second.id).n,15);
    const row=reviews.top10[0];
    for(const point of row.points.filter(p=>["purpose","negotiation","response","bulk"].includes(p.key))){
      assert.ok(sql.prepare("SELECT event FROM evidence WHERE scope=? AND run=? AND buyer=? AND raw_ref=?").get(scope,second.id,row.id,point.evidence[0].ref));
    }
  });
  const file=join(reports,"amy.sqlite");
  // Windows stat does not expose POSIX owner/group/other permissions.
  if (process.platform !== "win32") {
    assert.equal((await stat(file)).mode&0o777,0o600);
  }
  assert.ok(!(await readFile(file)).includes(secret));
  assert.ok(!JSON.stringify([a,denied]).includes(secret));
});

test("partial judgments remain held, cache only completed buyers and retry unresolved inputs",async t=>{
  const f=await sandbox();
  t.after(()=>f.close());
  const path=f.paths["가상 A"];
  const job=JSON.parse(await readFile(path,"utf8"));
  job.judge.model="partial";
  await writeFile(path,JSON.stringify(job));
  const first=await analyzeJob(path,{reports:f.reports});
  const view=await dashboard(f.reports,f.account,job.customer);
  assert.equal(view.confirmed.reviews.status,"불완전");
  assert.equal(view.confirmed.reviews.pending.length,6);
  assert.equal(view.confirmed.reviews.top10.length,8);
  await withStore(f.reports,sql=>assert.equal(sql.prepare("SELECT state FROM analysis_run WHERE run=?").get(first.id).state,"partial"));
  await analyzeJob(path,{reports:f.reports});
  assert.equal(f.requests.length,21);
});

test("late refund relabels one buyer and leaves old ledger evidence and versioned labels intact",async t=>{
  const f=await sandbox();
  t.after(()=>f.close());
  const customer="가상 A",path=f.paths[customer];
  const execute=()=>analyzeJob(path,{reports:f.reports});
  const first=await execute();
  const job=JSON.parse(await readFile(path,"utf8"));
  job.pages.push({kind:"funds",from:"2025-05-01",to:"2025-05-31",observedAt:"2025-06-03T00:00Z",
    rows:[{id:"late",buyer:"visit",order:"visit-o0",type:"refund",at:"2025-06-02T01:00Z",minor:2000,currency:"EUR"}]});
  await writeFile(path,JSON.stringify(job));
  const second=await execute();
  assert.equal(f.requests.length,16);
  const read=id=>dashboard(f.reports,f.account,customer,id);
  assert.equal((await read(first.id)).confirmed.values.buyers,6);
  assert.equal((await read(second.id)).confirmed.values.buyers,5);
  job.rules="v2";
  await writeFile(path,JSON.stringify(job));
  await execute();
  assert.equal(f.requests.length,31);
  await withStore(f.reports,sql=>{
    const n=sql.prepare("SELECT count(*) n FROM evidence WHERE run=? AND kind=?");
    assert.equal(n.get(first.id,"payment").n,7);
    assert.equal(n.get(first.id,"refund").n,0);
    assert.equal(n.get(second.id,"refund").n,1);
    const cache=sql.prepare("SELECT count(*) n FROM label_cache WHERE rules=?");
    assert.equal(cache.get("v1").n,16);
    assert.equal(cache.get("v2").n,15);
  });
});

test("SQLite replay preserves dropped counts and ledger stages without storing rejected stage content",async t=>{
  const f=await sandbox();
  t.after(()=>f.close());
  const path=f.paths["가상 B"];
  const job=JSON.parse(await readFile(path,"utf8"));
  job.judge.model="stage-variants";
  await writeFile(path,JSON.stringify(job));
  for(let i=0;i<2;i++){
    const {id}=await analyzeJob(path,{reports:f.reports});
    const view=await dashboard(f.reports,f.account,job.customer,id);
    assert.equal(view.droppedStageCount,2);
    assert.equal(view.confirmed.people[0].state,"완료");
    assert.deepEqual(view.confirmed.people[0].path.filter(e=>[5,6].includes(e.stage)).map(e=>e.origin),["ledger","ledger"]);
    assert.equal(view.confirmed.reviews.top10[0].score,100);
  }
  assert.equal(f.requests.length,1);
  assert.ok(!(await readFile(join(f.reports,"amy.sqlite"))).includes("discarded-fixture-text"));
});

test("impactful drops hold both purchase groups with evidence, duplicate confirmation and mismatches keep existing rules",async t=>{
  const f=await sandbox();
  t.after(()=>f.close());
  const customer="가상 D";
  const path=f.paths[customer];
  for(let i=0;i<2;i++){
    const {id}=await analyzeJob(path,{reports:f.reports});
    const run=await dashboard(f.reports,f.account,customer,id);
    assert.equal(run.state,"부분 결과");
    assert.equal(run.droppedStageCount,3);
    assert.equal(run.signalMismatches.length,2);
    assert.ok(run.signalMismatches.every(m=>m.kind==="신호-단계 불일치"));
    for(const {people,reviews} of [run.confirmed,run.inferred]){
      const held=people.filter(m=>m.reviewHold);
      assert.equal(held.length,2);
      assert.deepEqual(held.map(m=>m.purchase).sort(),[false,true]);
      for(const m of held){
        assert.equal(m.reviewHold,"보류(검토 필요: 항목 제외 1개)");
        assert.equal(m.state,"검토 필요");
        assert.ok(m.label.evidence);
        assert.ok(reviews.pending.some(p=>p.id===m.id && p.reviewHold===m.reviewHold));
        assert.ok(![...reviews.top10,...reviews.top,...reviews.candidates].some(c=>c.id===m.id));
      }
      assert.equal(reviews.distribution.reduce((s,g)=>s+g.count,0),12);
      const paid=held.find(m=>m.purchase);
      assert.deepEqual(paid.reviewEvidence.map(e=>e.stage),[7,8]);
      assert.ok(paid.reviewEvidence.every(e=>e.ref));
      const duplicate=people.find(m=>m.stageAudit.droppedStageCount && !m.reviewHold);
      assert.equal(duplicate.state,"완료");
      assert.equal(reviews.top10.find(c=>c.id===duplicate.id).score,80);
      assert.ok(reviews.top.some(c=>c.id===duplicate.id));
      const missing=people.find(m=>m.signalMismatch && m.purchase);
      assert.equal(missing.signalMismatch.ref,missing.label.stages.find(s=>s.stage===7).ref);
      assert.ok(!reviews.top.some(c=>c.id===missing.id));
      assert.ok(reviews.top10.some(c=>c.id===missing.id));
      const unexpected=people.find(m=>m.signalMismatch && !m.orders.length);
      assert.ok(unexpected.label.signals.includes("후속 문의"));
      assert.ok(reviews.top.some(c=>c.id===unexpected.id && !c.purchase));
      assert.ok(run.signalMismatches.some(d=>d.id===unexpected.id && d.reason.includes("주문서 없음")));
    }
    await withStore(f.reports,sql=>{
      const held=run.confirmed.people.find(m=>m.purchase && m.reviewHold);
      assert.equal(sql.prepare("SELECT state FROM analysis_run WHERE run=?").get(id).state,"partial");
      for(const e of held.reviewEvidence)assert.ok(sql.prepare("SELECT event FROM evidence WHERE run=? AND buyer=? AND raw_ref=?").get(id,held.id,e.ref));
    });
  }
  assert.equal(f.requests.length,15);
  assert.ok(!(await readFile(join(f.reports,"amy.sqlite"))).includes("discarded-fixture-text"));
});
