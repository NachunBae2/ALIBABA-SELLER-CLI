import {readFile,mkdir} from "node:fs/promises";
import {join} from "node:path";
import {scopeKey,hash} from "./ledger.mjs";
import {save} from "../../engine/inquiry_export.mjs";

export async function publish(dir,customer,account,run){
  const folder=join(dir,hash(account));
  await mkdir(folder,{recursive:true,mode:0o700});
  const {fingerprints,...snapshot}=run;
  await save(join(folder,scopeKey(customer,account)+".json"),JSON.stringify(snapshot));
}
export async function dashboard(dir,account,customer){
  if(!dir)return {customers:[]};
  const list=JSON.parse(await readFile(join(dir,"customers.json"),"utf8"));
  const customers=list.filter(r=>r.account===account).map(r=>r.customer);
  if(!customer)return {customers};
  if(!customers.includes(customer))throw Error("범위 오류");
  return JSON.parse(await readFile(join(dir,hash(account),scopeKey(customer,account)+".json"),"utf8"));
}
