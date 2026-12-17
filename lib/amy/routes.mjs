import {sources,success} from "./ledger.mjs";
const UNK_MONTH = "월 미확인";
const COVER_KINDS = ["inquiries", "rfqQuotes"];

const buyerOf = r => r.buyer!=null && String(r.buyer).trim() ? r.buyer : null;
const quoteOf = ({quoteId}) => Number.isSafeInteger(quoteId) ||
  (typeof quoteId==="string" && quoteId.trim()) ? String(quoteId) : null;
const offsetSuffix = /(?:Z|[+-]\d{2}:?\d{2})$/;
const instantOf = (at, zone) => {
  if (typeof at !== "string" || !at.trim()) return null;
  const s = at.trim();
  const wall = s.replace(offsetSuffix,"");
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?)?$/.exec(wall);
  if (!m) return null;
  const millis = Number((m[7] || "").padEnd(3,"0"));
  const base = Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0), millis);
  if (new Date(base).toISOString().slice(0,10)!==s.slice(0,10)||+m[4]>23||+m[5]>59||+m[6]>59) return null;
  if (wall !== s) {
    const ms = Date.parse(s);
    return Number.isFinite(ms) ? ms : null;
  }
  if (!zone) return base;
  const z = String(zone).trim();
  if (z === "KST") return base - 540 * 60000;
  const fixed = /^[+-](\d{2}):?(\d{2})$/.exec(z);
  if (fixed) {
    const off = (z[0] === "-" ? -1 : 1) * (Number(fixed[1]) * 60 + Number(fixed[2]));
    return +fixed[2]<60 && off>=-720 && off<=840 ? base - off * 60000 : null;
  }
  try {
    const dtf = new Intl.DateTimeFormat("en-US", { timeZone: z, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
    const wallAt = ms => {
      const p = Object.fromEntries(dtf.formatToParts(ms).map(part=>[part.type,part.value]));
      return Date.UTC(+p.year,+p.month-1,+p.day,+p.hour,+p.minute,+p.second,millis);
    };
    // Check both sides of an offset transition. A repeated or skipped local time is uncertain.
    const offsets = new Set([-86400000,0,86400000].map(delta=>wallAt(base+delta)-(base+delta)));
    const candidates = [...offsets].map(offset=>base-offset).filter(ms=>wallAt(ms)===base);
    return candidates.length===1?candidates[0]:null;
  } catch {
    return null;
  }
};

const tierOf = (r) => {
  const t = r?.rfqTier;
  const src = r?.rfqTierSource;
  return ((t === "Gold" || t === "Silver") && src != null && String(src).trim() !== "") ? t : "unknown";
};

function period(at,zone,zoneSource) {
  const local = instantOf(at);
  if(local==null)return {lo:null,hi:null,sourceMonth:UNK_MONTH,kstMonth:"한국시간 미확정"};
  const sourceMonth=at.trim().slice(0,7);
  const known=zoneSource?.trim?.()&&zone?.trim?.()?instantOf(at,zone):null;
  if(known!=null)return {lo:known,hi:known,sourceMonth,kstMonth:new Date(known+9*3600000).toISOString().slice(0,7)};
  const exact=offsetSuffix.test(at.trim());
  return {sourceMonth,kstMonth:"한국시간 미확정",lo:exact?local:local-14*3600000,hi:exact?local:local+12*3600000};
}

function monthly(submissions,key){
  const counts=new Map();
  for(const item of submissions){
    const month=item[key];
    if(!counts.has(month))counts.set(month,{month,total:0,gold:0,silver:0,unknown:0});
    const bucket=counts.get(month);
    bucket.total++;
    bucket[item.tier]++;
  }
  return [...counts.values()].sort((a,b)=>a.month.localeCompare(b.month));
}

function hasCoverage(db,kind){
  const pages=Object.values(db.pages).filter(p=>p.kind===kind&&p.source===sources[kind]&&
    p.from==="all"&&p.to==="all").sort((a,b)=>a.page-b.page);
  return pages.length>0 && pages.every((p,i)=>p.page===i+1&&success(p)&&p.complete===true);
}

function eventOf(r,route,reason,extra={}){
  // Imported at may have acquired a zone during normalization. Compare the source clock.
  const sourceTime=r.kind==="orders"?r["baseInfo.createTimestamp"]??r["baseInfo.createTime"]:
    r.kind==="inquiries"?r.item?.createTime:r.kind==="messages"?r.send_time:null;
  if(typeof sourceTime==="string"&&sourceTime.trim()&&!/^\d+$/.test(sourceTime))
    r={...r,at:sourceTime};
  const time=instantOf(r.at,r.zone);
  const local=!r.zone&&!offsetSuffix.test(String(r.at).trim());
  const bounds=local&&time!=null?{lo:time-14*3600000,hi:time+12*3600000}:{lo:time,hi:time};
  return {route,reason,at:r.at??null,zone:r.zone??null,source:r.meta.source,ref:r.ref,
    observedAt:r.meta.observedAt,quoteId:quoteOf(r),inquiry:r.inquiry??(r.kind==="inquiries"?r.id:null),
    cid:r.cid??null,...bounds,...extra};
}

function contact(r){
  if(r.kind==="inquiries")return eventOf(r,"inquiry","buyer_inquiry");
  if(r.kind==="orders")return eventOf(r,"other","order");
  if(r.kind==="terms"&&r.contactType&&r.contactTypeSource)return eventOf(r,"other","official_contact");
  if(r.kind!=="messages")return null;
  if(r.role==="buyer"&&!r.auto&&r.format!=="system"&&!r.system){
    if(r.autoKnown===false||typeof r.auto!=="boolean")return eventOf(r,"unknown","auto_flag_unknown");
    return eventOf(r,"inquiry","buyer_message");
  }
  if(r.role!=="seller"||quoteOf(r)&&r.auto!==true)return null;
  if(r.autoKnown===false||typeof r.auto!=="boolean")return eventOf(r,"unknown","auto_flag_unknown");
  if(!r.auto)return null;
  if(!r.entranceSource?.trim?.())return eventOf(r,"unknown","auto_source_unknown");
  return r.entranceSource==="AIVisitorReception"
    ?eventOf(r,"message_guide","visitor_auto_reception"):eventOf(r,"other","auto_outreach");
}

function evidence({lo,hi,...rest}){return rest;}
function selectFirst(list,complete){
  list.sort((a,b)=>a.lo-b.lo||a.ref.localeCompare(b.ref));
  const [first,...later]=list;
  let reason;
  if(!complete)reason="coverage_partial";
  else if(list.some(x=>x.lo==null))reason="missing_timestamp";
  else {
    const end=Math.min(...list.map(x=>x.hi));
    const possible=list.filter(x=>x.lo<=end);
    if(possible.some(x=>x.reason==="buyer_conflict"))reason="buyer_conflict";
    else if(possible.some(x=>x.reason==="missing_proof"))reason="missing_proof";
    else if(new Set(possible.map(x=>x.route)).size>1)
      reason=possible.some(x=>x.lo!==x.hi)?"time_zone_unknown":"tie_routes";
  }
  return {...evidence(first),...(reason?{route:"unknown",reason}:{}),laterContacts:later.map(evidence)};
}

export function firstRoutes(db,rows){
  const messagePages=Object.values(db.pages).filter(p=>p.kind==="messages"&&p.source===sources.messages);
  const complete=COVER_KINDS.every(kind=>hasCoverage(db,kind))&&
    (!messagePages.length||hasCoverage(db,"messages"));
  const collected=Object.values(db.pages).some(p=>p.kind==="rfqQuotes"&&p.source===sources.rfqQuotes&&success(p));
  const events=new Map(),quotes=new Map(),markers=new Map();
  function add(map,k,v){
    if(!map.has(k))map.set(k,[]);
    map.get(k).push(v);
  }
  for(const r of rows){
    if(!Object.hasOwn(sources,r.kind)||r.meta?.source!==sources[r.kind])continue;
    const buyer=buyerOf(r),id=quoteOf(r);
    if(r.kind==="rfqQuotes"&&id)add(quotes,id,r);
    if(!buyer)continue;
    if(r.kind==="messages"&&id)add(markers,id,r);
    const event=contact(r);
    if(event)add(events,buyer,event);
  }
  // A history hint alone is not evidence that the buyer exists.
  const knownBuyers=new Set(events.keys());
  for(const group of markers.values())for(const marker of group)knownBuyers.add(buyerOf(marker));
  let linked=0,unlinkedApproved=0;
  const submissions=[];
  for(const [quoteId,group] of quotes){
    const row=group.sort((a,b)=>Date.parse(b.meta.observedAt)-Date.parse(a.meta.observedAt))[0];
    const matches=markers.get(quoteId)??[];
    const owners=new Set([...group,...matches].map(buyerOf).filter(Boolean));
    const time=period(row.at,row.zone,row.zoneSource);
    const tier=tierOf(row).toLowerCase();
    submissions.push({quoteId,at:row.at,sourceMonth:time.sourceMonth,kstMonth:time.kstMonth,tier});
    const match=matches.find(m=>["cid","inquiry"].every(k=>row[k]==null||m[k]==null||String(row[k])===String(m[k])));
    if(owners.size!==1||!match){
      if(row.approved===true)unlinkedApproved++;
      for(const buyer of owners)if(knownBuyers.has(buyer))add(events,buyer,eventOf(row,"unknown",owners.size>1?"buyer_conflict":"missing_proof",time));
      continue;
    }
    linked++;
    add(events,buyerOf(match),eventOf(row,"rfq","quote_match",{...time,
      zoneSource:row.zoneSource??null,linkRef:match.ref,inquiry:match.inquiry??row.inquiry??null,cid:match.cid??row.cid??null}));
  }
  const byBuyer=new Map([...events].map(([buyer,list])=>[buyer,selectFirst(list,complete)]));
  return {byBuyer,submitted:quotes.size,linked,unlinked:quotes.size-linked,unlinkedApproved,collected,
    submissions,months:monthly(submissions,"sourceMonth"),kstMonths:monthly(submissions,"kstMonth")};
}
