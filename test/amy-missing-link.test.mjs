import {exportInquiries} from "../engine/inquiry_export.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {privateExport} from "../lib/amy/import.mjs";
import {collect,current,empty,hash,coverage} from "../lib/amy/ledger.mjs";
import {responses} from "../lib/amy/metrics.mjs";

const scope={customer:"fixture",account:"sample",from:"2024-01-01",to:"2024-01-31"};
async function fixture(extra=[]){
  const db=empty(scope.customer,scope.account);
  const dir=await mkdtemp(join(tmpdir(),"link-test-"));
  const put=(file,data)=>writeFile(join(dir,file),JSON.stringify(data));
  const lines=(file,rows)=>writeFile(join(dir,file+".jsonl"),rows.map(row=>JSON.stringify(row)).join("\n"));
  await put(".inquiry-run.json",{privateRaw:true,account:hash(db.account)});
  await lines("messages-private-raw",[]);
  await lines("inquiries-private",["a","b"].map(id=>({id,buyer:"guest-"+id,cid:"room-"+id,item:{}})).concat(extra));
  async function read(day,links,missing=[]){
    await put("summary.json",{incomplete_conversations:[],unmatched_inquiries:missing});
    await lines("inquiry-messages",[{message_id:"m1",inquiry_id:"a"},
      ...links.map(inquiry_id=>({message_id:"m2",inquiry_id}))]);
    await lines("messages-unique",["m1","m2"].map((message_id,i)=>({
      message_id,kind:"text",send_type:i?"send":"receive",send_time:"2024-01-01T00:0"+(day*i)+":00Z"
    })));
    await privateExport(db,dir,{...scope,complete:true,observedAt:"2024-02-0"+day+"T00:00Z"});
    const {buyer,cid}=current(db).find(r=>r.id==="m2");
    return [buyer,cid];
  }
  return {db,read};
}
for(const missing of [["a"],[]])test("preserve missing link, reported="+!!missing.length,async()=>{
  const {db,read}=await fixture();
  await read(1,["a"]);
  assert.deepEqual(await read(2,[],missing),["guest-a","room-a"]);
  const result=responses(current(db));
  assert.deepEqual([result.samples.length,result.median,result.pending.length],[1,2,0]);
  assert.equal(coverage(db).find(p=>p.kind==="messages"&&p.source==="inquiries export").complete,false);
  assert.equal(coverage(db).find(p=>p.source?.endsWith("/ mapping")).state,"연결 불가");
});
test("no invented link, new link wins and conflicting buyers stay unresolved",async()=>{
  const {read}=await fixture();
  assert.deepEqual(await read(1,[]),[null,null]);
  assert.deepEqual(await read(2,["a"]),["guest-a","room-a"]);
  assert.deepEqual(await read(3,["b"]),["guest-b","room-b"]);
  assert.deepEqual(await read(4,["a","b"]),[null,null]);
});
test("missing inquiry reference preserves the last resolved pair",async()=>{
  const {read}=await fixture();
  await read(1,["a"]);
  assert.deepEqual(await read(2,["unknown"]),["guest-a","room-a"]);
});
for(const state of ["권한 제한","조회 실패","연결 불가","미제공"])test("retain explicit status and observation: "+state,async()=>{
  const db=empty(scope.customer,scope.account),observedAt="2024-03-01T00:00:00Z";
  await collect(db,[{...scope,kind:"orders"}],()=>({state,observedAt,rows:[],complete:false}));
  const page=Object.values(db.pages)[0];
  assert.deepEqual([page.state,page.observedAt],[state,observedAt]);
});

for(const ids of [["a","c"],["c","a"],["a","d","c"]]){
  test("same buyer with conflicting conversations stays unresolved: "+ids.join(","),async()=>{
    const {db,read}=await fixture([
      {id:"c",buyer:"guest-a",cid:"room-c",item:{}},
      {id:"d",buyer:"guest-a",cid:null,item:{}}
    ]);
    await read(1,["a"]);
    assert.deepEqual(await read(2,ids),["guest-a",null]);
    assert.equal(responses(current(db)).samples.length,0);
    assert.equal(coverage(db).find(p=>p.source?.endsWith("/ mapping")).state,"연결 불가");
  });
}
test("same buyer and conversation repeated is still one response",async()=>{
  const {db,read}=await fixture([{id:"c",buyer:"guest-a",cid:"room-a",item:{}}]);
  assert.deepEqual(await read(1,["a","c"]),["guest-a","room-a"]);
  assert.equal(responses(current(db)).samples.length,1);
});

for(const rooms of [["x","y"],["y","x"]])test("same buyer export conflict then recovery "+rooms.join(","),async()=>{
  const db=empty(scope.customer,scope.account);
  async function load(day,cids){
    const out=await mkdtemp(join(tmpdir(),"room-test-"));
    const start=Date.parse("2024-01-01T00:00Z");
    await exportInquiries({out,account:scope.account,privateRaw:true,concurrency:1},{
      conversationPages:[cids.map((cid,i)=>({cid,contactAccountId:String(i),contactAliId:"guest"}))],
      inquiryPages:[cids.map((_,i)=>({id:i+1,sender:{accountId:String(i)},createTime:start}))],
      senderKeys:["accountId"],inquiryKey:q=>String(q.id),
      history:async()=>["receive","send","receive"].map((sendType,i)=>({
        messageId:"m"+i,raw:{messageId:"m"+i},body:"sample",sendTime:start+i*60000,kind:"text",sendType
      }))
    });
    await privateExport(db,out,{...scope,complete:true,observedAt:"2024-02-0"+day+"T00:00Z"});
    return current(db).filter(r=>r.kind==="messages");
  }
  await load(1,["old"]);
  const rows=await load(2,rooms);
  assert.equal(rows.length,3);
  assert.ok(rows.every(m=>m.buyer==="guest"&&m.cid===null));
  const result=responses(rows);
  assert.deepEqual([result.samples.length,result.pending.length,result.median],[0,0,null]);
  assert.equal(coverage(db).find(p=>p.kind==="messages"&&p.source==="inquiries export").complete,false);
  assert.equal(coverage(db).find(p=>p.source?.endsWith("/ mapping")).state,"연결 불가");
  const resolved=await load(3,["new","new"]);
  assert.ok(resolved.every(m=>m.cid==="new"));
  assert.equal(responses(resolved).median,1);
  assert.equal(responses(resolved.map(m=>({...m,cid:null}))).median,1);
});
