// Synthetic, loopback only. No seller CLI, model or account configuration.
import {mkdtemp,rm,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createBridge} from "../lib/codex-bridge.mjs";
import {empty,ingest} from "../lib/amy/ledger.mjs";
import {analyze} from "../lib/amy/report.mjs";
import {publish} from "../lib/amy/publish.mjs";
import {purposes,reasons} from "../lib/amy/funnel.mjs";
import {channels} from "../lib/amy/metrics.mjs";

const dir=await mkdtemp(join(tmpdir(),"amy-demo-"));
const accountsFile=join(dir,"accounts.json");
const customers=[{account:"Demo",customer:"가상 스튜디오 A"},{account:"Demo",customer:"가상 스튜디오 B"},{account:"Other",customer:"가상 마켓 C"}];
await writeFile(accountsFile,JSON.stringify({Demo:{},Other:{}}));
await writeFile(join(dir,"customers.json"),JSON.stringify(customers));
for(const [index,scope] of customers.entries()){
  const db=empty(scope.customer,scope.account);
  const now="2025-09-16T05:30:00Z";
  const base={...scope,from:"2025-01-01",to:"2025-09-15",observedAt:now,zone:"UTC"};
  const rows={inquiries:[],messages:[],profiles:[],orders:[],funds:[],ads:[],traffic:[]};
  let i=0;
  for(const [month,size] of (index?[index]:[6,8,11,9,0,14,11,4,2]).entries()){
    for(let n=0;n<size;n++,i++){
      const date=d=>new Date(Date.UTC(2025,month,d+1)).toISOString();
      const buyer="demo-"+i,product=["가상 패키지","가상 용기","가상 라벨"][i%3];
      const row={buyer,product,at:date(0),id:buyer};
      rows.inquiries.push({...row,country:["DE","JP",null,"CA","TH"][i%5]});
      rows.profiles.push({...row,level:i%5?"L"+(i%4):null,levelSource:"가상 문의 목록",verified:true,officialBusiness:"가상",statedCompany:"가상",
        activity:{validRFQ:0,loginDays:3},activityPeriod:"가상 30일"});
      const order=i%4===0||i%9===0;
      const path=i%9===0?[]:i%4===0?[2,3,4,7,...(i%8===0?[8]:[])]:[2,3,4].slice(0,i%4);
      rows.messages.push({...row,role:"buyer",format:"text",body:"fixture "+i});
      for(const stage of path) rows.messages.push({...row,id:buyer+"-"+stage,at:date(stage===8 && i===8 ? 42 : stage),role:"buyer",format:"text",body:String(stage)});
      if(order){
        rows.orders.push({...row,at:date(5),sample:true,shippingCountry:"JP",currency:"EUR",minor:4500});
        rows.funds.push({...row,at:date(6),order:buyer,type:"payment",currency:"EUR",minor:4500});
        if (i===8 || i===24) {
          const id=buyer+"-repeat";
          rows.orders.push({...row,id,at:date(10),currency:"EUR",minor:2200});
          rows.funds.push({...row,id,at:date(11),order:id,type:"payment",currency:"EUR",minor:2200});
        }
      }
    }
  }
  channels.forEach((channel,j)=>rows[j<2?"traffic":"ads"].push({channel,id:j,day:"2025-01-01",reported:"2025-01-02",
    impressions:250+j*120,clicks:25+j,visits:j===1?null:14,currency:"EUR",costMinor:j>1?270+j*30:null,
    actions:[{type:"inquiry",event:"i"+j,buyer:"demo-0"},{type:"chat",event:"c"+j}]}));
  for(const [kind,items] of Object.entries(rows)){
    if(kind!=="inquiries"||index){
      ingest(db,{...base,kind,rows:items});
      continue;
    }
    // Leave a real coverage gap in the synthetic series, distinct from collected zeros.
    for(const month of ["01","02","03","04","05","06","07","08","09"]){
      const from="2025-"+month+"-01";
      const to=month==="09"?base.to:new Date(Date.UTC(2025,Number(month),0)).toISOString().slice(0,10);
      ingest(db,{...base,kind,from,to,rows:items.filter(row=>row.at.slice(0,7)===from.slice(0,7)),
        state:month==="05"?"조회 실패":undefined});
    }
  }
  const judge={model:"가상 판정기",anonymize:v=>v,async decide({events}){
    const texts=events.filter(e=>e.text);
    const n=Number(texts[0].text.split(" ")[1]);
    if(process.argv.includes("--screening-failed")){
      if(index || n===0)throw Object.assign(Error("fixture"),{code:"upstream"});
      if(n===4)throw new SyntaxError();
    }
    return {verdict:"confirmed",qualified:n%3!==1,primary:purposes[n%4],secondary:[],evidence:texts[0].ref,
      stages:texts.slice(1).map(e=>({stage:Number(e.text),ref:e.ref,sentence:1,verdict:"confirmed",reason:"가상 협의 기록"})),
      exit:reasons[n%3],conditions:[],request:"샘플 규격과 도착 일정 문의",reply:"규격별 납기 안내",summary:"조건 확인",
      gap:"운임 미확인",next:"운임과 수량별 견적 확인",signals:["구체 수량","시한",...(n%4===0&&n%9!==0?["후속 문의"]:[])]};
  }};
  await publish(dir,scope.customer,scope.account,await analyze(db,{judge,now}));
}
process.env.SELLER_ACCOUNT="Demo";
const bridge=await createBridge({root:"workspace",agent:{accountsFile,reports:dir,launch:()=>{throw Error("demo");}}});
console.log(bridge.url);
async function stop(){await bridge.close();await rm(dir,{recursive:true,force:true});}
process.once("SIGINT",stop);
process.stdin.once("end",stop).resume();
