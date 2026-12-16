#!/usr/bin/env node
import {fileURLToPath} from "node:url";
import {amyJudge} from "../lib/amy/funnel.mjs";
import {extract,readDump} from "../lib/amy/reader.mjs";
import {readFile} from "node:fs/promises";
import {resolve,dirname} from "node:path";
import {update,ingest,keyOf,success} from "../lib/amy/ledger.mjs";
import {privateExport,reportRows} from "../lib/amy/import.mjs";
import {analyze} from "../lib/amy/report.mjs";

export async function analyzeJob(path,config){
  const read=async file=>JSON.parse(await readFile(resolve(dirname(path),file),"utf8"));
  const {account,customer,pages=[],rules,days,stageNames,delayMinutes,corrections}=await read(resolve(path));
  const dir=dirname(resolve(path));
  const reports=process.env.AMY_REPORTS;
  if(!reports)throw Error();
  const judge=amyJudge(config);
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
          rows=job.dump?await readDump(dir,meta):extract(await read(job.file),meta);
        }catch{
          ingest(db,{...meta,rows:[],state:"조회 실패"});
          db.checkpoint();
          continue;
        }
      }
      ingest(db,{...meta,rows:(job.report||job.dump)&&rows?reportRows(db,job.kind,rows,meta):rows});
      db.checkpoint();
    }
    return analyze(db,{rules,days,stageNames,delayMinutes,corrections,judge});
  },{path:resolve(path),model:judge?.model,rules});
  return {id:run.id,state:run.state};
}
if(process.argv[1]===fileURLToPath(import.meta.url)){
  analyzeJob(process.argv[2]).then(({id,state})=>console.log(id,state)).catch(()=>{
    console.error("AMY 분석 실패 · 비공개 경로, 범위, 계정, 원본 형식을 확인하세요.");
    process.exitCode=1;
  });
}
