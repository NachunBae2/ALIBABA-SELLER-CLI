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

export class SchemaError extends Error {
  constructor(fields){
    super("검토 필요");
    this.code="schema";
    this.fields=[...fields];
  }
}

// Only validator-defined paths can reach diagnostics or the correction prompt.
export function checkLabel(x,events,clean,schema){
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
  const stages=array("stages").map(item=>{
    const {stage,ref,sentence,verdict,reason}=item??{};
    const e=refs.get(ref);
    check("stages.stage",[2,3,4,7,8].includes(stage));
    check("stages.ref",usable(e)&&["messages","terms","inquiries"].includes(e.kind));
    check("stages.verdict",schema.verdict.includes(verdict));
    check("stages.sentence",Number.isInteger(sentence)&&sentence>0);
    return {stage,ref,sentence,verdict,reason:text("stages.reason",reason),at:e?.at,origin:"ai"};
  });
  const conditions=array("conditions").map(item=>{
    const {ref,topics,quantity,unit}=item??{};
    check("conditions.ref",refs.has(ref));
    check("conditions.topics",Array.isArray(topics)&&topics.every(t=>schema.conditions[0].topics.includes(t)));
    for(const [field,value] of Object.entries({quantity,unit})){
      if(value!=null)check("conditions."+field,typeof value==="string"&&refs.get(ref)?.text?.includes(value));
    }
    return {ref,topics,quantity,unit};
  });
  const summaries=Object.fromEntries(["request","reply","summary","gap","next"].map(k=>[k,text(k,x?.[k])]));
  if(errors.size)throw new SchemaError(errors);
  return {verdict:x.verdict,primary:x.qualified?x.primary:null,secondary,qualified:x.qualified,
    evidence:x.evidence,signals,exit:x.exit,stages,conditions,...summaries};
}
