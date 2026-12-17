import {constants,readFileSync} from "node:fs";
import {mkdir,open,unlink} from "node:fs/promises";
import {join} from "node:path";
import {randomUUID} from "node:crypto";
import {empty,hash,keyOf,current} from "./ledger.mjs";
import {marketingEvents} from "./metrics.mjs";

const schema=readFileSync(new URL("./schema.sql",import.meta.url),"utf8");
function transaction(sql,fn){
  sql.exec("BEGIN IMMEDIATE");
  try { fn(); sql.exec("COMMIT"); }
  catch(error){ sql.exec("ROLLBACK"); throw error; }
}

export async function withStore(dir,fn){
  await mkdir(dir,{recursive:true,mode:0o700});
  const file=join(dir,"amy.sqlite");
  const handle=await open(file,constants.O_CREAT|constants.O_RDWR|constants.O_NOFOLLOW,0o600);
  try {
    const stat=await handle.stat();
    if(!stat.isFile() || stat.nlink!==1)throw Error("비공개 DB 파일 필요");
    await handle.chmod(0o600);
  } finally { await handle.close(); }
  const {DatabaseSync}=await import("node:sqlite");
  const sql=new DatabaseSync(file);
  try {
    sql.exec("PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA temp_store=MEMORY");
    if(!sql.prepare("PRAGMA user_version").get().user_version)transaction(sql,()=>{
      if(!sql.prepare("PRAGMA user_version").get().user_version)sql.exec(schema);
    });
    return await fn(sql);
  } finally { sql.close(); }
}

function saveAnalysis(sql,db,run,members){
  const scope=db.scope, id=run.id;
  const state=run.confirmed.reviews.status==="연결 불가"?"failed":run.state==="완료"?"ready":"partial";
  sql.prepare("UPDATE analysis_run SET raw_version=?,model=?,rules=?,state=? WHERE scope=? AND run=?")
    .run(run.rawVersion,run.model,run.rules,state,scope,id);
  const buyer=sql.prepare("INSERT INTO buyer_snapshot VALUES(?,?,?,?,?,?,?,?,?,?,?)");
  const evidence=sql.prepare("INSERT INTO evidence VALUES(?,?,?,?,?,?,?,?,?,?)");
  const known=new Set();
  for(const m of members){
    known.add(m.id);
    const q=m.label?.verdict==="confirmed" && (!m.reviewHold || m.label.qualified)?m.label.qualified:null;
    buyer.run(scope,id,m.id,m.month??"unknown",m.country,m.level??null,m.observed??null,
      m.levelSource??null,q==null?null:Number(q),m.state,m.inputHash);
    for(const [i,e] of m.evidence.entries()){
      evidence.run(scope,id,m.id,String(i),e.ref,new Date(e.at).toISOString(),e.origin,e.stage,e.verdict,"stage");
    }
    for(const order of m.orders)for(const tx of order.events){
      if(Number.isFinite(Date.parse(tx.at)))evidence.run(scope,id,m.id,"funds:"+tx.ref,tx.ref,
        new Date(tx.at).toISOString(),"ledger",null,"confirmed",tx.type);
    }
    if(m.label?.evidenceAt)evidence.run(scope,id,m.id,"purpose",m.label.evidence,m.label.evidenceAt,
      m.reviewedAt?"review":"ai",null,m.label.verdict,"purpose");
  }
  const fact=sql.prepare("INSERT INTO marketing_fact VALUES(?,?,?,?,?,?,?,?,?,?,?)");
  const link=sql.prepare("INSERT INTO attribution VALUES(?,?,?,?,?,?)");
  const {facts,actions}=marketingEvents(current(db));
  for(const f of facts)fact.run(scope,id,f.ref,f.day??null,f.channel??null,f.campaign??null,
    f.currency??null,f.costMinor??null,f.impressions??null,f.clicks??null,f.visits??null);
  for(const a of actions){
    const member=hash([scope,a.buyer]).slice(0,12);
    if(a.buyer && known.has(member))link.run(scope,id,a.ref,member,a.type,hash([scope,a.type,a.event]));
  }
  sql.prepare("INSERT INTO dashboard_snapshot VALUES(?,?,?)").run(scope,id,JSON.stringify(run));
}

export async function updateStore(dir,customer,account,fn,job){
  const db=empty(customer,account), scope=db.scope;
  return withStore(dir,async sql=>{
    // Serialize one scope without holding a SQLite write transaction during model calls.
    const path=join(dir,scope+".lock");
    const lock=await open(path,"wx",0o600);
    try {
      sql.prepare("INSERT INTO scopes VALUES(?,?,?,?) ON CONFLICT(scope) DO UPDATE SET job=coalesce(excluded.job,job)")
        .run(scope,customer,account,job?.path??null);
      for(const {payload} of sql.prepare("SELECT payload FROM ledger_page WHERE scope=? ORDER BY seq").iterate(scope)){
        const page=JSON.parse(payload),key=keyOf(page.meta);
        db.history.push(page);
        if(!db.pages[key]||Date.parse(db.pages[key].observedAt)<=Date.parse(page.meta.observedAt))db.pages[key]=page.meta;
      }
      let offset=db.history.length;
      const insert=sql.prepare("INSERT INTO ledger_page VALUES(?,?,?)");
      db.checkpoint=()=>transaction(sql,()=>{
        for(;offset<db.history.length;offset++)insert.run(scope,offset,JSON.stringify(db.history[offset]));
      });
      const previous=sql.prepare("SELECT payload FROM dashboard_snapshot WHERE scope=? ORDER BY rowid DESC LIMIT 1").get(scope);
      if(previous)db.runs.push(JSON.parse(previous.payload));
      const lookup=sql.prepare("SELECT checked_json FROM label_cache WHERE scope=? AND buyer=? AND input_hash=? AND model=? AND rules=?");
      const cache=[];
      db.cached=(...args)=>{
        const row=lookup.get(scope,...args);
        return row && JSON.parse(row.checked_json);
      };
      db.remember=(...args)=>cache.push(args);
      if(job){
        db.runId=randomUUID();
        sql.prepare("INSERT INTO analysis_run VALUES(?,?,?,?,?, 'running')")
          .run(scope,db.runId,"pending",job.model??"미연결",job.rules??"v1");
      }
      const result=await fn(db);
      db.checkpoint();
      transaction(sql,()=>{
        const put=sql.prepare("INSERT OR IGNORE INTO label_cache VALUES(?,?,?,?,?,?)");
        for(const entry of cache)put.run(scope,...entry);
        if(job)saveAnalysis(sql,db,result,db.snapshots);
      });
      return result;
    } catch(error){
      if(db.runId)sql.prepare("UPDATE analysis_run SET state='failed' WHERE scope=? AND run=?").run(scope,db.runId);
      throw error;
    } finally {await lock.close();await unlink(path);}
  });
}
