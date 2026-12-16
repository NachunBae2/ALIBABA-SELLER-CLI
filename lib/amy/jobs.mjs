import {readdir,readFile} from "node:fs/promises";
import {resolve} from "node:path";
import {analyzeJob} from "../../bin/amy-analysis.mjs";
import {dashboard} from "./publish.mjs";
import {withStore} from "./store.mjs";

// Discover only server-owned job files. Never take a path, key or model from the browser.
async function jobsFor(reports,account,dir){
  const saved=await withStore(reports,sql=>sql.prepare("SELECT customer,job FROM scopes WHERE account=? ORDER BY rowid").all(account));
  const jobs=new Map(saved.map(row=>[row.customer,row.job]));
  if(!dir)return jobs;
  const configured=new Set();
  for(const entry of await readdir(dir,{withFileTypes:true})){
    if(!entry.isFile() || !entry.name.endsWith(".json"))continue;
    const path=resolve(dir,entry.name);
    const job=JSON.parse(await readFile(path,"utf8"));
    if(!Array.isArray(job?.pages) || job.account!==account || typeof job.customer!=="string" || !job.customer.trim())continue;
    if(configured.has(job.customer))throw Error("중복 작업");
    configured.add(job.customer);
    jobs.set(job.customer,path);
  }
  return jobs;
}

export async function analysisRequest(agent,{account,customer,action,run}){
  const reports=agent.reports??process.env.AMY_REPORTS;
  if(!reports)throw Error("비공개 DB 설정 필요");
  const jobs=await jobsFor(reports,account,agent.jobs??process.env.AMY_JOBS);
  if(customer==null && !action)return {customers:[...jobs.keys()]};
  if(!jobs.has(customer))throw Error("작업 범위 오류");
  const path=jobs.get(customer);
  if(action==="refresh"){
    if(!path)throw Error("작업 설정 필요");
    return analyzeJob(path,{reports,expected:{account,customer}});
  }
  if(action!=null)throw Error("지원하지 않는 작업");
  const result=await dashboard(reports,account,customer,run,!!path);
  return {...result,canRefresh:!!path};
}
