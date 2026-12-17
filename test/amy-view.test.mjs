import {stages} from "../lib/amy/funnel.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {bars,months,evidence,countries,menus,salesTabs,monthlyCharts} from "../workspace/amy-view.js";
test("menu order in paired workspace",()=>{
 assert.deepEqual(menus,["Sales Intelligence","Marketing Funnel"]);
 assert.deepEqual(salesTabs,["Sales Funnel","국가별 바이어 분석"]);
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
 const a={month:"2024-01",qualified:true,path:[{stage:6,ref:"e"}]};
 const group=[a,{...a,qualified:false},{...a,month:"2024-03"}];
 assert.deepEqual(evidence(group,a.month,6,true),[a]);
 assert.deepEqual(months(group,[]).map(m=>m.known),[true,false,true]);
});
test("unknown country included and partition reconciles",()=>{
 const rows=[{country:"DE"},{},{country:"DE"}];
 assert.deepEqual(countries(rows).map(([k,g])=>[k,g.length]),[["DE",2],["미상",1]]);
 assert.equal(countries(rows).flatMap(([,g])=>g).length,rows.length);
});


const sample = (month, qualified, ...reached) => ({
  month, qualified, age: 90, path: reached.map(stage => ({stage})), cohort: [{stage:1}]
});
const members = [
  sample("2025-01", true, 1,2,3,4,5,6,7,8),
  sample("2025-01", false, 1,5),
  sample("2025-03", true, 1,5,6),
  sample("2025-03", true, 1,2,3),
  sample("2025-04", false, 1,2,3,4)
];
const charts = monthlyCharts(members, [], stages, true);

test("left and right share month order and the exact eight Sankey stages", () => {
  assert.deepEqual(charts.map(c => c.title), ["문의 전체", "유효 바이어"]);
  for (const chart of charts) {
    assert.deepEqual(chart.rows.map(r => r.name), ["유입","대화 진전","비즈니스 논의","구체적 협의","주문서","샘플 판매","후속 반응","본 오더 논의"]);
    for (const row of chart.rows)
      assert.deepEqual(row.cells.map(c => c.month), ["2025-01","2025-02","2025-03","2025-04"]);
  }
});

test("both populations reconcile all eight monthly sums to lifetime funnel reach, including late and direct paths", () => {
  for (const [index, chart] of charts.entries()) {
    const population = members.filter(m => !index || m.qualified);
    chart.rows.forEach(({cells}, i) => {
      const reached = population.filter(m => m.path.some(e => e.stage === i+1));
      assert.equal(cells.reduce((n,c) => n + (Number(c.label)||0), 0), reached.length);
      assert.deepEqual(cells.flatMap(c => c.members), reached);
    });
  }
  assert.deepEqual(charts[1].rows[0].cells.map(c => c.label), [1,"—",2,0]);
  assert.deepEqual(charts[1].rows[0].cells.map(c => c.peak), [false,false,true,false]);
  assert.deepEqual(charts[0].rows[0].cells.map(c => c.peak), [true,false,true,false]);
});

test("partial months retain evidence without filling missing counts or unavailable funding with zero", () => {
  const pages = [{kind:"inquiries",from:"2025-01-01",to:"2025-02-28",state:"조회 실패"}];
  const [all] = monthlyCharts([members[1]], pages, stages, false);
  assert.deepEqual(all.rows[0].cells.map(c => c.label), [1,"—"]);
  assert.deepEqual(all.rows[5].cells.map(c => c.label), ["—","—"]);
  assert.ok(all.rows.every(row => row.cells.every(cell => !cell.peak)));
});

test("chart hues scoped exclusively to headings and peak rectangles", () => {
  const css = readFileSync("workspace/amy.css","utf8");
  assert.match(css, /\.month-chart\.all\{--highlight:#508AFF\}/);
  assert.match(css, /\.month-chart\.qualified\{--highlight:#79DBFF\}/);
  assert.deepEqual(css.split("\n").filter(line => line.includes("var(--highlight)")).map(line => line.split("{")[0]),
    ["#amy .month-chart h4","#amy .peak rect"]);
  assert.equal(css.match(/#508AFF|#79DBFF/gi).length, 2);
});
