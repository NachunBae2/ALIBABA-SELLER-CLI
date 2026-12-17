export const menus=["Sales Intelligence","Marketing Funnel"];
export const salesTabs=["Sales Funnel","국가별 바이어 분석"];
export const has=(m,n)=>m.path.some(e=>e.stage===n);
export function countries(ms){
  return Object.entries(Object.groupBy(ms,m=>m.country||"미상")).sort((a,b)=>b[1].length-a[1].length);
}
export function bars(values){
  const ns=values.filter(Number.isFinite),max=Math.max(...ns),min=Math.min(...ns);
  return values.map(n=>({label:n??"—",height:max>0&&n!=null?64*n/max:0,peak:max!==min&&n===max}));
}
export function evidence(group,month,n,valid=false){
  return group.filter(m=>m.month===month&&(!valid||m.qualified)&&has(m,n));
}
export function months(group,pages){
  const periods=pages.filter(p=>p.kind==="inquiries"&&/^\d{4}-\d\d/.test(p.from)&&/^\d{4}-\d\d/.test(p.to));
  const bounds=[...group.map(m=>m.month),...periods.flatMap(p=>[p.from.slice(0,7),p.to.slice(0,7)])].sort();
  if(!bounds.length)return [];
  const list=[];
  for(let d=new Date(bounds[0]+"-01Z");d<=new Date(bounds.at(-1)+"-01Z");d.setUTCMonth(d.getUTCMonth()+1)){
    const month=d.toISOString().slice(0,7);
    const pages=periods.filter(p=>p.from.slice(0,7)<=month&&p.to.slice(0,7)>=month);
    list.push({month,known:pages.length?pages.every(p=>["확보","실제 0"].includes(p.state)):group.some(m=>m.month===month)});
  }
  return list;
}

// Use the same lifetime path as the funnel. Delayed progress still belongs
// to the first contact month, even beyond the observation window.
export function monthlyCharts(group, pages, names, fundsKnown) {
  const periods = months(group, pages);
  const byMonth = Object.groupBy(group, m => m.month);
  return ["문의 전체", "유효 바이어"].map((title, index) => {
    const qualified = index === 1;
    const columns = periods.map(({month, known}) => {
      const members = (byMonth[month] ?? []).filter(m => !qualified || m.qualified);
      return {month, known, members, age: members.reduce((min, m) => Math.min(min, m.age), Infinity)};
    });
    const rows = names.map((name, i) => {
      const stage = i + 1;
      const groups = columns.map(c => evidence(c.members, c.month, stage));
      const counts = columns.map((c, j) => {
        // A partial month can contain verified people. Never turn a gap into a zero.
        if (groups[j].length) return groups[j].length;
        if (!c.known || (stage === 6 && !fundsKnown)) return null;
        return 0;
      });
      const cells = bars(counts).map((bar, j) => ({
        ...bar, month: columns[j].month, members: groups[j]
      }));
      return {name, cells};
    });
    return {title, qualified, columns, rows};
  });
}

// Only assigned ISO 3166-1 alpha-2 codes can produce a country flag.
const countriesISO = new Set(`AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ
BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ
CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ
EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY
HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ
LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ
NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY
QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ
TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW`.split(/\s+/));

export function screeningIdentity(member) {
  const source = String(member.country ?? "").trim().toUpperCase();
  const code = source === "UK" ? "GB" : source;
  const flag = countriesISO.has(code)
    ? String.fromCodePoint(...[...code].map(c => 0x1f1e6 + c.charCodeAt(0) - 65)) : "";
  const level = String(member.level ?? "").trim();
  return {
    country:flag ? flag + " " + code : "미확인",
    level:/^L[0-4]$/.test(level) ? level : "미확인",
    date:Number.isFinite(Date.parse(member.observed)) ? member.observed.slice(0,10) : "미확인"
  };
}

export const routeLabels={inquiry:"문의 유입",message_guide:"메시지 안내 유입",rfq:"RFQ",other:"기타",unknown:"미확인"};
export function filterRoutes(rows,label){
  return label==="전체"?rows:rows.filter(r=>routeLabels[r.route]===label);
}
export function routeGroups(rows,totals){
  if(!totals||new Set(rows.map(r=>r.id)).size!==rows.length)return null;
  const groups=Object.entries(routeLabels).map(([route,label])=>{
    const members=filterRoutes(rows,label);
    return {route,buyers:members.length,qualified:members.filter(m=>m.qualified===true).length,
      purchase:members.filter(m=>m.purchase).length,pending:members.filter(m=>m.qualified==null).length};
  });
  return ["buyers","qualified","purchase"].every(key=>groups.reduce((n,g)=>n+g[key],0)===totals[key])
    &&rows.length===totals.buyers?groups:null;
}
