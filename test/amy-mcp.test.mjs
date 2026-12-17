import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readdirSync, readFileSync, statSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withStore } from "../lib/amy/store.mjs";
import { scopeKey } from "../lib/amy/ledger.mjs";
import { stages } from "../lib/amy/funnel.mjs";

const dir = mkdtempSync(join(tmpdir(), "amy-server-"));
test.after(() => rmSync(dir, { recursive: true, force: true }));
const cli = join(dir, "fake.mjs");
const dates = { start: "2025-01-01", end: "2025-01-07" };
const weekly = "amy_weekly_brief", ads = "amy_ads_review", funnel = "amy_sales_funnel";
const call = (name, args = dates) => ({ method: "tools/call", params: { name, arguments: args } });
const secret = "private@example.invalid";
writeFileSync(cli, `
import { writeFileSync } from "node:fs";
import { join } from "node:path";
const args = process.argv.slice(2), opt = key => args[args.indexOf(key)+1];
const mode = process.env.FAKE, account = mode === "wrong" ? "other" : "sample";
const start = opt("--start"), end = opt("--end");
const raw = { email: "${secret}", cookie: "hidden-cookie", body: "raw-message" };
if (opt("--account") !== "sample" || opt("--transport") !== "api" || !args.includes("--json")) process.exit(1);
if (mode === "timeout") setTimeout(() => {}, 3000);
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

test("AMY advertises only three account-free read tools", () => {
  const [init, list] = request([{ method: "initialize" }, { method: "tools/list" }]);
  assert.ok(init.capabilities.tools);
  assert.deepEqual(list.tools.map(t => t.name), [weekly, ads, funnel]);
  for (const t of list.tools) {
    assert.equal(t.annotations.readOnlyHint, true);
    assert.equal(t.inputSchema.additionalProperties, false);
    assert.deepEqual(Object.keys(t.inputSchema.properties), t.name === funnel ? ["run"] : ["start","end"]);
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
