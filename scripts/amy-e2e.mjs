// Local-only, disposable seller workspace and mock OpenAI-compatible endpoint.
import {createServer} from "node:http";
import {once} from "node:events";
import {fileURLToPath} from "node:url";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {mkdir,mkdtemp,rm,writeFile} from "node:fs/promises";
import {randomUUID} from "node:crypto";
import {createBridge} from "../lib/codex-bridge.mjs";
import {current,ingest} from "../lib/amy/ledger.mjs";
import {cases,fixture,syntheticJudge,at} from "./amy-fixture.mjs";

export async function sandbox(){
  const root=await mkdtemp(join(tmpdir(),"amy-e2e-"));
  const jobs=join(root,"jobs"),reports=join(root,"reports"),account="Fixture";
  const accountsFile=join(root,"accounts.json");
  const keyEnv="AMY_FIXTURE_"+randomUUID().replaceAll("-","");
  const secret=process.env[keyEnv]=randomUUID();
  const judges=new Map(), requests=[];
  const server=createServer(async(req,res)=>{
    let raw="";
    for await(const part of req)raw+=part;
    const body=JSON.parse(raw);
    const input=JSON.parse(body.messages[1].content);
    const ref=input.events.find(e=>e.kind==="messages").ref;
    const {judge,buyer}=judges.get(ref)??{};
    const authorized=req.headers.authorization==="Bearer "+secret;
    requests.push({raw,authorized,url:req.url});
    if(!authorized || body.model==="blocked"){
      res.writeHead(401);
      return res.end("fixture denied "+secret);
    }
    if(!judge){res.writeHead(502);return res.end();}
    const label=await judge.decide(input);
    if(body.model==="stage-variants"){
      label.stages[0].stage="4단계";
      label.stages.push({stage:5,ref,reason:"discarded-fixture-text"},{stage:4,ref:"discarded-fixture-text"});
    }
    if(body.model==="review-holds"){
      if(["bulk","quote-0"].includes(buyer))label.stages[0].ref="discarded-fixture-text";
      if(buyer==="follow-0")label.stages.push({stage:7,ref:"discarded-fixture-text"});
      if(buyer==="visit")label.signals=[];
      if(buyer==="quote-1")label.signals.push("후속 문의");
    }
    if(body.model==="partial" && label.signals.includes("시한"))label.verdict="unknown";
    res.setHeader("Content-Type","application/json");
    res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(label)}}]}));
  });
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  const baseUrl="http://127.0.0.1:"+server.address().port+"/v1";
  const agent={amyAccount:account,reports,jobs,accountsFile,launch:()=>{throw Error("사용 불가");}};
  const save=(file,obj)=>writeFile(file,JSON.stringify(obj),{mode:0o600});
  await mkdir(jobs);
  await save(accountsFile,{[account]:{}});
  const paths={};
  for(const [i,customer] of ["가상 A","가상 B","가상 C","가상 D"].entries()){
    const db=fixture(customer,account);
    const subset=i===1?cases.slice(0,1):cases;
    const meta={customer,account,from:"2025-05-01",to:"2025-05-31",observedAt:at(31),zone:"UTC"};
    for(const kind of ["inquiries","profiles","terms","shipping","traffic","ads"]){
      const rows=kind==="inquiries"?subset.map(({id},j)=>({id,buyer:id,at:at(1),country:["JP","DE",null][j%3]})):
        kind==="profiles"?subset.map(({id})=>({id,buyer:id,level:"L2",fullName:"SyntheticContact"})):
        kind==="ads"?[{id:"ad",day:"2025-05-01",channel:"AI 광고",impressions:200,clicks:30,visits:20,
          currency:"EUR",costMinor:1500,actions:subset.map(({id})=>({type:"inquiry",event:id,buyer:id}))}]:[];
      ingest(db,{...meta,kind,rows});
    }
    const judge=syntheticJudge(db);
    for(const e of current(db))if(e.kind==="messages")judges.set(e.ref,{judge,buyer:e.buyer});
    const pages=[];
    for(const {meta,events} of db.history){
      const rows=events.map(e=>e.raw).filter(r=>!r.buyer||subset.some(s=>s.id===r.buyer));
      if(meta.kind==="messages")rows[0].body+=" SyntheticContact fixture@example.invalid +1 555 010 1111";
      const file="../"+i+"-"+meta.kind+".json";
      await save(join(jobs,file),{account,customer,rows});
      pages.push({kind:meta.kind,from:meta.from,to:meta.to,observedAt:meta.observedAt,zone:"UTC",file});
    }
    paths[customer]=join(jobs,i+".json");
    await save(paths[customer],{account,customer,pages,judge:{baseUrl,keyEnv,model:i===2?"blocked":i===3?"review-holds":"fixture"}});
  }
  return {paths,agent,account,requests,secret,reports,async close(){
    server.closeAllConnections();
    await new Promise(resolve=>server.close(resolve));
    delete process.env[keyEnv];
    await rm(root,{recursive:true,force:true});
  }};
}

if(process.argv[1]===fileURLToPath(import.meta.url)){
  const demo=await sandbox();
  const bridge=await createBridge({root:"workspace",agent:demo.agent});
  console.log(bridge.url);
  async function stop(){await bridge.close();await demo.close();}
  process.once("SIGINT",stop);
  process.stdin.once("end",stop).resume();
}
