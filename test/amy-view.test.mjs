import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {bars,months,evidence,countries,menus} from "../workspace/amy-view.js";
test("menu order in paired workspace",()=>{
 assert.equal(menus.join("/"),"Sales Funnel/국가별 바이어 분석/Marketing Funnel");
 assert.match(readFileSync("workspace/agent.html","utf8"),/id="analysisTab"/);
});
test("only tied maxima, never fixed one, flat or missing",()=>{
 assert.deepEqual(bars([1,2,2,0,null]).map(x=>x.peak),[false,true,true,false,false]);
 assert.deepEqual(bars([1,1,null]).map(x=>x.peak),[false,false,false]);
 assert.deepEqual(bars([0,1,null]).map(x=>x.label),[0,1,"—"]);
 assert.equal(bars([1,2])[0].height,32);
 const js=readFileSync("workspace/amy.js","utf8").split("function monthly(")[1].split("function sales(")[0];
 assert.doesNotMatch(js,/table\(|"line"|"path"|value\s*===?\s*1\b/);
});
test("bar drilldown uses same first-month cohort, qualification and stage",()=>{
 const a={month:"2024-01",qualified:true,cohort:[{stage:6,ref:"e"}]};
 const group=[a,{...a,qualified:false},{...a,month:"2024-03"}];
 assert.deepEqual(evidence(group,a.month,6,true),[a]);
 assert.deepEqual(months(group,[]).map(m=>m.known),[true,false,true]);
});
test("unknown country included and partition reconciles",()=>{
 const rows=[{country:"DE"},{},{country:"DE"}];
 assert.deepEqual(countries(rows).map(([k,g])=>[k,g.length]),[["DE",2],["미상",1]]);
 assert.equal(countries(rows).flatMap(([,g])=>g).length,rows.length);
});
