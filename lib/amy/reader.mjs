import {spawnSync} from "node:child_process";
import {readFile} from "node:fs/promises";
import {resolve} from "node:path";
import {fileURLToPath} from "node:url";
import {pythonCmd} from "../platform.mjs";

const reports={
  profiles:["inquiry-list","inquiries"],orders:["orders-list","orders-list"],
  shipping:["logistics-orders","logistics_orders"],funds:["orders-refunds","orders_refunds"],
  traffic:["store-summary","store_summary"],ads:["ads-daily","ad_daily"]
};
export function reportComplete(data,job){
  const checks=data.completeness;
  if(data.incomplete||data.errors?.length||checks?.some(c=>[false,"no"].includes(c.complete)))
    throw Error("조회 실패");
  if(job.complete===false||data.complete===false)return false;
  if(!checks?.length)return job.complete;
  const covers=c=>(c.from??c.start??job.from)<=job.from&&(c.to??c.end??job.to)>=job.to;
  if(covers(data)&&checks.every(c=>c.complete===true&&covers(c)))return true;
  return false;
}

export function extract(data,job){
  return extractPage(data,job).rows;
}
export function extractPage(data,job){
  if(data.account!=null&&data.account!==job.account||data.customer!=null&&data.customer!==job.customer)
    throw Error("계정 불일치");
  const rows=Array.isArray(data)?data:data.rows??data[reports[job.kind]?.[1]];
  // The local report engine signals a failed collection with a non-empty errors table beside an
  // empty result table (engine/store_metrics.py, engine/menu_reads.py). Never read that as zero.
  if(!Array.isArray(rows))throw Error("조회 실패");
  return {rows,complete:reportComplete(data,job)};
}

// Invoke the CLI's local report engine only. It has no live-account fallback.
export async function readDump(dir,job){
  return (await readDumpPage(dir,job)).rows;
}
export async function readDumpPage(dir,job){
  const dump=resolve(dir,job.dump);
  const manifest=JSON.parse(await readFile(resolve(dump,"manifest.json"),"utf8"));
  if(!manifest.account||manifest.account!==job.account)throw Error("계정 불일치");
  const [exe,...args]=pythonCmd();
  const [command]=reports[job.kind];
  const script=fileURLToPath(new URL("../../engine/report.py",import.meta.url));
  const {status,stdout}=spawnSync(exe,[...args,script,command,"--from",dump,"--format","json",
    "--start",job.from,"--end",job.to,...(job.level?["--level",job.level]:[])],
    {encoding:"utf8",maxBuffer:128*1024*1024,timeout:120000});
  if(status!==0)throw Error("조회 실패");
  return extractPage(JSON.parse(stdout),job);
}
