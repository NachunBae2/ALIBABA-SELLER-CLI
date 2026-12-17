import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,rm,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {privateExport,reportRows} from "../lib/amy/import.mjs";
import {current,empty,hash,ingest} from "../lib/amy/ledger.mjs";
import {analyze} from "../lib/amy/report.mjs";

const meta={customer:"fixture",account:"demo",from:"all",to:"all",complete:true,observedAt:"2025-02-01T00:00:00Z"};
const early="2025-01-01T00:00:00Z",late="2025-01-04T00:00:00Z";
const buyer="b",quotationId="1000000001";
const page=(db,kind,rows)=>ingest(db,{...meta,kind,rows});
const card={messageId:"m",messageSendType:"send",messageType:100010,
  content:JSON.stringify({cardType:8,params:{id:quotationId}})};

test("reanalysis links old original cards without modifying the ledger",async()=>{
  const db=empty(meta.customer,meta.account);
  page(db,"messages",[{id:"m",buyer,at:early,role:"seller",auto:false,original:card}]);
  page(db,"inquiries",[{id:"i",buyer,at:late}]);
  page(db,"rfqQuotes",reportRows(db,"rfqQuotes",[{quotationId,quoGmtCreate:early}]));
  const before=structuredClone(db.history);
  const report=await analyze(db);
  assert.deepEqual([report.quotes.linked,report.confirmed.routeBuyers[0].route],[1,"rfq"]);
  assert.deepEqual(db.history,before);
});

test("reimport preserves reviewed raw messages and all stage counts",async t=>{
  const dir=await mkdtemp(join(tmpdir(),"amy-review-"));
  t.after(()=>rm(dir,{recursive:true}));
  const db=empty(meta.customer,meta.account);
  const put=(file,data)=>writeFile(join(dir,file),JSON.stringify(data));
  const lines=(file,rows)=>writeFile(join(dir,file+".jsonl"),rows.map(r=>JSON.stringify(r)).join("\n"));
  const originals=[card,{messageId:"text",messageSendType:"send",content:"sample",
    extension:{basicMessageInfo:{entranceSource:"sample"}}}];
  const messages=originals.map(m=>({message_id:m.messageId,send_type:"send",send_time:early,kind:"text",is_auto_reply:false}));
  await put(".inquiry-run.json",{account:hash(meta.account),privateRaw:true});
  await put("summary.json",{incomplete_conversations:[],unmatched_inquiries:[]});
  await lines("inquiries-private",[{id:"i",buyer,cid:"c",item:{createTime:late}}]);
  await lines("inquiry-messages",messages.map(m=>({message_id:m.message_id,inquiry_id:"i"})));
  await lines("messages-private-raw",originals);
  await lines("messages-unique",messages);
  await privateExport(db,dir,meta);
  const legacy=structuredClone(db);
  const saved=legacy.history.find(h=>h.meta.kind==="messages"&&h.events.length);
  saved.events.forEach((event,i)=>{
    const m=messages[i];
    event.raw={...m,id:m.message_id,cidConflict:false,cid:"c",original:originals[i],buyer,
      at:new Date(early).toISOString(),format:m.kind,auto:false,role:"seller"};
  });
  const [person]=(await analyze(legacy)).confirmed.people;
  const ref=current(legacy).find(r=>r.kind==="inquiries").ref;
  const label={verdict:"confirmed",primary:"수입·도매·유통",secondary:[],qualified:true,evidence:ref,
    stages:[2,3].map(stage=>({stage,ref,verdict:"confirmed",reason:"가상",sentence:1})),conditions:[],signals:[],request:"",reply:"",summary:"",gap:"",next:""};
  const corrections=[{id:person.id,inputHash:person.inputHash,rules:"v1",at:late,label}];
  const before=await analyze(legacy,{corrections});
  await privateExport(db,dir,meta);
  const after=await analyze(db,{corrections});
  assert.equal(person.inputHash,"790ff7c30f51f193c3da0b4efba2efa71274645b5f479be07bf79f45538f2f1f");
  assert.equal(after.confirmed.people[0].inputHash,person.inputHash);
  assert.equal(after.confirmed.values[after.stageNames[2]],1);
  assert.equal(after.confirmed.people[0].reviewedAt,late);
  assert.deepEqual(db.history.find(h=>h.meta.kind==="messages"&&h.events.length).events,saved.events);
  for(const mode of ["confirmed","inferred"])assert.deepEqual(after[mode].values,before[mode].values);
  originals[1].content="changed";
  await lines("messages-private-raw",originals);
  await privateExport(db,dir,{...meta,observedAt:"2025-02-02T00:00:00Z"});
  const changed=(await analyze(db,{corrections})).confirmed.people[0];
  assert.notEqual(changed.inputHash,person.inputHash);
  assert.equal(changed.reviewedAt,undefined);
  console.log("main hash equal",person.inputHash===after.confirmed.people[0].inputHash,"stage 3",after.confirmed.values[after.stageNames[2]],"body changed",changed.inputHash!==person.inputHash);
});

test("order chronology consults the source clock without changing the accounting time",async()=>{
  for(const [fields,reason] of [
    [{"baseInfo.createTime":"2025-01-01"},"time_zone_unknown"],
    [{"baseInfo.createTime":early},"order"],
    [{"baseInfo.createTimestamp":Date.parse(early),"baseInfo.createTime":"2025-01-01"},"order"]
  ]){
    const db=empty(meta.customer,meta.account);
    page(db,"inquiries",[{id:"i",buyer,at:"2025-01-01T01:00:00Z"}]);
    page(db,"rfqQuotes",[]);
    page(db,"orders",reportRows(db,"orders",[{buyer,id:"o",...fields}]));
    const report=await analyze(db);
    const [route]=report.confirmed.routeBuyers;
    assert.deepEqual([route.route,route.reason],[reason==="order"?"other":"unknown",reason]);
    assert.equal(report.confirmed.people[0].first,new Date(early).toISOString());
  }
});

test("normalized message and inquiry clocks retain their original uncertainty",async()=>{
  for(const kind of ["messages","inquiries"]){
    const db=empty(meta.customer,meta.account);
    const rawTime="2025-01-01 00:00:00";
    const row={id:"i",buyer,at:early};
    page(db,"inquiries",kind==="inquiries"?[{...row,item:{createTime:rawTime}}]:[]);
    if(kind==="messages")page(db,kind,[{...row,send_time:rawTime,role:"buyer",auto:false,is_auto_reply:false}]);
    page(db,"orders",[{id:"o",buyer,at:"2025-01-01T01:00:00Z"}]);
    page(db,"rfqQuotes",[]);
    const report=await analyze(db);
    assert.equal(report.confirmed.routeBuyers[0].reason,"time_zone_unknown");
    assert.equal(report.confirmed.people[0].first,early);
  }
});
