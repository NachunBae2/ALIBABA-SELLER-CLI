import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,readFile,writeFile,mkdir,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {spawnSync} from "node:child_process";
import {exportInquiries} from "../engine/inquiry_export.mjs";
import {dashboard} from "../lib/amy/publish.mjs";
import {withStore} from "../lib/amy/store.mjs";
import {empty,scopeKey} from "../lib/amy/ledger.mjs";
import {reportRows} from "../lib/amy/import.mjs";
import {marketing,reportHour} from "../lib/amy/metrics.mjs";

test("private export + existing report dump → versioned dashboard without sender or message",async t=>{
  const dir=await mkdtemp(join(tmpdir(),"amy-fixture-"));
  t.after(()=>rm(dir,{recursive:true}));
  const account="demo",customer="studio",buyer="synthetic-person";
  const item={id:1,tradeId:11,createTime:Date.parse("2024-05-05T12:00:00Z"),sender:{accountId:"contact"}};
  await exportInquiries({out:dir,account,privateRaw:true},{
    conversationPages:[[{cid:"room",contactAccountId:"contact",contactAliId:buyer}]],
    inquiryPages:[[item]],senderKeys:["accountId"],inquiryKey:q=>String(q.id),
    history:async()=>[{messageId:"m",body:"fiction-text",sendType:"receive",kind:"text",
      sendTime:item.createTime,raw:{messageId:"m",content:"fiction-text"}}]
  });
  const save=(file,obj)=>writeFile(join(dir,file),JSON.stringify(obj));
  await mkdir(join(dir,"raw"));
  await save("manifest.json",{account});
  await writeFile(join(dir,"raw","inquiries.jsonl"),[
    {replay:{kind:"inquiry"},json:{list:[item]}},
    {replay:{kind:"inquiry-extra"},json:{list:[{tradeId:11,userNewLevel:"L0"}]}}
  ].map(x=>JSON.stringify(x)).join("\n")+"\n");
  const p={from:"2024-05-01",to:"2024-05-31",observedAt:"2024-06-01T00:00Z"};
  await save("job.json",{customer,account,pages:[{...p,privateExport:"."},{...p,kind:"profiles",dump:"."},
    {...p,kind:"orders",file:"unavailable.json"}]});
  const invoke=()=>spawnSync(process.execPath,[resolve("bin/amy-analysis.mjs"),join(dir,"job.json")],
    {env:{...process.env,AMY_REPORTS:dir},encoding:"utf8"});
  for(let i=0;i<2;i++)assert.equal(invoke().status,0);
  const data=await dashboard(dir,account,customer);
  assert.equal(data.confirmed.people.length,1);
  assert.equal(data.confirmed.people[0].level,"L0");
  assert.equal(data.confirmed.people[0].levelSource,"subjectListExtraInfo.sender.userNewLevel");
  assert.equal(data.confirmed.people[0].state,"미판정");
  assert.equal(data.coverage.find(p=>p.kind==="orders").state,"조회 실패");
  assert.doesNotMatch(JSON.stringify(data),/synthetic-person|fiction-text/);
  assert.deepEqual(await dashboard(dir,account),{customers:[customer]});
  const runs=await withStore(dir,sql=>sql.prepare("SELECT run FROM analysis_run WHERE scope=? ORDER BY rowid").all(scopeKey(customer,account)));
  assert.equal(runs.length,2);
  assert.notEqual(runs[0].run,data.id);
  assert.equal((await dashboard(dir,account,customer,runs[0].run)).id,runs[0].run);
  assert.deepEqual(data.changes,[]);
  await assert.rejects(dashboard(dir,"other",customer));
  await assert.rejects(dashboard(dir,account,"another"));
});
test("ad report, partial keyword rank, currency units and explicit timezone only",()=>{
 const rows=reportRows(empty("sample","store"),"ads",[{date:"2024-04-01",keyword:"fixture",impressions:2,clicks:1,
   spend:1.5,spend_currency:"USD",inquiries:2,tm_chats:1}],{channel:"수동 광고"});
 const [a]=marketing(rows.map(r=>({...r,kind:"ads",meta:{page:1}})));
 assert.deepEqual([a.partialRank,a.cost,a.ctr,a.cpc,a.inquiries,a.chats,a.people],[true,150,.5,150,2,1,null]);
 assert.equal(reportHour("2024-04-01T00:00Z",null),null);
 assert.match(reportHour("2024-04-01T00:00Z","Asia/Seoul"),/09/);
});
