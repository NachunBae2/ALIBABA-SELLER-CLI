import {analyze} from "../lib/amy/report.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import {createServer} from "node:http";
import {once} from "node:events";
import {spawn} from "node:child_process";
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
    if(n===4)return reply(res,"{}");
    const text=JSON.stringify(label(JSON.parse(body.messages[1].content).events[0].ref));
    reply(res,text,n===3?{tool_calls:[{type:"function"}]}:{});
  });
  const judge=judgeFor(baseUrl),db=fixture();
  for(let i=0;i<4;i++) {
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

async function run(env) {
  const child=spawn(process.execPath,["scripts/amy-judge-rehearsal.mjs"],{env,stdio:["ignore","pipe","pipe"]});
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

test("eight synthetic chats flow through labeling, scoring, tie order and independent shortlists",async t=>{
  const {baseUrl,requests}=await local(t,(res,{body},n)=>{
    const {events}=JSON.parse(body.messages[1].content);
    const messages=events.filter(e=>e.kind==="messages");
    const x=label(messages[0].ref);
    const add=(stage,i,verdict="confirmed")=>x.stages.push({stage,ref:messages[i].ref,sentence:1,reason:"fixture",verdict});
    if (n<=6) add(4,1);
    if (n===1||n===2||n===7) {
      add(7,2);
      x.signals.push("후속 문의");
    }
    if(n<=2)add(8,2,n===1?"confirmed":"inferred");
    if(n>=3&&n<=6)x.signals.push("구체 수량");
    if(n>=3&&n<=5)x.signals.push("시한");
    if(n===8){x.qualified=false;x.primary=null;}
    x.summary=key;
    reply(res,JSON.stringify(x));
  });
  const {code,out,err}=await run({AMY_CHAT_BASE:baseUrl,AMY_CHAT_MODEL:model,AMY_CHAT_API_KEY:key});
  assert.equal(code,0);
  assert.equal(requests.length,8);
  assert.ok(!(out+err).includes(key));
  const {cases,top10,distribution,shortlist}=JSON.parse(out);
  assert.equal(cases.length,8);
  assert.equal(distribution.reduce((sum,g)=>sum+g.count,0),7);
  assert.equal(top10[0].score,100);
  assert.equal(top10.find(r=>r.case==="visit").points.bulk,0);
  assert.equal(top10.find(r=>r.case==="bulk").points.repeat,10);
  assert.equal(shortlist.purchased.length,3);
  assert.deepEqual(shortlist.unordered.map(r=>r.case).sort(),["quote-0","quote-1","quote-2"]);
  assert.deepEqual(top10.filter(r=>r.case.startsWith("quote")).map(r=>r.case),["quote-2","quote-1","quote-0"]);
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
