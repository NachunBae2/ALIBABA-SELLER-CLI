#!/usr/bin/env node
import {fileURLToPath} from "node:url";
import {localJudge} from "../lib/amy/local-judge.mjs";
import {extractPage,readDumpPage} from "../lib/amy/reader.mjs";
import {readFile} from "node:fs/promises";
import {resolve,dirname} from "node:path";
import {checkEmptyReport,update,ingest,keyOf,success} from "../lib/amy/ledger.mjs";
import {privateExport,reportRows} from "../lib/amy/import.mjs";
import {analyze} from "../lib/amy/report.mjs";

export async function analyzeJob(path,{reports=process.env.AMY_REPORTS,expected}={}){
  const read=async file=>JSON.parse(await readFile(resolve(dirname(path),file),"utf8"));
  const {account,customer,pages=[],judge:settings,rules,days,stageNames,delayMinutes,corrections}=await read(resolve(path));
  const dir=dirname(resolve(path));
  if(process.env.SELLER_ACCOUNT && process.env.SELLER_ACCOUNT!==account)throw Error("작업 범위 불일치");
  if(!reports || expected && (expected.account!==account || expected.customer!==customer))throw Error("작업 범위 불일치");
  const run=await update(reports,customer,account,async db=>{
    for(const job of pages){
      const meta={customer,account,...job};
      if(meta.account!==account||meta.customer!==customer)throw Error();
      if(job.resume&&!job.refresh&&success(db.pages[keyOf(meta)]))continue;
      if(job.privateExport){
        await privateExport(db,resolve(dir,job.privateExport),meta);
        db.checkpoint();
        continue;
      }
      let rows=job.rows;
      if(job.file||job.dump){
        try{
          const page=job.dump?await readDumpPage(dir,meta):extractPage(await read(job.file),meta);
          rows=page.rows;
          meta.complete=page.complete;
          checkEmptyReport(db,meta,page);
        }catch{
          ingest(db,{...meta,rows:[],state:"조회 실패"});
          db.checkpoint();
          continue;
        }
      }
      ingest(db,{...meta,rows:(job.report||job.dump)&&rows?reportRows(db,job.kind,rows,meta):rows});
      db.checkpoint();
    }
    const judge=localJudge(settings,db);
    return analyze(db,{rules,days,stageNames,delayMinutes,corrections,judge});
  },{path:resolve(path),rules});
  return {id:run.id,state:run.state};
}
if(process.argv[1]===fileURLToPath(import.meta.url)){
  analyzeJob(process.argv[2]).then(({id,state})=>console.log(id,state)).catch(()=>{
    console.error("AMY 분석 실패 · 비공개 경로, 범위, 계정, 원본 형식을 확인하세요.");
    process.exitCode=1;
  });
}
