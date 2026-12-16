import {localJudge} from "../lib/amy/local-judge.mjs";
import {analyze} from "../lib/amy/report.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import {createServer} from "node:http";
import {once} from "node:events";
import {spawn} from "node:child_process";
import {readFileSync} from "node:fs";
import {createChatLauncher} from "../lib/amy/chat-launcher.mjs";
import {amyJudge, classify, purposes} from "../lib/amy/funnel.mjs";
import {current,empty,ingest} from "../lib/amy/ledger.mjs";
import {finances} from "../lib/amy/metrics.mjs";

const model="synthetic-test";
const key="synthetic-key-for-test";
const settings={model,paid:false,allowlist:["127.0.0.1"],apiKey:key};

async function local(t,handler) {
  const requests=[];
  const server=createServer(async (req,res)=>{
    let body="";
    for await (const chunk of req) body+=chunk;
    const request={body:JSON.parse(body),url:req.url,auth:req.headers.authorization,method:req.method};
    requests.push(request);
    handler(res,request,requests.length);
  });
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  t.after(()=>{server.close();server.closeAllConnections();});
  return {baseUrl:"http://127.0.0.1:"+server.address().port,requests};
}
function reply(res,content,extra={}) {
  res.setHeader("Content-Type","application/json");
  res.end(JSON.stringify({choices:[{message:{role:"assistant",content,...extra}}]}));
}
function judgeFor(baseUrl,signal) {
  return amyJudge({route:"Hermes+Qoder",model,paid:false,signal,
    launch:createChatLauncher({...settings,baseUrl}),anonymize:s=>s.replaceAll("private-sample","masked")});
}
function fixture() {
  const db=empty("customer-test","account-test");
  ingest(db,{customer:db.customer,account:db.account,kind:"messages",from:"all",to:"all",observedAt:"2025-05-05",
    rows:[{buyer:"member-test",at:"2025-05-01T05:00Z",id:"fixture",role:"buyer",format:"text",body:"private-sample"}]});
  return db;
}
async function classifyOne(db,judge) {
  const rows=current(db);
  return (await classify(db,rows,finances(rows),{judge}))[0];
}
function label(ref) {
  return {verdict:"confirmed",qualified:true,primary:purposes[0],secondary:[],evidence:ref,
    stages:[],conditions:[],signals:[],request:"",reply:"",summary:"",gap:"",next:""};
}

test("amyJudge round trip sends only chat messages and the selected model",async t=>{
  const {baseUrl,requests}=await local(t,(res,{body})=>{
    const input=JSON.parse(body.messages[1].content);
    reply(res,JSON.stringify(label(input.events[0].ref)));
  });
  const judge=judgeFor(baseUrl+"/v1/");
  const db=fixture();
  assert.equal((await classifyOne(db,judge)).state,"완료");
  assert.equal((await classifyOne(db,judge)).label.primary,purposes[0]);
  assert.equal(requests.length,1);
  const {url,method,auth,body}=requests[0];
  assert.deepEqual([method,url,auth],["POST","/v1/chat/completions","Bearer "+key]);
  assert.deepEqual(Object.keys(body).sort(),["messages","model","stream"]);
  assert.equal(body.model,model);
  assert.deepEqual(body.messages.map(m=>m.role),["system","user"]);
  assert.equal(JSON.parse(body.messages[1].content).events[0].text,"masked");
  assert.doesNotMatch(JSON.stringify(body),/member-test|private-sample|account-test|synthetic-key-for-test|cwd/);
});

test("launcher rejects missing settings, non-allowlisted hosts, credentials in URLs and paid routes before launch",()=>{
  const config={...settings,baseUrl:"http://127.0.0.1:9999"};
  for (const changes of [
    {allowlist:undefined},{allowlist:[]},{allowlist:["http://127.0.0.1:9998"]},
    {baseUrl:"http://127.0.0.1.invalid"},{baseUrl:"http://example.invalid"},
    {baseUrl:"http://name:synthetic-key-for-test@127.0.0.1"},
    {baseUrl:"http://127.0.0.1/?key=synthetic-key-for-test"},
    {baseUrl:"file:///v1"},{paid:true},{paid:undefined},{model:""},{baseUrl:undefined}
  ]) assert.throws(()=>createChatLauncher({...config,...changes}),error=>!error.message.includes(key));
});

test("HTTP errors and redirects never forward response details or retry",async t=>{
  const {baseUrl,requests}=await local(t,(res,req,n)=>{
    res.writeHead(n===1?307:500,{Location:"/other"});
    res.end(key);
  });
  const judge=judgeFor(baseUrl);
  for(let i=0;i<2;i++)await assert.rejects(judge.decide({events:[]}),e=>!e.message.includes(key));
  assert.deepEqual(requests.map(r=>r.url),["/v1/chat/completions","/v1/chat/completions"]);
});

test("invalid envelope, invalid JSON content and tool replies require review, remain uncached and retry",async t=>{
  const {baseUrl}=await local(t,(res,{body},n)=>{
    if(n===1)return res.end("not JSON "+key);
    if(n===2)return reply(res,"not a label "+key);

    const text=JSON.stringify(label(JSON.parse(body.messages[1].content).events[0].ref));
    reply(res,text,n===3?{tool_calls:[{type:"function"}]}:{});
  });
  const judge=judgeFor(baseUrl),db=fixture();
  for(let i=0;i<3;i++) {
    const m=await classifyOne(db,judge);
    assert.equal(m.state,"검토 필요");
    assert.equal(m.failureCode,"bad_json");
    assert.equal(m.label,undefined);
    assert.deepEqual(db.cache,{});
    assert.ok(!JSON.stringify(db).includes(key));
  }
  assert.equal((await classifyOne(db,judge)).state,"완료");
});

test("aborting the caller signal closes an in-flight HTTP request", {timeout:5000},async t=>{
  const started=Promise.withResolvers(),closed=Promise.withResolvers();
  const {baseUrl,requests}=await local(t,res=>{
    res.on("close",closed.resolve);
    started.resolve();
  });
  const ac=new AbortController();
  const judge=judgeFor(baseUrl,ac.signal);
  const pending=assert.rejects(judge.decide({events:[]}));
  await started.promise;
  ac.abort();
  await Promise.all([pending,closed.promise]);
  await assert.rejects(judge.decide({events:[]}));
  assert.equal(requests.length,1);
});

const run=(env,...args)=>invoke(env,["scripts/amy-judge-rehearsal.mjs",...args]);
async function invoke(env,args) {
  const child=spawn(process.execPath,args,{env,stdio:["ignore","pipe","pipe"]});
  let out="",err="";
  child.stdout.on("data",v=>out+=v);
  child.stderr.on("data",v=>err+=v);
  const [code]=await once(child,"close");
  return {code,out,err};
}
test("rehearsal refuses missing configuration or an external host",async()=>{
  for(const env of [{},{AMY_CHAT_MODEL:model},{AMY_CHAT_BASE:"http://127.0.0.1"},
      {AMY_CHAT_BASE:"https://example.invalid",AMY_CHAT_MODEL:model,AMY_CHAT_API_KEY:key}]){
    const result=await run(env);
    assert.notEqual(result.code,0);
    assert.equal(result.out,"");
    assert.ok(!result.err.includes(key));
  }
});

// Stub fetch before importing the entry point. Even a broken allowlist cannot dial out.
function mockRehearsal(base,allow) {
  const env={AMY_CHAT_BASE:base,AMY_CHAT_MODEL:model,AMY_CHAT_API_KEY:key,AMY_CHAT_ALLOW:allow};
  return invoke(env,["--input-type=module","--eval",`
    globalThis.fetch=async (url,options)=>{
      if (url.origin!==new URL(process.env.AMY_CHAT_BASE).origin) throw Error();
      const {messages}=JSON.parse(options.body);
      const ref=JSON.parse(messages[1].content).events[0].ref;
      const content=JSON.stringify({...${JSON.stringify(label(""))},evidence:ref});
      return Response.json({choices:[{message:{content}}]});
    };
    await import("./scripts/amy-judge-rehearsal.mjs");
  `]);
}

test("rehearsal adds exact HTTPS origins and reports only hostname and model",async()=>{
  const allow="https://other.invalid, https://example.invalid:8443";
  for(const base of ["https://example.invalid:8443/v1","http://127.0.0.1:8000"]){
    const {code,out,err}=await mockRehearsal(base,allow);
    assert.equal(code,0);
    assert.deepEqual(JSON.parse(out).target,{hostname:new URL(base).hostname,model});
    assert.doesNotMatch(out+err,/synthetic-key-for-test|other\.invalid|8443\/v1|https?:\/\//);
  }
});

test("rehearsal rejects malformed entries and scheme, host or port mismatches before fetch",async()=>{
  const origin="https://example.invalid";
  for(const [base,allow] of [
    ["http://example.invalid",origin],["https://sub.example.invalid",origin],[origin+":8443",origin],
    ...["http://example.invalid","https://*.invalid","https://user@other.invalid",
        origin+"/v1",origin+"/a/..",origin+"/",origin+"?key="+key,origin+"#tag"].map(v=>[origin,origin+","+v])
  ]){
    const {code,out,err}=await mockRehearsal(base,allow);
    assert.notEqual(code,0);
    assert.equal(out,"");
    assert.ok(!err.includes(key));
  }
});

test("production CLI, judge and transport never read the rehearsal allowlist",async()=>{
  for(const file of ["bin/amy-analysis.mjs","lib/amy/local-judge.mjs","lib/amy/funnel.mjs","lib/amy/chat-launcher.mjs"])
    assert.doesNotMatch(readFileSync(file,"utf8"),/AMY_CHAT_ALLOW/);
  const env={AMY_CHAT_ALLOW:"https://example.invalid",AMY_CHAT_BASE:"https://example.invalid",AMY_CHAT_MODEL:model};
  const {code}=await invoke(env,["--input-type=module","--eval",`
    import assert from "node:assert/strict";
    import {amyJudge} from "./lib/amy/funnel.mjs";
    import {createChatLauncher} from "./lib/amy/chat-launcher.mjs";
    assert.equal(amyJudge(),null);
    assert.throws(()=>createChatLauncher({baseUrl:process.env.AMY_CHAT_BASE,model:process.env.AMY_CHAT_MODEL,
      paid:false,allowlist:["127.0.0.1"]}),/허용 목록 밖/);
  `]);
  assert.equal(code,0);
});

const names = rows=>rows.map(r=>r.case);
const expectedTop = ["bulk","follow-3","follow-2","follow-1","follow-0","visit","quote-0","quote-1","quote-2","quote-5"];

test("synthetic judge needs no configuration and fixes both lists across the rank 10 tie",async()=>{
  const result=await run({},"--synthetic-judge");
  assert.equal(result.code,0);
  assert.deepEqual(await run({AMY_CHAT_BASE:"https://example.invalid",AMY_CHAT_MODEL:model},"--synthetic-judge"),result);
  const {status,cases,top10,distribution,shortlist,pending}=JSON.parse(result.out);
  assert.equal(status,"완료");
  assert.deepEqual(pending,[]);
  assert.equal(cases.length,15);
  assert.deepEqual(distribution,[{score:100,count:1},{score:80,count:5},{score:50,count:8}]);
  assert.equal(cases.filter(c=>c.purchase && c.signals.includes("후속 문의")).length,6);
  const quotes=cases.filter(c=>!c.purchase && c.signals.includes("구체 수량"));
  assert.equal(quotes.filter(c=>c.signals.includes("시한")).length,6);
  assert.equal(quotes.filter(c=>!c.signals.includes("시한")).length,2);
  assert.deepEqual(names(top10),expectedTop);
  assert.deepEqual(names(shortlist.purchased),["bulk","follow-3","follow-2","visit","follow-1"]);
  assert.deepEqual(names(shortlist.unordered),["quote-1","quote-0","quote-5","quote-2","quote-4"]);
  assert.deepEqual(top10.slice(6).map(r=>[r.buyerMessageDays,r.lastBuyerDate]),[
    [3,"2025-05-09"],[3,"2025-05-08"],[2,"2025-05-12"],[2,"2025-05-10"]]);
  const tied=cases.filter(c=>c.score===50 && c.buyerMessageDays===2 && c.lastBuyerDate==="2025-05-10");
  assert.deepEqual(names(tied.toSorted((a,b)=>a.id.localeCompare(b.id))),["quote-5","quote-4","quote-3"]);
  assert.deepEqual(cases.find(c=>c.case==="bulk").bulkVerdicts,["confirmed"]);
  assert.deepEqual(cases.find(c=>c.case==="visit").bulkVerdicts,["inferred"]);
  assert.equal(top10.find(r=>r.case==="visit").points.bulk,0);
  assert.equal(top10[0].points.repeat,10);
});

function fixtureReply(res,{body},n){
  const {events}=JSON.parse(body.messages[1].content);
  const messages=events.filter(e=>e.kind==="messages");
  const x=label(messages[0].ref);
  const add=(stage,i,verdict="confirmed")=>x.stages.push({stage,ref:messages[i].ref,sentence:1,reason:"fixture",verdict});
  if(n<=14)add(4,1);
  if(n<=6){add(7,2);x.signals.push("후속 문의");}
  if(n<=2)add(8,2,n===1?"confirmed":"inferred");
  if(n>=7&&n<=14)x.signals.push("구체 수량");
  if(n>=7&&n<=12)x.signals.push("시한");
  if(n===15){x.qualified=false;x.primary=null;}
  x.summary=key;
  reply(res,JSON.stringify(x));
}

test("loopback rehearsal processes the same fifteen chats without exposing model text",async t=>{
  const {baseUrl,requests}=await local(t,fixtureReply);
  const {code,out,err}=await run({AMY_CHAT_BASE:baseUrl,AMY_CHAT_MODEL:model,AMY_CHAT_API_KEY:key});
  assert.equal(code,0);
  assert.equal(requests.length,15);
  assert.ok(!(out+err).includes(key));
  assert.deepEqual(names(JSON.parse(out).top10),expectedTop);
});

test("failed paid and unassessed members are held out of both selections",async t=>{
  const {baseUrl}=await local(t,(res,req,n)=>{
    if(n===1){res.writeHead(502);return res.end(key);}
    if(n===7)return res.end(key);
    fixtureReply(res,req,n);
  });
  const {code,out,err}=await run({AMY_CHAT_BASE:baseUrl,AMY_CHAT_MODEL:model});
  assert.equal(code,1);
  assert.ok(!(out+err).includes(key));
  const {status,warning,pending,cases,top10,shortlist,distribution}=JSON.parse(out);
  assert.equal(status,"불완전");
  assert.equal(warning,"불완전(AI 판정 2명 실패: upstream 1명, bad_json 1명)");
  assert.ok(out.indexOf(warning)<out.indexOf('"top10"'));
  assert.deepEqual(names(pending),["bulk","quote-0"]);
  assert.equal(distribution.reduce((n,g)=>n+g.count,0),12);
  for(const row of pending){
    assert.equal(row.status,"판정 실패");
    assert.equal(row.rank,"보류");
    assert.equal(cases.find(c=>c.case===row.case).score,undefined);
    assert.ok(!names([...top10,...shortlist.purchased,...shortlist.unordered]).includes(row.case));
  }
});

test("all failed returns disconnected diagnostics without rankings",async t=>{
  const {baseUrl}=await local(t,res=>res.end(key));
  const {code,out}=await run({AMY_CHAT_BASE:baseUrl,AMY_CHAT_MODEL:model});
  assert.equal(code,1);
  assert.deepEqual(JSON.parse(out),{status:"연결 불가",failureCounts:{bad_json:15},schemaFieldCounts:{},schemaAttemptCounts:{},stageDiagnostics:[],droppedStageCount:0});
});

async function checkFailure(judge,code) {
  const db=fixture();
  const result=await analyze(db,{judge});
  assert.equal(result.state,"부분 결과");
  assert.deepEqual(db.runs.at(-1).failureCounts,{[code]:1});
  for (const mode of ["confirmed","inferred"]) {
    const member=result[mode].people[0];
    assert.equal(member.failureCode,code);
    assert.equal(member.state,code==="bad_json"?"검토 필요":"실패");
  }
  assert.deepEqual(db.cache,{});
  assert.ok(!JSON.stringify(db).includes(key));
}

for (const [status,code] of [[401,"auth"],[403,"auth"],[502,"upstream"],[200,"bad_json"],[429,"rate_limit"]]) {
  test("run stores only safe cause for HTTP "+status,async t=>{
    const {baseUrl,requests}=await local(t,res=>{
      res.writeHead(status);
      res.end(key);
    });
    await checkFailure(judgeFor(baseUrl),code);
    assert.equal(requests.length,1);
  });
}

test("429 waits until retryAtMs then succeeds on the same input",async t=>{
  let due,second;
  const {baseUrl,requests}=await local(t,(res,{body},n)=>{
    if(n===1){
      due=Date.now()+90;
      res.writeHead(429);
      return res.end(JSON.stringify({retryAtMs:due,detail:key}));
    }
    second=Date.now();
    reply(res,JSON.stringify(label(JSON.parse(body.messages[1].content).events[0].ref)));
  });
  const m=await classifyOne(fixture(),judgeFor(baseUrl));
  assert.equal(m.state,"완료");
  assert.equal(m.failureCode,undefined);
  assert.equal(requests.length,2);
  assert.deepEqual(requests[1].body,requests[0].body);
  assert.ok(second>=due-2);
});

test("429 retries once only, even with another short Retry-After",async t=>{
  const {baseUrl,requests}=await local(t,res=>{
    res.writeHead(429,{"Retry-After":"0"});
    res.end(key);
  });
  await checkFailure(judgeFor(baseUrl),"rate_limit");
  assert.equal(requests.length,2);
});

test("429 long Retry-After ends immediately", {timeout:3000},async t=>{
  const {baseUrl,requests}=await local(t,res=>{
    res.writeHead(429,{"Retry-After":"61"});
    res.end(key);
  });
  await checkFailure(judgeFor(baseUrl,AbortSignal.timeout(1500)),"rate_limit");
  assert.equal(requests.length,1);
});

test("timeout cancels a stalled request and records timeout", {timeout:3000},async t=>{
  const {baseUrl,requests}=await local(t,()=>{});
  await checkFailure(judgeFor(baseUrl,AbortSignal.timeout(250)),"timeout");
  assert.equal(requests.length,1);
});

test("launcher timeout interrupts Retry-After without a second request", {timeout:3000},async t=>{
  const {baseUrl,requests}=await local(t,res=>{
    res.writeHead(429,{"Retry-After":"60"});
    res.end(key);
  });
  const launch=createChatLauncher({...settings,baseUrl,signal:AbortSignal.timeout(250)});
  await checkFailure(amyJudge({route:"Hermes+Qoder",model,paid:false,launch,anonymize:s=>s}),"timeout");
  assert.equal(requests.length,1);
});

for(const [status,cause] of [[401,"auth"],[429,"rate_limit"]]){
  test("first "+cause+" stops rehearsal before second case",{timeout:5000},async t=>{
    const {baseUrl,requests}=await local(t,res=>{
      res.writeHead(status);
      res.end(JSON.stringify({retryAtMs:Date.now()+120000,detail:key}));
    });
    const result=await run({AMY_CHAT_BASE:baseUrl,AMY_CHAT_MODEL:model,AMY_CHAT_API_KEY:key});
    assert.deepEqual(result,{code:2,out:"",err:"연결 불가: "+cause+"\n"});
    assert.equal(requests.length,1);
  });
}

for(const [name,wrap] of [
  ["JSON fence",text=>"```json\n"+text+"\n```"],
  ["prose and a second object",text=>"판정 결과\n"+text+"\n설명입니다. "+JSON.stringify({summary:key})]
]){
  test(name+" parses only the first object, including escaped quotes and braces",async t=>{
    const {baseUrl,requests}=await local(t,(res,{body})=>{
      const sample=label(JSON.parse(body.messages[1].content).events[0].ref);
      sample.summary='a "}" { \\';
      reply(res,wrap(JSON.stringify(sample)));
    });
    const member=await classifyOne(fixture(),judgeFor(baseUrl));
    assert.equal(member.state,"완료");
    assert.equal(member.label.summary,'a "}" { \\');
    assert.equal(requests.length,1);
  });
}

test("missing field gets one sanitized correction, then only the validated result is cached",async t=>{
  const {baseUrl,requests}=await local(t,(res,{body},n)=>{
    const sample=label(JSON.parse(body.messages[1].content).events[0].ref);
    if(n===1){delete sample.summary;sample.gap=key;}
    reply(res,JSON.stringify(sample));
  });
  const db=fixture(),judge=judgeFor(baseUrl);
  const report=await analyze(db,{judge});
  assert.equal(report.confirmed.people[0].state,"완료");
  assert.deepEqual(report.failureCounts,{});
  assert.deepEqual(report.schemaAttemptCounts,{summary:1});
  assert.deepEqual(report.schemaFieldCounts,{});
  assert.equal((await classifyOne(db,judge)).state,"완료");
  assert.equal(requests.length,2);
  const [original,retry]=requests.map(r=>JSON.parse(r.body.messages[1].content));
  const {correction,...same}=retry;
  assert.deepEqual(same,original);
  assert.match(correction,/summary/);
  assert.match(correction,/2, 3, 4, 7, 8/);
  assert.match(correction,/ref는 입력 이벤트 ref 중 하나/);
  assert.ok(!JSON.stringify([retry,db]).includes(key));
});

test("second malformed result is held with only fixed nested field paths",async t=>{
  const {baseUrl,requests}=await local(t,(res,{body})=>{
    const sample=label(JSON.parse(body.messages[1].content).events[0].ref);
    sample.stages=[{stage:4,ref:sample.evidence,sentence:0,verdict:"confirmed",reason:key}];
    sample.conditions=[{ref:sample.evidence,topics:null,quantity:key}];
    sample[key]=key;
    reply(res,JSON.stringify(sample));
  });
  const db=fixture();
  const report=await analyze(db,{judge:judgeFor(baseUrl)});
  assert.equal(requests.length,2);
  const m=report.confirmed.people[0];
  assert.equal(m.state,"검토 필요");
  assert.equal(m.failureCode,"schema");
  assert.deepEqual(m.schemaFields,["stages.sentence","conditions.topics","conditions.quantity"]);
  assert.deepEqual(report.failureCounts,{schema:1});
  assert.deepEqual(db.cache,{});
  assert.ok(!JSON.stringify([db,requests[1].body]).includes(key));
});

test("rehearsal reports terminal codes separately from per-field correction attempts",async t=>{
  const {baseUrl,requests}=await local(t,(res,{body},n)=>{
    if(n===1){res.writeHead(502);return res.end(key);}
    const sample=label(JSON.parse(body.messages[1].content).events[0].ref);
    if(n<=4)delete sample.next;
    reply(res,JSON.stringify(sample));
  });
  const {code,out,err}=await run({AMY_CHAT_BASE:baseUrl,AMY_CHAT_MODEL:model,AMY_CHAT_API_KEY:key});
  assert.equal(code,1);
  assert.equal(requests.length,17);
  const result=JSON.parse(out);
  assert.deepEqual(result.failureCounts,{upstream:1,schema:1});
  assert.deepEqual(result.schemaFieldCounts,{next:1});
  assert.deepEqual(result.schemaAttemptCounts,{next:3});
  assert.deepEqual(result.cases[1].schemaFields,["next"]);
  assert.ok(!(out+err).includes(key));
});

test("job timeoutMs aborts slow replies and a longer timeout accepts them",{timeout:5000},async t=>{
  const {baseUrl,requests}=await local(t,(res,{body})=>{
    const sample=label(JSON.parse(body.messages[1].content).events[0].ref);
    setTimeout(()=>reply(res,JSON.stringify(sample)),350);
  });
  const db=fixture();
  const short=localJudge({baseUrl,model,timeoutMs:150},db);
  assert.equal((await classifyOne(db,short)).failureCode,"timeout");
  const long=localJudge({baseUrl,model,timeoutMs:1500},db);
  assert.equal((await classifyOne(db,long)).state,"완료");
  assert.equal(requests.length,2);
});

test("rehearsal honors AMY_CHAT_TIMEOUT_MS without retrying transport failures",{timeout:5000},async t=>{
  const {baseUrl,requests}=await local(t,(res,req,n)=>{
    if(n>1)fixtureReply(res,req,n);
  });
  const {code,out}=await run({AMY_CHAT_BASE:baseUrl,AMY_CHAT_MODEL:model,AMY_CHAT_TIMEOUT_MS:"250"});
  assert.equal(code,1);
  assert.equal(requests.length,15);
  assert.deepEqual(JSON.parse(out).failureCounts,{timeout:1});
});

test("deadline defaults to five minutes and caps at ten minutes",t=>{
  const timer=t.mock.method(AbortSignal,"timeout",()=>new AbortController().signal);
  const settings={baseUrl:"http://127.0.0.1",model};
  localJudge(settings,fixture()).deadline();
  localJudge({...settings,timeoutMs:900000},fixture()).deadline();
  assert.deepEqual(timer.mock.calls.map(c=>c.arguments[0]),[300000,600000]);
  assert.throws(()=>localJudge({...settings,timeoutMs:0},fixture()));
});

test("a correction shares the member deadline and timeout does not block later members",async t=>{
  const {baseUrl,requests}=await local(t,(res,{body},n)=>{
    const sample=label(JSON.parse(body.messages[1].content).events[0].ref);
    if(n===1)delete sample.reply;
    setTimeout(()=>reply(res,JSON.stringify(sample)),n===1?150:n===2?310:0);
  });
  const judge=localJudge({baseUrl,model,timeoutMs:400},fixture());
  const held=await classifyOne(fixture(),judge);
  assert.equal(held.failureCode,"timeout");
  assert.equal(held.state,"검토 필요");
  assert.deepEqual(held.schemaAttempts,[["reply"]]);
  assert.equal((await classifyOne(fixture(),judge)).state,"완료");
  assert.equal(requests.length,3);
});

for(const spelling of ["4","4단계","stage 4"]){
  test("normalizes "+spelling+" before validation without a correction",async t=>{
    const {baseUrl,requests}=await local(t,(res,{body})=>{
      const sample=label(JSON.parse(body.messages[1].content).events[0].ref);
      sample.stages=[{stage:spelling,ref:sample.evidence,sentence:1,verdict:"confirmed",reason:"fixture"}];
      reply(res,JSON.stringify(sample));
    });
    const report=await analyze(fixture(),{judge:judgeFor(baseUrl)});
    const m=report.confirmed.people[0];
    assert.equal(requests.length,1);
    assert.equal(m.state,"완료");
    assert.deepEqual(m.path.map(e=>e.stage),[1,4]);
    assert.equal(report.confirmed.reviews.top10[0].score,50);
    assert.equal(report.droppedStageCount,0);
    assert.deepEqual(report.stageDiagnostics,[{type:"string",allowed:true,count:1}]);
  });
}

test("drop invalid stages and unknown refs independently, retain the rest and never record rejected values",async t=>{
  const {baseUrl,requests}=await local(t,(res,{body})=>{
    const sample=label(JSON.parse(body.messages[1].content).events[0].ref);
    const valid={stage:3,ref:sample.evidence,sentence:1,verdict:"confirmed",reason:"fixture"};
    sample.stages=[valid,{...valid,stage:5,reason:key},{...valid,stage:8,ref:key,reason:key},
      {stage:"4-7",ref:sample.evidence},{stage:{hidden:key},ref:key},{...valid,stage:"4단계"}];
    sample.signals=["구체 수량"];
    reply(res,JSON.stringify(sample));
  });
  const db=fixture(),judge=judgeFor(baseUrl);
  for(let i=0;i<2;i++){
    const report=await analyze(db,{judge});
    const m=report.confirmed.people[0];
    assert.equal(m.state,"검토 필요");
    assert.equal(m.reviewHold,"보류(검토 필요: 항목 제외 4개)");
    assert.equal(m.qualified,true);
    assert.deepEqual(m.label.signals,["구체 수량"]);
    assert.deepEqual(m.path.map(e=>e.stage),[1,3,4]);
    assert.deepEqual(report.failureCounts,{});
    assert.deepEqual(report.schemaAttemptCounts,{});
    assert.equal(report.droppedStageCount,4);
    assert.deepEqual(report.stageDiagnostics,[
      {type:"number",allowed:true,count:2},{type:"number",allowed:false,count:1},
      {type:"string",allowed:false,count:1},{type:"other",allowed:false,count:1},
      {type:"string",allowed:true,count:1}
    ]);
    assert.ok(!JSON.stringify(db).includes(key));
    assert.ok(!JSON.stringify(db).includes("4-7"));
  }
  assert.equal(requests.length,1);
});

test("rehearsal reports safe stage counts even when every proposed stage is dropped",async t=>{
  const {baseUrl,requests}=await local(t,(res,{body})=>{
    const sample=label(JSON.parse(body.messages[1].content).events[0].ref);
    sample.stages=[{stage:5,ref:sample.evidence},{stage:"stage 7",ref:key}];
    reply(res,JSON.stringify(sample));
  });
  const {code,out,err}=await run({AMY_CHAT_BASE:baseUrl,AMY_CHAT_MODEL:model});
  assert.equal(code,1);
  assert.equal(requests.length,15);
  const result=JSON.parse(out);
  assert.equal(result.status,"불완전");
  assert.equal(result.pending.length,15);
  assert.deepEqual(result.top10,[]);
  assert.deepEqual(result.shortlist,{purchased:[],unordered:[]});
  assert.equal(result.droppedStageCount,30);
  assert.deepEqual(result.stageDiagnostics,[{type:"number",allowed:false,count:15},{type:"string",allowed:true,count:15}]);
  assert.ok(result.cases.every(c=>c.state==="검토 필요" && c.qualified && c.score===undefined));
  assert.ok(!(out+err).includes(key));
});
