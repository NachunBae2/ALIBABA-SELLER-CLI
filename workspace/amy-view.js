export const menus=["Sales Funnel","국가별 바이어 분석","Marketing Funnel"];
export const has=(m,n)=>m.path.some(e=>e.stage===n);
export function countries(ms){
  return Object.entries(Object.groupBy(ms,m=>m.country||"미상")).sort((a,b)=>b[1].length-a[1].length);
}
export function bars(values){
  const ns=values.filter(Number.isFinite),max=Math.max(...ns),min=Math.min(...ns);
  return values.map(n=>({label:n??"—",height:max>0&&n!=null?64*n/max:0,peak:max!==min&&n===max}));
}
export function evidence(group,month,n,valid=false){
  return group.filter(m=>m.month===month&&(!valid||m.qualified)&&m.cohort.some(e=>e.stage===n));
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
