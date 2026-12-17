import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {privateExport} from "../lib/amy/import.mjs";
import {current,empty,hash,coverage} from "../lib/amy/ledger.mjs";
import {responses} from "../lib/amy/metrics.mjs";

const clean={incomplete_conversations:[],unmatched_inquiries:[]};
const gap={...clean,incomplete_conversations:["room"]};
for(const [name,complete,summary,state,count=1] of [
  ["missing history",true,gap,"조회 실패"],
  ["unmarked",undefined,gap,"조회 실패"],
  ["explicitly partial",false,gap,"조회 실패"],
  ["mapping gap",true,{...clean,unmatched_inquiries:["a"]},"연결 불가"],
  ["missing check",true,{unmatched_inquiries:[]},"미제공"],
  ["no messages returned",false,gap,"조회 실패",0],
  ["recovered",true,clean,null]
])test("private refresh: "+name,async()=>{
  const dir=await mkdtemp(join(tmpdir(),"export-test-"));
  const db=empty("sample","demo");
  const save=(file,value)=>writeFile(join(dir,file),JSON.stringify(value));
  const lines=(file,rows)=>writeFile(join(dir,file+".jsonl"),rows.map(x=>JSON.stringify(x)).join("\n"));
  await save(".inquiry-run.json",{privateRaw:true,account:hash(db.account)});
  async function load(day,n,flag,checks){
    const ids=["m1","m2"].slice(0,n);
    await save("summary.json",checks);
    await lines("inquiries-private",(day===1?["a","b"]:["a"]).map(id=>({id,buyer:"guest",cid:"room",item:{}})));
    await lines("messages-private-raw",ids.map(messageId=>({messageId})));
    await lines("messages-unique",ids.map((message_id,i)=>({message_id,kind:"text",send_type:i?"send":"receive",
      send_time:"2024-01-01T00:0"+i+":00Z"})));
    await lines("inquiry-messages",ids.map(message_id=>({message_id,inquiry_id:"a"})));
    await privateExport(db,dir,{customer:db.customer,account:db.account,from:"2024-01",to:"2024-02",
      complete:flag,observedAt:"2024-03-0"+day+"T00:00:00Z"});
  }
  await load(1,2,true,clean);
  if(!state)await load(2,1,true,gap);
  await load(3,count,complete,summary);
  const rows=current(db),messages=rows.filter(r=>r.kind==="messages");
  assert.deepEqual(messages.map(m=>m.id).sort(),state?["m1","m2"]:["m1"]);
  const {samples,median,pending}=responses(rows);
  assert.deepEqual([samples.length,median,pending.length],state?[1,1,0]:[0,null,1]);
  if(state)assert.equal(samples[0].reply,messages.find(m=>m.id==="m2").ref);
  const checks=coverage(db).filter(p=>p.source?.startsWith("inquiries export / "));
  assert.equal(checks.length,2);
  assert.ok(checks.every(p=>p.complete===undefined));
  assert.ok(state?checks.some(p=>p.state===state):checks.every(p=>p.state==="실제 0"));
  assert.equal(rows.filter(r=>r.kind==="inquiries").length,complete===true?1:2);
});
