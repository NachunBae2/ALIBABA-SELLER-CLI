import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,rm,stat} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {collect,current,empty,ingest,reconcile,update} from "../lib/amy/ledger.mjs";
const p={account:"fake",customer:"studio",from:"2024-01",to:"2024-02",kind:"inquiries",observedAt:"2024-03-01Z"};
test("resume only denied and failed pages, keep zero distinct",async()=>{
  const db=empty(p.customer,p.account),jobs=[1,2,3,4].map(page=>({...p,page}));
  await collect(db,jobs,({page})=>{
    if(page===1)return {rows:[]};
    if(page===2)return {rows:[{id:1}]};
    throw {status:page===3?403:500};
  });
  assert.deepEqual(Object.values(db.pages).map(x=>x.state),["실제 0","확보","권한 제한","조회 실패"]);
  const seen=[];
  await collect(db,jobs,({page})=>{seen.push(page);return {rows:[{id:1}]};});
  assert.deepEqual(seen,[3,4]);
  assert.equal(current(db).length,1);
});
test("private account and customer boundaries",async t=>{
  const dir=await mkdtemp(join(tmpdir(),"amy-"));
  t.after(()=>rm(dir,{recursive:true}));
  await update(dir,"studio","fake",db=>ingest(db,{...p,rows:[{id:"x"}]}));
  // Windows stat does not expose POSIX owner/group/other permissions.
  if (process.platform !== "win32") {
    assert.equal((await stat(join(dir,"amy.sqlite"))).mode&511,384);
  }
  for(const pair of [["studio","b"],["b","fake"]]) await update(dir,...pair,db=>{
    assert.equal(current(db).length,0);
    assert.throws(()=>ingest(db,p));
  });
});
test("level reconciliation and three states of profile activity",()=>{
  const db=empty(p.customer,p.account);
  ingest(db,{...p,rows:[{id:1,buyer:"a",trade:"T"}]});
  const row={account:"fake",trade_id:"T",inquiry_id:1,buyer_level:"L2"};
  assert.equal(reconcile(db,[{...row,buyer:"b"}])[0].matched,false);
  for(const date of ["2024-03-01","2024-04-01"]) ingest(db,{...p,kind:"profiles",observedAt:date,
    rows:[{...reconcile(db,[row])[0],activity:{productViews:0,validRFQ:null},statedCompany:"Fiction"}]});
  const [,a,b]=current(db);
  assert.notEqual(a.ref,b.ref);
  assert.deepEqual(Object.values(a.activity),[0,"미확보","미확보","미확보","미표시"]);
  assert.equal(a.verifiedBusiness,null);
});
