// Find the end of the first object without mistaking braces inside strings,
// trailing prose or another example for part of the answer.
export function firstObject(text) {
  const start=typeof text==="string"?text.indexOf("{"):-1;
  if(start>=0){
    let depth=0, quoted=false;
    for(let i=start;i<text.length;i++){
      const c=text[i];
      if(quoted && c==="\\"){ i++; continue; }
      if(c==='"')quoted=!quoted;
      if(quoted)continue;
      if(c==="{")depth++;
      if(c==="}" && --depth===0){
        try { return JSON.parse(text.slice(start,i+1)); }
        catch { break; }
      }
    }
  }
  throw new SyntaxError("검토 필요");
}

export const allowedStages=Object.freeze([2,3,4,7,8]);

function stageNumber(value){
  if(typeof value!=="string")return value;
  // Accept a single numbered stage, never a range, decimal or free-text guess.
  const match=/^(?:stage\s*)?(\d+)(?:\s*단계)?$/i.exec(value.trim());
  return match?Number(match[1]):null;
}

export class SchemaError extends Error {
  constructor(fields,stageAudit){
    super("검토 필요");
    this.code="schema";
    this.fields=[...fields];
    this.stageAudit=stageAudit;
  }
}

// Only validator-defined paths can reach diagnostics or the correction prompt.
export function checkLabel(x,events,clean,schema,corroborated){
  const refs=new Map(events.map(e=>[e.ref,e]));
  const errors=new Set();
  const check=(field,ok)=>{if(!ok)errors.add(field);};
  const usable=e=>e && !e.auto && !["file","system"].includes(e.format);
  const array=key=>{
    if(Array.isArray(x?.[key]))return x[key];
    errors.add(key);
    return [];
  };
  const text=(field,value)=>{
    if(typeof value!=="string" || value.length>500){errors.add(field);return;}
    const safe=clean(value);
    check(field,typeof safe==="string");
    return safe;
  };
  check("verdict",schema.verdict.includes(x?.verdict));
  check("qualified",[true,false,null].includes(x?.qualified));
  check("primary",(!x?.qualified && x?.primary==null) || schema.primary.includes(x?.primary));
  const secondary=array("secondary"), signals=array("signals");
  check("secondary",secondary.every(p=>schema.primary.includes(p)&&p!==x.primary));
  check("signals",signals.every(s=>schema.signals.includes(s)));
  check("exit",x?.exit==null||schema.exit.includes(x.exit));
  check("evidence",usable(refs.get(x?.evidence)));
  const stages=[], stageDiagnostics=[], excluded=[];
  for(const item of array("stages")){
    const {stage:raw,ref,sentence,verdict,reason}=item??{};
    const type=typeof raw;
    const stage=stageNumber(raw);
    const allowed=allowedStages.includes(stage);
    stageDiagnostics.push({type:type==="string"||type==="number"?type:"other",allowed});
    const e=refs.get(ref);
    if(!allowed || !usable(e) || !["messages","terms","inquiries"].includes(e.kind)){
      excluded.push(stage);
      continue;
    }
    check("stages.verdict",schema.verdict.includes(verdict));
    check("stages.sentence",Number.isSafeInteger(sentence)&&sentence>0);
    stages.push({stage,ref,sentence,verdict,reason:text("stages.reason",reason),at:e.at,origin:"ai"});
  }
  // Decide before discarding the input. Never persist rejected values or references.
  const requiresReview=excluded.some(stage=>!corroborated?.(stage,x?.verdict==="confirmed"?stages:[]));
  const stageAudit={stageDiagnostics,droppedStageCount:excluded.length,requiresReview};
  const conditions=array("conditions").map(item=>{
    const {ref,topics,quantity,unit}=item??{};
    const body=refs.get(ref)?.text;
    check("conditions.ref",refs.has(ref));
    check("conditions.topics",Array.isArray(topics)&&topics.every(t=>schema.conditions[0].topics.includes(t)));
    for(const [field,value] of Object.entries({quantity,unit})){
      if(value!=null)check("conditions."+field,typeof value==="string"&&value.trim().length>0&&typeof body==="string"&&body.includes(value));
    }
    return {ref,topics,quantity,unit};
  });
  const summaries=Object.fromEntries(["request","reply","summary","gap","next"].map(k=>[k,text(k,x?.[k])]));
  const validated={signals,stages,conditions,exit:x?.exit,...summaries};
  if(errors.size){
    const error=new SchemaError(errors,stageAudit);
    // Only expose independently validated fields if the purpose reference alone failed.
    if(errors.size===1 && errors.has("evidence")){
      error.remaining={...validated,verdict:x.verdict,primary:null,secondary:[],qualified:null,evidence:null,
        stageAudit:{...stageAudit,requiresReview:true,excludedPurpose:true}};
    }
    throw error;
  }
  return {...validated,verdict:x.verdict,primary:x.qualified?x.primary:null,secondary,
    qualified:x.qualified,evidence:x.evidence,stageAudit};
}
