import { pathToFileURL } from "node:url";
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readdirSync, readFileSync, statSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withStore } from "../lib/amy/store.mjs";
import { analyze } from "../lib/amy/report.mjs";
import { empty, ingest, scopeKey } from "../lib/amy/ledger.mjs";
import { stages } from "../lib/amy/funnel.mjs";

const dir = mkdtempSync(join(tmpdir(), "amy-server-"));
test.after(() => rmSync(dir, { recursive: true, force: true }));
const cli = join(dir, "fake.mjs");
const dates = { start: "2025-01-01", end: "2025-01-07" };
const weekly = "amy_weekly_brief", ads = "amy_ads_review", funnel = "amy_sales_funnel";
const call = (name, args = dates) => ({ method: "tools/call", params: { name, arguments: args } });
const secret = "private@example.invalid";
writeFileSync(cli, `
import { writeFileSync, mkdirSync } from "node:fs";
import { spawn } from "node:child_process";
import { dirname } from "node:path";
import { join } from "node:path";
const args = process.argv.slice(2), opt = key => args[args.indexOf(key)+1];
const expected = process.env.FAKE_KEY || "sample";
const mode = process.env.FAKE, account = mode === "wrong" ? "other" : expected;
const start = opt("--start"), end = opt("--end");
const raw = { email: "${secret}", cookie: "hidden-cookie", body: "raw-message" };
if (opt("--account") !== expected || opt("--transport") !== "api" || !args.includes("--json")) process.exit(1);
if (mode === "cache") {
  const { dumpWindows } = await import(process.env.CLI_MODULE);
  const root = opt("--dump-dir"), sibling = join(dirname(root),"sellercentral-raw-other");
  mkdirSync(join(sibling,"raw"),{recursive:true});
  writeFileSync(join(sibling,"raw","analytics-product.jsonl"),"");
  const range = {start:"2025-01-01",end:"2025-01-31"};
  writeFileSync(join(sibling,"manifest.json"),JSON.stringify({...range,account:"other",generatedAt:new Date().toISOString(),
    pages:[{key:"analytics-product",status:"ok"}]}));
  const collect = fresh => dumpWindows({account:{name:account},configPath:"fixture.json",pages:["analytics-product"],
    range,root,opt:{fresh},granularity:"month",run:()=>0}).dirs;
  if (!collect(false).includes(sibling) || collect(args.includes("--fresh")).includes(sibling)) process.exit(1);
}
if (mode === "orphan" || mode === "deny-orphan" || mode === "auth-orphan") {
  const folder = opt("--dump-dir");
  // On Windows libuv otherwise puts the child in a kill-on-parent-exit job.
  // Keep the inherited streams open after the forced exit on both platforms.
  const child = spawn(process.execPath, ["-e", 'setTimeout(()=>require("node:fs").mkdirSync(process.argv[1],{recursive:true}),8000)', folder],
    {detached:process.platform==="win32",stdio:mode === "orphan" ? ["ignore","inherit","inherit"] : "ignore"});
  writeFileSync(process.env.MARK,JSON.stringify({pid:child.pid,folder}));
  if (mode === "deny-orphan") process.exit(77);
  if (mode === "auth-orphan") {
    console.error(JSON.stringify({auth_reason:"wrong_account"}));
    process.exit(3);
  }
  process.kill(process.pid,"SIGKILL");
} else if (mode === "tree") {
  const folder = opt("--dump-dir");
  // Under parallel load Node startup can take longer than one second.
  // A surviving process will recreate the dump as soon as cleanup removes it.
  const child = spawn(process.execPath, ["-e", 'const fs=require("node:fs"),dir=process.argv[1];' +
    'setInterval(()=>{if(!fs.existsSync(dir)){fs.mkdirSync(dir,{recursive:true});process.exit()}},50);' +
    'setTimeout(()=>process.exit(),8000)', folder],
    {stdio:"ignore"});
  writeFileSync(process.env.MARK,JSON.stringify({pid:child.pid,folder}));
  setTimeout(()=>{},5000);
} else if (mode === "timeout") setTimeout(() => {}, 3000);
else if (mode === "wrong-auth") {
  console.error(JSON.stringify({...raw,auth_reason:"wrong_account"})); process.exit(3);
} else if (mode === "deny" || mode === "fail") {
  console.error(JSON.stringify(raw)); process.exit(mode === "deny" ? 77 : 1);
} else if (mode === "broken") console.log("bad " + JSON.stringify(raw));
else if (args[0] === "weekly") console.log(JSON.stringify({weekly:[{...raw,account,period_days:7,
  period_start:start,period_end:end,new_inquiries:0,orders:2,tm_chats:1,visitor_daily_sum_upper_bound:3,
  ad_spend:0,ad_spend_currency:"USD"}]}));
else if (args[0] === "ads" && args[1] === "report") {
  if (mode !== "no-account") writeFileSync(join(opt("--dump-dir"),"manifest.json"), JSON.stringify({account}));
  const days = Array.from({length:7},(_,i)=>"2025-01-0"+(i+1));
  console.log(JSON.stringify({...raw,requested_dates:days,covered_dates:mode === "empty" ? [] : days.slice(0,6),missing_dates:mode === "empty" ? days : [end],
    period_total_basis:mode === "empty" ? "no_rows" : "covered_dates_only",period_totals:{...raw,spend:0,spend_currency:"USD",inquiries:null,
    conversions:2,conversion_rate:0.25},missing_date_reasons:[{date:end,reason:raw.email}],
    account_day:[{...raw, ...(mode === "wrong-row" ? {account:"other"} : {})}]}));
} else process.exit(1);
`);
function request(items, env = {}) {
  const proc = spawnSync(process.execPath, ["bin/alibaba-amy-mcp.mjs"], {
    env: { ...process.env, NODE_ENV: "test", SELLER_CLI: cli, AMY_ACCOUNT: "sample",
      AMY_CUSTOMER: "fixture", AMY_REPORTS: dir, FAKE: "", ...env },
    input: items.map((item, id) => JSON.stringify({ jsonrpc: "2.0", id, ...item })).join("\n")+"\n",
    encoding: "utf8", timeout: 20000,
  });
  assert.equal(proc.status, 0, proc.stderr);
  assert.doesNotMatch(proc.stdout + proc.stderr, /private@|hidden-cookie|raw-message|fake\.mjs|amy-server-/);
  const lines = proc.stdout.trim().split("\n").map(line => JSON.parse(line));
  assert.equal(lines.length, items.length);
  return lines.map(({ id, result }, index) => {
    assert.equal(id, index);
    if (!result.content) return result;
    const value = JSON.parse(result.content[0].text);
    assert.equal(result.isError, !value.success);
    return value;
  });
}
function files() {
  return readdirSync(dir).sort().map(name => {
    const path = join(dir, name), stat = statSync(path);
    return [name, stat.mtimeMs, stat.ctimeMs, stat.mode, readFileSync(path)];
  });
}

test("AMY advertises only seven account-free read tools", () => {
  const [init, list] = request([{ method: "initialize" }, { method: "tools/list" }]);
  assert.ok(init.capabilities.tools);
  assert.deepEqual(list.tools.map(t => t.name), [weekly, ads, funnel, "amy_morning_inbox", "amy_case_review", "amy_read", "amy_product_lookup"]);
  for (const t of list.tools) {
    assert.equal(t.annotations.readOnlyHint, true);
    assert.equal(t.inputSchema.additionalProperties, false);
    assert.deepEqual(Object.keys(t.inputSchema.properties), t.name === "amy_product_lookup" ? ["product_id","offset","limit"] :
      t.name === "amy_read" ? [] : t.name === funnel ? ["run"] :
      t.name === "amy_case_review" ? ["case_id"] : t.name === "amy_morning_inbox" ? ["start","end","status"] : ["start","end"]);
  }
});

test("weekly contract and ads projection preserve zero, missing values and coverage", () => {
  const before = files();
  const [w, a] = request([call(weekly), call(ads)]);
  assert.equal(w.data.metrics.new_inquiries.value, 0);
  assert.equal(w.data.metrics.visitors.basis, "일별 합(상한)");
  assert.deepEqual(a.data.metrics.spend, { value: 0, reason: null, currency: "USD" });
  assert.deepEqual(a.data.metrics.inquiries, { value: null, reason: "unavailable" });
  assert.equal(a.data.metrics.conversions.value, 2);
  assert.equal(a.data.metrics.conversion_rate.value, 0.25);
  assert.deepEqual(a.data.coverage.missing_dates, [dates.end]);
  assert.equal(a.data.coverage.covered_dates.length, 6);
  assert.deepEqual(a.data.coverage.missing_date_reasons,[{ date: dates.end, reason: "unknown" }]);
  const [empty] = request([call(ads)],{FAKE:"empty"});
  assert.deepEqual(empty.data.metrics.conversions,{value:null, reason:"no_rows"});
  assert.deepEqual(files(), before);
});

test("invalid calls never reach CLI", () => {
  const items = [call("other"), call(ads,{...dates,account:"sample"}), call(weekly,{...dates,extra:1}),
    call(funnel,{account:"other"}), call(funnel,{run:[]}), call(weekly,{...dates,end:"2025-02-30"}),
    call(ads,{...dates,end:"2024-12-30"}), call(weekly,{...dates,end:"2025-01-08"})];
  assert.deepEqual(request(items).map(x => x.reason), ["unknown_tool","bad_arguments","bad_arguments",
    "bad_arguments","bad_arguments","bad_date","bad_date","weekly_requires_seven_days"]);
  for (const key of ["AMY_REPORTS","AMY_ACCOUNT","AMY_CUSTOMER"])
    assert.equal(request([call(weekly)],{[key]:""})[0].reason, "configuration_missing");
});

test("wrong or unverifiable account is rejected", () => {
  for (const [tool, mode] of [[weekly,"wrong"],[ads,"wrong"],[ads,"wrong-row"],[ads,"wrong-auth"],[ads,"no-account"]])
    assert.equal(request([call(tool)],{FAKE:mode})[0].reason, mode === "no-account" ? "account_missing" : "account_mismatch");
});

test("child failures expose only fixed codes", () => {
  for (const [mode, reason] of Object.entries({deny:"permission_denied",fail:"cli_failed",broken:"invalid_cli_json",timeout:"timeout"})) {
    const [value] = request([call(ads)],{FAKE:mode,AMY_TIMEOUT_MS:mode === "timeout" ? "50" : "10000"});
    assert.deepEqual(value,{success:false,reason});
  }
});

test("dashboard is scoped, read-only and returns only saved confirmed counts and flows", async () => {
  const initial = files();
  assert.equal(request([call(funnel,{})])[0].data.state, "new");
  assert.deepEqual(files(), initial);
  await withStore(dir, sql => {
    for (const [id, account, customer, state] of [["one","sample","fixture","ready"],["two","other","fixture","ready"],
      ["three","sample","different","ready"],["four","sample","fixture","running"],["five","sample","fixture","failed"]]) {
      const scope = scopeKey(customer,account);
      sql.prepare("INSERT INTO analysis_run VALUES(?,?,?,?,?,?)").run(scope,id,"v","m","r",state);
      if (state !== "ready") continue;
      const payload = { id, now:"2025-01-01T00:00:00Z", state:"완료", stageNames:stages,
        confirmed:{people:[{email:secret}],values:Object.fromEntries(stages.map((s,i)=>[s,[3,1][i]??0])),
          edges:[{from:1,to:2,all:1,qualified:0,body:"raw-message"},{from:1,to:"마지막 협의",all:2}]} };
      sql.prepare("INSERT INTO dashboard_snapshot VALUES(?,?,?)").run(scope,id,JSON.stringify(payload));
    }
  });
  const before = files();
  const [ok, other, outside, running, failed] = request(["one","two","three","four",null].map(run=>call(funnel,run?{run}:{})));
  assert.equal(ok.data.run,"one");
  assert.equal(ok.data.now,"2025-01-01T00:00:00Z");
  assert.deepEqual(ok.data.stages.map(s=>s.count),[3,1,0,0,0,0,0,0]);
  assert.deepEqual(ok.data.transitions,[{from:1,to:2,all:1,qualified:0}]);
  assert.deepEqual(ok.data.stalled,[{from:1,reason:"마지막 협의",all:2}]);
  assert.equal(other.reason,"run_not_found");
  assert.equal(outside.reason,"run_not_found");
  assert.equal(running.data.state,"running");
  assert.equal(failed.data.state,"failed");
  assert.deepEqual(files(), before);
});

test("analyzed snapshots distinguish inaccessible inputs from real zero", async () => {
  for (const [i,state] of ["권한 제한","조회 실패","실제 0"].entries()) {
    const db = empty("fixture","sample");
    for (const kind of ["inquiries","messages","orders","funds","terms"]) {
      ingest(db,{kind,customer:db.customer,account:db.account,from:"all",to:"all",source:secret,
        observedAt:"2025-01-01",state:kind==="inquiries"?state:"실제 0",rows:[],complete:true});
    }
    const snapshot = await analyze(db);
    const id = "coverage"+i;
    await withStore(dir,sql=>{
      sql.prepare("INSERT INTO analysis_run VALUES(?,?,?,?,?,?)").run(db.scope,id,"v","m","r","ready");
      sql.prepare("INSERT INTO dashboard_snapshot VALUES(?,?,?)").run(db.scope,id,JSON.stringify({...snapshot,id}));
    });
    const [{data}] = request([call(funnel,{run:id})]);
    assert.deepEqual(data.coverage.find(p=>p.kind==="inquiries"),{kind:"inquiries",state,provisional:false});
    assert.equal(data.stages[0].count,i===2?0:null);
    if (i!==2) {
      assert.equal(data.stages[0].reason,state);
      assert.equal(data.transitions,null);
      assert.equal(data.stalled,null);
      assert.equal(data.flowReason,state);
    } else assert.deepEqual(data.transitions,[]);
  }
});

test("real dumpWindows bypasses a reusable sibling from another account", () => {
  const env = {FAKE:"cache",TMPDIR:dir,TEMP:dir,TMP:dir,ALIBABA_SELLER_PYTHON:"python3",
    CLI_MODULE:new URL("../lib/cli.mjs",import.meta.url).href};
  assert.equal(request([call(ads)],env)[0].success,true);
});

test("timeout stops grandchildren before removing their dump", async () => {
  const mark = join(dir,"child.json");
  const [result] = request([call(ads)],{FAKE:"tree",MARK:mark,AMY_TIMEOUT_MS:"3000",TMPDIR:dir,TEMP:dir,TMP:dir});
  assert.equal(result.reason,"timeout");
  const {pid,folder} = JSON.parse(readFileSync(mark));
  await new Promise(resolve=>setTimeout(resolve,1300));
  assert.equal(statSync(folder,{throwIfNoEntry:false}),undefined);
  assert.throws(()=>process.kill(pid,0),{code:"ESRCH"});
});

test("reader waits for an exclusive writer", async () => {
  const {DatabaseSync} = await import("node:sqlite");
  const db = new DatabaseSync(join(dir,"amy.sqlite"));
  try {
    db.exec("BEGIN EXCLUSIVE");
    const start = Date.now();
    assert.equal(request([call(funnel,{run:"one"})])[0].reason,"query_failed");
    assert.ok(Date.now()-start>=4900);
  } finally { db.close(); }
});

test("invalid RPC IDs and protocol versions cannot break the next ping", () => {
  const deep = "[".repeat(15000)+"0"+"]".repeat(15000);
  const input = ['{"id":'+deep+',"method":"ping"}','{"id":false,"method":"ping"}',
    '{"id":"v","method":"initialize","params":{"protocolVersion":'+deep+'}}','{"id":1,"method":"ping"}'].join("\n")+"\n";
  const proc = spawnSync(process.execPath,["bin/alibaba-amy-mcp.mjs"],{input,encoding:"utf8",timeout:10000});
  assert.equal(proc.status,0);
  const replies = proc.stdout.trim().split("\n").map(line=>JSON.parse(line));
  assert.deepEqual(replies.map(r=>[r.id,r.error?.code]),[[null,-32600],[null,-32600],["v",-32602],[1,undefined]]);
});

async function analyzedFunnel(id, { denied=false, order=false, refunds=false, failedPage, judge }={}) {
  const db = empty("fixture","sample");
  const event = {buyer:"sample-buyer",at:"2025-01-01T10:00:00Z",id:"event"};
  for (const kind of ["inquiries","messages","orders","funds"]) {
    const rows = kind==="orders" && order ? [{...event,id:"o",at:"2025-01-02T10:00:00Z"}] :
      kind==="messages" ? [{...event,role:"buyer",format:"text",body:secret}] : [];
    ingest(db,{kind,customer:db.customer,account:db.account,from:"all",to:"all",rows,complete:true,
      observedAt:"2025-01-03",source:kind==="funds" && refunds ? "orders refunds" : "fixture",
      state:kind==="orders" && failedPage==="orders" ? "조회 실패" :
        kind==="inquiries" && denied ? "권한 제한" : undefined});
    if (kind==="funds" && failedPage==="funds") {
      ingest(db,{kind,customer:db.customer,account:db.account,from:"all",to:"all",page:2,
        observedAt:"2025-01-03",source:"fixture",state:"조회 실패",rows:[]});
    }
  }
  const snapshot = await analyze(db,{judge,now:"2025-04-01T00:00:00Z"});
  await withStore(dir,sql=>{
    sql.prepare("INSERT INTO analysis_run VALUES(?,?,?,?,?,?)").run(db.scope,id,"v","m","r","ready");
    sql.prepare("INSERT INTO dashboard_snapshot VALUES(?,?,?)").run(db.scope,id,JSON.stringify({...snapshot,id}));
  });
  return request([call(funnel,{run:id})])[0].data;
}

test("missing inquiries preserve observed buyers, orders and flows", async () => {
  const data = await analyzedFunnel("limited",{denied:true,order:true});
  assert.equal(data.stages[4].count,1);
  assert.equal(data.stages[0].count,1);
  assert.equal(data.stages[0].complete,false);
  assert.equal(data.stages[0].reason,"권한 제한");
  const edge = data.transitions.find(e=>e.from===1 && e.to===5);
  assert.equal(edge.all,1);
  assert.equal(edge.complete,false);
  assert.equal(edge.reason,"권한 제한");
});

const judge = {model:"fixture",anonymize:()=>"sample",async decide({events}) {
  return {verdict:"confirmed",primary:"기업 구매·원료 조달",secondary:[],qualified:true,evidence:events[0].ref,
    stages:[],conditions:[],signals:[],request:"",reply:"",summary:"",gap:"",next:""};
}};

test("refunds alone do not establish payment coverage or invalidate stage eight", async () => {
  const data = await analyzedFunnel("refundOnly",{refunds:true,judge});
  assert.deepEqual(data.stages.map(s=>s.count),[1,0,0,0,0,null,null,0]);
  assert.equal(data.stages[5].reason,"수금 미확인");
  assert.equal(data.stalled[0].complete,false);
  assert.equal(data.stalled[0].all,1);
});

test("unjudged buyers only invalidate judgment-dependent stages", async () => {
  const data = await analyzedFunnel("unjudged");
  assert.deepEqual(data.stages.map(s=>s.count),[1,null,null,null,0,0,null,null]);
  assert.equal(data.stages[1].reason,"판정 미완료");
  assert.equal(data.stages[6].reason,"판정 미완료");
  assert.equal(data.transitions,null);
  assert.equal(data.flowReason,"판정 미완료");
  const done = await analyzedFunnel("judged",{judge});
  assert.deepEqual(done.stages.map(s=>s.count),[1,0,0,0,0,0,0,0]);
  assert.deepEqual(done.transitions,[]);
});

test("timeout reaps inherited output holders after the CLI dies", () => {
  const mark = join(dir,"orphan.json"), start = Date.now();
  const [result] = request([call(ads)],{FAKE:"orphan",MARK:mark,AMY_TIMEOUT_MS:"1500",TMPDIR:dir,TEMP:dir,TMP:dir});
  const {pid,folder} = JSON.parse(readFileSync(mark));
  // Windows can close the inherited pipes before the timer fires on abnormal exit.
  if (process.platform === "win32") assert.ok(["timeout","cli_failed"].includes(result.reason));
  else assert.equal(result.reason,"timeout");
  assert.ok(Date.now()-start<7500);
  assert.throws(()=>process.kill(pid,0),{code:"ESRCH"});
  assert.equal(statSync(folder,{throwIfNoEntry:false}),undefined);
});

test("busy timeout is set even when SQLite ignores constructor timeout", () => {
  const preload = join(dir,"sqlite-compat.mjs");
  writeFileSync(preload,`
import { DatabaseSync } from "node:sqlite";
const prepare = DatabaseSync.prototype.prepare;
const exec = DatabaseSync.prototype.exec;
let configured = false;
DatabaseSync.prototype.exec = function(sql) {
  if (/busy_timeout/i.test(sql)) configured = true;
  return exec.call(this,sql);
};
DatabaseSync.prototype.prepare = function(...args) {
  if (!configured || prepare.call(this,"PRAGMA busy_timeout").get().timeout !== 5000) throw Error("timeout missing");
  return prepare.apply(this,args);
};
`);
  const [result] = request([call(funnel,{run:"one"})],{NODE_OPTIONS:'--import="'+pathToFileURL(preload).href+'"'});
  assert.equal(result.data?.run,"one");
});

test("a failed second funds page overrides fundsKnown", async () => {
  const data = await analyzedFunnel("partialFunds",{failedPage:"funds",judge});
  assert.deepEqual(data.stages.map(s=>s.count),[1,0,0,0,0,null,null,0]);
  for (const stage of data.stages.slice(5,7)) {
    assert.equal(stage.complete,false);
    assert.equal(stage.reason,"조회 실패");
  }
});

test("order gaps affect the intake and every judgment stage despite completed labels", async () => {
  const data = await analyzedFunnel("failedOrders",{failedPage:"orders",judge});
  assert.deepEqual(data.stages.map(s=>s.count),[1,null,null,null,null,null,null,null]);
  assert.ok(data.stages.every(s=>s.complete===false && s.reason==="조회 실패"));
});

test("orphan cleanup preserves explicit denial and authentication exits", () => {
  for (const [mode,reason] of [["deny-orphan","permission_denied"],["auth-orphan","account_mismatch"]]) {
    const mark = join(dir,mode+".json");
    const [result] = request([call(ads)],{FAKE:mode,MARK:mark,TMPDIR:dir,TEMP:dir,TMP:dir});
    const {pid,folder} = JSON.parse(readFileSync(mark));
    assert.equal(result.reason,reason);
    assert.throws(()=>process.kill(pid,0),{code:"ESRCH"});
    assert.equal(statSync(folder,{throwIfNoEntry:false}),undefined);
  }
});

test("desktop selection scopes the actual CLI and validates its returned seller without environment overrides", () => {
  const code = `
    import { appAdapter } from "./lib/amy/app-adapter.mjs";
    const keys = ["other","sample"];
    const adapter = appAdapter({},keys);
    adapter.bind("sample",keys);
    const result = await adapter.read({account:"sample",name:"amy_ads_review",args:${JSON.stringify(dates)}},keys);
    console.log(JSON.stringify(result));
  `;
  for (const mode of ["","wrong"]) {
    const env = {...process.env,NODE_ENV:"test",SELLER_CLI:cli,FAKE:mode};
    for (const key of ["AMY_ACCOUNT","AMY_CUSTOMER","AMY_REPORTS"]) delete env[key];
    const result = spawnSync(process.execPath,["--input-type=module","-e",code],{env,encoding:"utf8"});
    assert.equal(result.status,0,result.stderr);
    const [status,body] = JSON.parse(result.stdout);
    assert.equal(status,200);
    if (mode) assert.equal(body.reason,"account_mismatch");
    else assert.equal(body.success,true);
  }
});

test("quick ads passes a spaced account as one literal argument", () => {
  const env = {...process.env,NODE_ENV:"test",SELLER_CLI:cli,FAKE_KEY:"Studio Seoul"};
  delete env.AMY_ACCOUNT;
  const result = spawnSync(process.execPath,["--input-type=module","-e",`
    import {callTool} from "./lib/amy/mcp-read.mjs";
    console.log(JSON.stringify(await callTool("amy_ads_review",${JSON.stringify(dates)},"Studio Seoul")));
  `],{env,encoding:"utf8"});
  assert.equal(result.status,0,result.stderr);
  assert.equal(JSON.parse(result.stdout).success,true,result.stdout);
});
