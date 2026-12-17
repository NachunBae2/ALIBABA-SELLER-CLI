import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";
import * as view from "../workspace/amy-view.js";

const routes=["inquiry","message_guide","rfq","other","unknown"];
const routeBuyers=routes.map((route,i)=>({route,id:"buyer-"+i,qualified:i===4?null:i<2,purchase:i===1,
  reason:i===3?"auto_outreach":"example",laterContacts:[{route:"inquiry",ref:"later-"+i}]}));
const routeTotals={buyers:5,qualified:2,purchase:1};
test("five disjoint channel filters and independent totals",()=>{
  const groups=view.routeGroups(routeBuyers,routeTotals);
  for(const key of Object.keys(routeTotals))assert.equal(groups.reduce((sum,g)=>sum+g[key],0),routeTotals[key]);
  for(const [i,label] of ["문의 유입","메시지 안내 유입","RFQ","기타","미확인"].entries())
    assert.deepEqual(view.filterRoutes(routeBuyers,label),[routeBuyers[i]]);
  assert.equal(view.filterRoutes(routeBuyers,"전체").length,5);
  assert.equal(groups[4].pending,1);
  for(const key of Object.keys(routeTotals))assert.equal(view.routeGroups(routeBuyers,{...routeTotals,[key]:99}),null);
  assert.equal(view.routeGroups([...routeBuyers,routeBuyers[0]],{...routeTotals,buyers:6}),null);
  console.log("channels = buyers 5, qualified 2, purchases 1");
});

class Element {
  constructor(tag){this.tag=tag;this.nodes=[];this.style={};}
  append(...args){this.nodes.push(...args);}
  replaceChildren(...args){this.nodes=args;}
  setAttribute(key,value){this[key]=value;}
  add(option){this.append(option);}
  all(){return [this,...this.nodes.flatMap(n=>n instanceof Element?n.all():[])];}
  text(){return this.nodes.map(n=>n instanceof Element?n.text():String(n)).join(" ");}
}
const source=readFileSync(new URL("../workspace/amy.js",import.meta.url),"utf8");
const css=readFileSync(new URL("../workspace/amy.css",import.meta.url),"utf8");
const month={month:"2025-01",total:3,gold:0,silver:0,unknown:3};
const quotes={collected:true,submitted:3,linked:1,unlinked:2,unlinkedApproved:2,
  months:[month],kstMonths:[{...month,month:"한국시간 미확정"}],url:"https://invalid.test/"};
function render(width,q=quotes,totals=routeTotals){
  const document={getElementById:()=>new Element("div"),createElement:tag=>new Element(tag)};
  const context={...view,document,Node:Element,Option:class extends Element{},window:{innerWidth:width,addEventListener(){}},
    input:{quotes:q},sample:{routeBuyers,routeTotals:totals}};
  Element.prototype.addEventListener=()=>{};
  return runInNewContext(source.slice(source.indexOf("const $="))+"\nrun=input;data=sample;routePanel()",context);
}
for(const width of [390,1440])test("synthetic DOM, scroll wrappers and channel filter at "+width,()=>{
  const panel=render(width);
  assert.match(css,/\.scroll\s*\{overflow-x:auto/);
  const nodes=panel.all(),tables=nodes.filter(n=>n.tag==="table");
  assert.ok(tables.length>=4);
  for(const t of tables)assert.ok(nodes.some(n=>n.className==="scroll"&&n.nodes.includes(t)));
  const link=nodes.find(n=>n.tag==="a");
  assert.equal(link.href,"https://mysourcing.alibaba.com/rfq/quotation/rfq_quotation_list_v2.htm");
  assert.equal(link.target,"_blank");
  assert.equal(link.rel,"noopener noreferrer");
  for(const label of ["My Quotes","Quotes Management에서 History 선택","알리바바 표시 시각 기준","한국시간 미확정",
    "방문객 자동 응대","자동 안내 선발신","바이어 연결 없는 승인 2건","바이어 미연결 2건",
    "미연결 제출이 있어 일부 바이어의 최초 접점이 더 앞설 수 있음"])assert.ok(panel.text().includes(label),label);
  const select=nodes.find(n=>n.tag==="select");
  select.value="RFQ";
  select.onchange();
  assert.match(panel.text(),/buyer-2/);
  assert.doesNotMatch(panel.text(),/buyer-0/);
  assert.match(render(width,{collected:false}).text(),/RFQ 견적 이력 미수집/);
  assert.match(render(width,quotes,{...routeTotals,purchase:0}).text(),/합계 불일치/);
  assert.match(render(width,{...quotes,submitted:7}).text(),/합계 불일치/);
});

test("Korean reason labels and readable evidence at narrow width",()=>{
  const saved=routeBuyers[0];
  try{
    routeBuyers[0]={...saved,reason:"time_zone_unknown",laterContacts:[{route:"rfq",reason:"quote_match",ref:"r".repeat(64)}]};
    for(const width of [390,1440]){
      const panel=render(width);
      assert.match(panel.text(),/시간대 미확인/);
      assert.match(panel.text(),/견적번호 일치/);
      assert.doesNotMatch(panel.text(),/time_zone_unknown|quote_match|auto_outreach/);
      if(width===390)assert.ok(panel.all().some(n=>n.tag==="details"&&n.text().includes("buyer-0")&&n.text().includes("r".repeat(64))&&!n.all().some(c=>c.tag==="table")));
    }
  }finally{routeBuyers[0]=saved;}
});
