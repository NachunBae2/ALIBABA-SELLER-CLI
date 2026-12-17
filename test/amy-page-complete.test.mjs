import test from "node:test";
import assert from "node:assert/strict";
import {coverage,current,empty,ingest} from "../lib/amy/ledger.mjs";
import {finances} from "../lib/amy/metrics.mjs";
import {analyze} from "../lib/amy/report.mjs";

// PR #84 P2: one page key first reads [A,B], then a complete read returns [A].
// B must leave the current orders and the funnel. A read that only covers part of
// the page still merges, and a failed read keeps the last good rows.
const base={customer:"studio",account:"fake",kind:"orders",from:"2024-01",to:"2024-02",page:1};
const order=(id,buyer,minor=100)=>({id,buyer,at:"2024-01-05T00:00:00Z",currency:"EUR",minor});
const pay=(order,minor)=>({id:"tx-"+order,order,type:"payment",minor,currency:"EUR",at:"2024-01-06T00:00:00Z"});
const read=(db,{rows=[],state,complete,page=1,observedAt})=>
  ingest(db,{...base,page,state,complete,rows,observedAt});
const funds=(db,rows,observedAt)=>ingest(db,{...base,kind:"funds",rows,observedAt});
const orders=rows=>rows.filter(r=>r.kind==="orders");
const ids=db=>orders(current(db)).map(r=>r.id).sort();
const coverageOf=db=>coverage(db).filter(p=>p.kind==="orders").map(p=>[p.state,p.count]);
const paid=rows=>finances(rows).orders.reduce((sum,o)=>sum+(o.paid??0),0);
const amounts={A:100,B:250,C:10,D:1};
const fund=(db,...names)=>
  funds(db,names.map(n=>pay(n,amounts[n])),"2024-03-01T00:00:00Z");

// The dashboard reads the same ledger, so order totals and funnel counts must agree.
async function view(db){
  const rows=current(db),run=await analyze(db),values=run.confirmed.values;
  return {ids:orders(rows).map(r=>r.id).sort(),orders:finances(rows).orders.length,
    paid:paid(rows),reportedPaid:values["paid EUR"]??0,buyers:values.buyers,
    stage1:values["유입"],stage5:values["주문서"]};
}
const all=(ids,paid)=>({ids,orders:ids.length,paid,reportedPaid:paid,buyers:ids.length,
  stage1:ids.length,stage5:ids.length});

test("a complete refresh that drops a row removes it from totals and the funnel",async()=>{
  const db=empty("studio","fake");
  read(db,{observedAt:"2024-03-01T00:00:00Z",complete:true,rows:[order("A","buyer-a"),order("B","buyer-b")]});
  fund(db,"A","B");
  assert.deepEqual(await view(db),all(["A","B"],350));
  assert.deepEqual(coverageOf(db),[["확보",2]]);
  read(db,{observedAt:"2024-04-01T00:00:00Z",complete:true,rows:[order("A","buyer-a")]});
  assert.deepEqual(await view(db),all(["A"],100));
  assert.deepEqual(coverageOf(db),[["확보",1]]);
  assert.equal(db.history.length,3);
  assert.throws(()=>read(db,{observedAt:"2024-05-01T00:00:00Z",complete:"yes",rows:[order("A","buyer-a")]}));
});

test("a failed or denied read after a complete success keeps the last good rows",async()=>{
  const db=empty("studio","fake");
  read(db,{observedAt:"2024-03-01T00:00:00Z",complete:true,rows:[order("A","buyer-a"),order("B","buyer-b")]});
  fund(db,"A","B");
  read(db,{observedAt:"2024-04-01T00:00:00Z",state:"조회 실패"});
  assert.deepEqual(await view(db),all(["A","B"],350));
  read(db,{observedAt:"2024-05-01T00:00:00Z",state:"권한 제한"});
  assert.deepEqual(await view(db),all(["A","B"],350));
  assert.deepEqual(coverageOf(db),[["권한 제한",0]]);
  assert.equal(db.history.length,4);
});

test("a successful 실제 0 still empties the page and the funnel",async()=>{
  const db=empty("studio","fake");
  read(db,{observedAt:"2024-03-01T00:00:00Z",complete:true,rows:[order("A","buyer-a"),order("B","buyer-b")]});
  fund(db,"A","B");
  // "zero rows" and "read only part of the page" contradict each other. Refuse the input
  // instead of guessing whether to clear the rows or keep them.
  assert.throws(()=>read(db,{observedAt:"2024-04-01T00:00:00Z",state:"실제 0",complete:false,rows:[]}),/상태 오류/);
  assert.deepEqual(await view(db),all(["A","B"],350));
  read(db,{observedAt:"2024-05-01T00:00:00Z",state:"실제 0",rows:[]});
  assert.deepEqual(await view(db),all([],0));
  assert.deepEqual(coverageOf(db),[["실제 0",0]]);
});

test("a partial read merges with the page's rows instead of replacing them",async()=>{
  const db=empty("studio","fake");
  read(db,{observedAt:"2024-03-01T00:00:00Z",complete:true,rows:[order("A","buyer-a"),order("B","buyer-b")]});
  fund(db,"A","B","C","D");
  // Shorter list, next page still pending: an explicit partial read.
  read(db,{observedAt:"2024-04-01T00:00:00Z",complete:false,rows:[order("C","buyer-c")]});
  // No completeness claim at all keeps the historical merge behaviour.
  read(db,{observedAt:"2024-05-01T00:00:00Z",rows:[order("D","buyer-d")]});
  assert.deepEqual(await view(db),all(["A","B","C","D"],361));
  // A later complete read is authoritative again, including over merged partial rows.
  read(db,{observedAt:"2024-06-01T00:00:00Z",complete:true,rows:[order("A","buyer-a"),order("C","buyer-c")]});
  assert.deepEqual(await view(db),all(["A","C"],110));
});

test("a row moving from page 1 to page 2 is neither lost nor counted twice",async()=>{
  const db=empty("studio","fake");
  read(db,{observedAt:"2024-03-01T00:00:00Z",complete:true,page:1,rows:[order("A","buyer-a"),order("B","buyer-b")]});
  read(db,{observedAt:"2024-03-01T00:00:00Z",complete:true,page:2,rows:[order("C","buyer-c")]});
  fund(db,"A","B","C");
  assert.deepEqual([ids(db),paid(current(db))],[["A","B","C"],360]);
  // B moved to page 2, so page 1 legitimately lost it in the same refresh round.
  read(db,{observedAt:"2024-04-01T00:00:00Z",complete:true,page:1,rows:[order("A","buyer-a")]});
  read(db,{observedAt:"2024-04-01T00:00:00Z",complete:true,page:2,rows:[order("B","buyer-b"),order("C","buyer-c")]});
  const rows=current(db);
  assert.deepEqual(rows.filter(r=>r.kind==="orders").map(r=>r.id).sort(),["A","B","C"]);
  assert.equal(new Set(rows.map(r=>r.ref)).size,rows.length);
  assert.equal(paid(rows),360);
  assert.deepEqual(coverageOf(db),[["확보",1],["확보",2]]);
  const values=(await analyze(db)).confirmed.values;
  assert.deepEqual([values.buyers,values["유입"],values["주문서"],values["paid EUR"]],[3,3,3,360]);
});

test("reads recorded out of observation order follow the observation time",async()=>{
  const db=empty("studio","fake");
  // Newer complete snapshot is stored first, then an older complete snapshot arrives.
  read(db,{observedAt:"2024-06-01T00:00:00Z",complete:true,rows:[order("A","buyer-a")]});
  read(db,{observedAt:"2024-03-01T00:00:00Z",complete:true,rows:[order("A","buyer-a"),order("B","buyer-b")]});
  assert.deepEqual(ids(db),["A"]);
  // An older 실제 0 cannot erase rows a newer snapshot proved present.
  read(db,{observedAt:"2024-04-01T00:00:00Z",state:"실제 0",rows:[]});
  assert.deepEqual(ids(db),["A"]);
  // A later partial read still merges and never resurrects the superseded row.
  read(db,{observedAt:"2024-07-01T00:00:00Z",complete:false,rows:[order("C","buyer-c")]});
  assert.deepEqual(ids(db),["A","C"]);
  const rows=current(db);
  assert.deepEqual(rows.map(r=>[r.id,r.meta.observedAt]),
    [["A","2024-06-01T00:00:00Z"],["C","2024-07-01T00:00:00Z"]]);
  assert.equal(paid(rows),0);
});
