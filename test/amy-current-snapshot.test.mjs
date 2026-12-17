import test from "node:test";
import assert from "node:assert/strict";
import {coverage,current,empty,ingest} from "../lib/amy/ledger.mjs";

// One page key: same kind/source/from/to/page. Only observedAt, state and rows differ.
const page={customer:"studio",account:"fake",kind:"orders",from:"2024-01",to:"2024-02",page:1};
const row=(id,buyer,day)=>({id,buyer,at:"2024-01-"+String(day).padStart(2,"0"),currency:"EUR",minor:10});
const orders=db=>coverage(db).filter(p=>p.kind==="orders").map(p=>[p.state,p.count]);
const ids=db=>current(db).map(r=>r.id);

test("a successful 실제 0 refresh clears the page's earlier rows and reports 실제 0",()=>{
  const db=empty("studio","fake");
  ingest(db,{...page,observedAt:"2024-03-01T00:00:00.000Z",rows:[row("o1","buyer-a",2),row("o2","buyer-b",3)]});
  assert.deepEqual(orders(db),[["확보",2]]);
  assert.deepEqual(ids(db),["o1","o2"]);
  ingest(db,{...page,observedAt:"2024-04-01T00:00:00.000Z",state:"실제 0",rows:[]});
  assert.deepEqual(ids(db),[]);
  assert.deepEqual(orders(db),[["실제 0",0]]);
  assert.equal(db.history.length,2);
});

test("a non-empty refresh after 실제 0 keeps only its own rows",()=>{
  const db=empty("studio","fake");
  ingest(db,{...page,observedAt:"2024-03-01T00:00:00.000Z",rows:[row("o1","buyer-a",2),row("o2","buyer-b",3)]});
  ingest(db,{...page,observedAt:"2024-04-01T00:00:00.000Z",state:"실제 0",rows:[]});
  ingest(db,{...page,observedAt:"2024-05-01T00:00:00.000Z",rows:[row("o3","buyer-c",4)]});
  assert.deepEqual(ids(db),["o3"]);
  assert.deepEqual(orders(db),[["확보",1]]);
  assert.equal(db.history.length,3);
});

test("failed and permission-limited refreshes never delete the last successful rows",()=>{
  const db=empty("studio","fake");
  ingest(db,{...page,observedAt:"2024-03-01T00:00:00.000Z",rows:[row("o1","buyer-a",2),row("o2","buyer-b",3)]});
  ingest(db,{...page,observedAt:"2024-04-01T00:00:00.000Z",state:"권한 제한",rows:[]});
  assert.deepEqual(ids(db),["o1","o2"]);
  ingest(db,{...page,observedAt:"2024-05-01T00:00:00.000Z",state:"조회 실패",rows:[]});
  assert.deepEqual(ids(db),["o1","o2"]);
  assert.deepEqual(orders(db),[["조회 실패",0]]);
  assert.equal(db.history.length,3);
});

test("a non-empty incremental read still merges with the page's earlier rows",()=>{
  const db=empty("studio","fake");
  ingest(db,{...page,observedAt:"2024-03-01T00:00:00.000Z",rows:[row("o1","buyer-a",2),row("o2","buyer-b",3)]});
  ingest(db,{...page,observedAt:"2024-04-01T00:00:00.000Z",rows:[row("o3","buyer-c",4)]});
  assert.deepEqual(ids(db),["o1","o2","o3"]);
  assert.deepEqual(orders(db),[["확보",1]]);
});
