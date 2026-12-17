import {scopeKey} from "./ledger.mjs";
import {withStore} from "./store.mjs";

export async function dashboard(dir,account,customer,run,allowNew=false,readOnlyDb=null){
  if(!dir)return {customers:[]};
  const read=sql=>{
    if(customer==null)return {customers:sql.prepare("SELECT customer FROM scopes WHERE account=? ORDER BY rowid")
      .all(account).map(r=>r.customer)};
    const scope=scopeKey(customer,account);
    const row=sql.prepare(`SELECT a.run,a.state,d.payload FROM analysis_run a
      LEFT JOIN dashboard_snapshot d USING(scope,run)
      WHERE a.scope=? AND (? IS NULL OR a.run=?) ORDER BY a.rowid DESC LIMIT 1`)
      .get(scope,run??null,run??null);
    if(!row && run==null && allowNew)return {state:"new"};
    if(!row)throw Error("범위 오류");
    if(readOnlyDb && (!row.payload || ["running","failed"].includes(row.state)))
      return {state:row.state,id:row.run};
    if(!row.payload)return {state:row.state};
    const {fingerprints,...snapshot}=JSON.parse(row.payload);
    if(readOnlyDb){
      if(snapshot.id!==row.run)throw Error("범위 오류");
      return snapshot;
    }
    const links=sql.prepare("SELECT raw_ref,buyer FROM attribution WHERE scope=? AND run=? GROUP BY raw_ref,buyer")
      .all(scope,snapshot.id);
    snapshot.attribution=Object.groupBy(links,l=>l.raw_ref);
    return snapshot;
  };
  return readOnlyDb?read(readOnlyDb):withStore(dir,read);
}
