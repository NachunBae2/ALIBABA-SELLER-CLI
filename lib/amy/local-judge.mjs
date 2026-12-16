import {createChatLauncher} from "./chat-launcher.mjs";
import {amyJudge} from "./funnel.mjs";
import {current} from "./ledger.mjs";

// Only message text passes through this function. Account, profile and order
// objects stay in the private ledger. Replace known names as well as contacts.
function anonymizer(db){
  const identifiers=new Set([db.account,db.customer]);
  const fields=/^(?:buyer|cid|accountId|aliId|buyerId|memberId|name|realName|fullName|contactName|buyerName|senderName|nickName|displayName|company|companyName|statedCompany|officialBusiness|address|email|phone|mobile|whatsapp|wechat|website)$/i;
  function collect(obj){
    for(const [key,value] of Object.entries(obj)){
      if(value && typeof value==="object")collect(value);
      else if(fields.test(key) && value!=null && String(value).trim().length>1)identifiers.add(String(value).trim());
    }
  }
  for(const row of current(db))collect(row.raw);
  const names=[...identifiers].sort((a,b)=>b.length-a.length)
    .map(s=>s.replace(/[.*+?^${}()|[\]\\]/g,"\\$&"));
  const known=new RegExp(names.join("|"),"giu");
  return text=>text
    .replace(/(?:https?:\/\/|www\.)\S+|[^\s@]+@[^\s@]+|@[\w.-]+/giu,"[contact]")
    .replace(/(?:\+?\d[\s().-]*){7,}\d/g,"[phone]")
    .replace(/(?:whatsapp|wechat|telegram|카카오톡|위챗)\s*[:=]?\s*[\w.-]+/giu,"[contact]")
    .replace(known,"[private]");
}

export function localJudge(settings,db){
  if(settings==null)return null;
  const {baseUrl,model,keyEnv,timeoutMs}=settings;
  if(Object.keys(settings).some(k=>!["baseUrl","model","keyEnv","timeoutMs"].includes(k)) ||
    typeof baseUrl!=="string" || !/^https?:\/\/127\.0\.0\.1(?::\d+)?(?:\/v1)?\/?$/.test(baseUrl) ||
    typeof model!=="string" || !model.trim() ||
    (keyEnv!==undefined && (typeof keyEnv!=="string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(keyEnv))))
    throw Error("로컬 판정 설정 오류");
  const apiKey=keyEnv && process.env[keyEnv];
  if(keyEnv && !apiKey)throw Error("판정 키 설정 필요");
  const launch=createChatLauncher({baseUrl,model,apiKey,paid:false,allowlist:["127.0.0.1"]});
  const judge=amyJudge({model,launch,timeoutMs,anonymize:anonymizer(db),route:"Hermes+Qoder",paid:false});
  let blocked;
  return {...judge,async decide(input,signal){
    if(blocked)throw blocked;
    try {
      const result=await judge.decide(input,signal);
      if(apiKey && JSON.stringify(result).includes(apiKey))throw new SyntaxError("검토 필요");
      return result;
    } catch(error){
      if(["auth","rate_limit"].includes(error.code))blocked=error;
      throw error;
    }
  }};
}
