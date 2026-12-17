import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { sellerCli } from "../../bin/alibaba-readonly-mcp.mjs";
import { sources, states } from "./ledger.mjs";
import { dashboard } from "./publish.mjs";
import { stages, reasons } from "./funnel.mjs";
import { buildWeeklyBrief } from "./weekly-brief.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const cli = sellerCli();
const { AMY_ACCOUNT: account, AMY_CUSTOMER: customer, AMY_REPORTS: dir } = process.env;
const testTimeout = process.env.NODE_ENV === "test" && Number(process.env.AMY_TIMEOUT_MS);
const timeout = Number.isSafeInteger(testTimeout) && testTimeout > 0 ? testTimeout : 120000;
const day = { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" };
const run = { type: "string", pattern: "^[A-Za-z0-9_-]{1,128}$" };
export const tools = [
  ["amy_weekly_brief", "연속 7일 주간 요약", { start: day, end: day }],
  ["amy_ads_review", "광고 비용·문의·전환 및 수집 범위", { start: day, end: day }],
  ["amy_sales_funnel", "저장된 분석의 확정 단계별 인원·전환·정체", { run }],
].map(([name, description, properties]) => ({
  name, description, annotations: { readOnlyHint: true },
  inputSchema: { type: "object", properties, required: properties.run ? [] : ["start","end"], additionalProperties: false },
}));

class Refusal extends Error {}
function fail(code) { throw new Refusal(code); }
function validDay(s) {
  return typeof s === "string" && /^\d{4}-\d\d-\d\d$/.test(s) && !s.startsWith("0000") &&
    Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0,10) === s;
}

function checkAccount(value) {
  if (!value) fail("account_missing");
  if (value !== account) fail("account_mismatch");
}

// Ads has no top-level account in report.py. Verify each window's capture manifest.
function verifyCapture(folder, data, weekly) {
  if (Object.hasOwn(data, "account")) checkAccount(data.account);
  const manifests = readdirSync(folder, { recursive: true })
    .filter(name => /(^|[\\/])manifest\.json$/.test(name));
  if (!weekly && !manifests.length) checkAccount(data.account);
  for (const name of manifests) {
    const manifest = JSON.parse(readFileSync(join(folder,name), "utf8"));
    checkAccount(manifest.account);
  }
  if (data.period_totals && Object.hasOwn(data.period_totals,"account")) checkAccount(data.period_totals.account);
  for (const name of ["account_day","campaign_day","product_day","keyword_day"]) {
    for (const row of data[name] ?? []) if (Object.hasOwn(row,"account")) checkAccount(row.account);
  }
}

const execute = promisify(execFile);
async function stopWindowsTree(pid, started, exited) {
  const options = { windowsHide: true, timeout: 4000 };
  if (!exited) {
    try {
      await execute("taskkill.exe", ["/PID", String(pid), "/T", "/F"], options);
      return;
    } catch { /* The parent may have exited while taskkill started. */ }
  }
  // Windows retains ParentProcessId after the CLI exits. Only target children
  // created within this CLI's lifetime, never a recycled parent PID.
  const script = `
    Get-CimInstance Win32_Process -Filter "ParentProcessId = ${pid}" | ForEach-Object {
      $time = ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds()
      if ($time -ge ${started} -and $time -le ${exited ?? Date.now()}) {
        taskkill.exe /PID $($_.ProcessId) /T /F
      }
    }`;
  await execute("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], options).catch(() => {});
}

function runQuery(args) {
  return new Promise(resolve => {
    const windows = process.platform === "win32";
    const started = Date.now();
    const child = spawn(process.execPath, args, {
      cwd: root, detached: !windows, windowsHide: true, stdio: ["ignore","pipe","pipe"],
    });
    let error, exited, cleanup;
    function reap() {
      if (windows) return stopWindowsTree(child.pid, started, exited);
      try { process.kill(-child.pid, "SIGKILL"); }
      catch { /* No remaining group members. */ }
      return Promise.resolve();
    }
    child.once("exit", status => {
      exited = Date.now();
      // Denials and authentication errors can leave inherited pipes open.
      if (!error && (status === 77 || status === 3)) cleanup = reap();
    });
    function stop(code) {
      if (error || !child.pid) return;
      error = { code };
      cleanup ??= reap();
      // A descendant may hold inherited pipes even after the direct child exits.
      child.stdout.destroy();
      child.stderr.destroy();
      cleanup.then(() => { if (!exited) child.kill("SIGKILL"); });
    }
    const timer = setTimeout(() => stop("ETIMEDOUT"), timeout);
    const stdout = [], stderr = [];
    let bytes = 0;
    for (const [stream, chunks] of [[child.stdout, stdout], [child.stderr, stderr]]) {
      stream.on("data", chunk => {
        bytes += chunk.length;
        if (bytes > 32 * 1024 * 1024) stop("ENOBUFS");
        else chunks.push(chunk);
      });
    }
    child.on("error", err => { error = err; });
    child.on("close", async status => {
      clearTimeout(timer);
      if (!error && status !== 0 && exited) cleanup ??= reap();
      await cleanup;
      resolve({ status, error, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() });
    });
  });
}

async function query(weekly, { start, end }) {
  const folder = mkdtempSync(join(tmpdir(), "amy-read-"));
  try {
    const command = weekly ? ["weekly"] : ["ads","report"];
    const proc = await runQuery([cli, ...command, "--account", account, "--start", start,
      "--end", end, "--transport", "api", "--dump-dir", folder, "--fresh", "--json"]);
    if (proc.status === 77) fail("permission_denied");
    if (proc.error || proc.status !== 0) {
      for (const line of (proc.stderr ?? "").split("\n")) {
        let reason;
        try { reason = JSON.parse(line)?.auth_reason; } catch { continue; }
        if (reason === "wrong_account") fail("account_mismatch");
        if (["challenge_required","session_expired","no_browser_session"].includes(reason)) fail("permission_denied");
      }
      if (proc.error?.code === "ETIMEDOUT") fail("timeout");
      fail("cli_failed");
    }
    let data;
    try { data = JSON.parse(proc.stdout); } catch { fail("invalid_cli_json"); }
    if (!data || typeof data !== "object" || Array.isArray(data)) fail("invalid_cli_json");
    verifyCapture(folder, data, weekly);
    if (data.reason === "permission_denied") fail("permission_denied");
    if (data.success === false || data.errors?.length) fail("query_failed");
    if (!weekly) return adsReview(data, start, end);
    try { return buildWeeklyBrief(data, { account, start, end }); }
    catch (error) {
      fail(["period_mismatch","account_mismatch","currency_mismatch"].includes(error.code) ? error.code : "invalid_weekly");
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

function adsReview(data, start, end) {
  const { requested_dates, covered_dates, missing_dates, period_totals: totals } = data;
  const days = (Date.parse(end) - Date.parse(start)) / 86400000 + 1;
  if (!Array.isArray(requested_dates) || requested_dates.length !== days ||
      !requested_dates.every((s,i) => validDay(s) && Date.parse(s) === Date.parse(start) + i * 86400000))
    fail("period_mismatch");
  if (![covered_dates,missing_dates].every(a => Array.isArray(a) && a.every(s => validDay(s) && s >= start && s <= end)) ||
      covered_dates.length + missing_dates.length !== days || new Set([...covered_dates,...missing_dates]).size !== days)
    fail("invalid_coverage");
  const basis = data.period_total_basis;
  const missingReasons = new Map((data.missing_date_reasons ?? []).map(r => [r.date,r.reason]));
  const coverage = { requested_dates, covered_dates, missing_dates,
    missing_date_reasons: missing_dates.map(date => ({ date, reason:
      ["after_server_range","no_raw_rows"].includes(missingReasons.get(date)) ? missingReasons.get(date) : "unknown" })),
    period_total_basis: ["covered_dates_only","requested_period","no_rows"].includes(basis) ? basis : null,
    report_timezone: data.report_timezone === "America/Los_Angeles" ? data.report_timezone : null,
    server_available_until: validDay(data.server_available_until) ? data.server_available_until : null };
  function metric(key, reason = "unavailable") {
    const value = totals?.[key];
    if (!covered_dates.length || basis === "no_rows") return { value: null, reason: "no_rows" };
    return Number.isFinite(value) && value >= 0 ? { value, reason: null } : { value: null, reason };
  }
  const currency = typeof totals?.spend_currency === "string" && /^[A-Z]{3}$/.test(totals.spend_currency)
    ? totals.spend_currency : null;
  const reason = ["currency_unparsed","no_spend_rows","unknown_currency","mixed_currency"].includes(totals?.usd_reason)
    ? totals.usd_reason : undefined;
  const spend = metric("spend", reason);
  if (spend.value !== null && !currency) Object.assign(spend, { value: null, reason: "unknown_currency" });
  return { coverage, metrics: { spend: { ...spend, currency }, inquiries: metric("inquiries"),
    conversions: metric("conversions"), conversion_rate: metric("conversion_rate") } };
}

function count(n) {
  if (!Number.isSafeInteger(n) || n < 0) fail("invalid_snapshot");
  return n;
}
function stage(n) {
  if (!Number.isInteger(n) || n < 1 || n > stages.length) fail("invalid_snapshot");
  return n;
}
async function funnel(id) {
  const file = join(dir,"amy.sqlite");
  const info = lstatSync(file, { throwIfNoEntry: false });
  if (!info && id == null) return { state: "new" };
  if (!info) fail("run_not_found");
  if (!info.isFile() || info.nlink !== 1) fail("invalid_store");
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    db.exec("PRAGMA busy_timeout=5000");
    const data = await dashboard(dir, account, customer, id, true, db);
    if (Object.hasOwn(data,"account")) checkAccount(data.account);
    if (Object.hasOwn(data,"customer") && data.customer !== customer) fail("run_not_found");
    if (data.state === "new") return { state: "new" };
    if (typeof data.id !== "string" || !new RegExp(run.pattern).test(data.id)) fail("invalid_snapshot");
    const result = { run: data.id, state: data.state };
    if (["running","failed"].includes(data.state)) return result;
    if (!["완료","부분 결과"].includes(data.state) || typeof data.now !== "string" ||
        !/^\d{4}-\d\d-\d\dT[\d:.+-]+Z?$/.test(data.now) || !Number.isFinite(Date.parse(data.now))) fail("invalid_snapshot");
    const { values, edges } = data.confirmed;
    const transitions = [], stalled = [];
    for (const edge of edges) {
      const from = stage(edge.from), all = count(edge.all);
      if (typeof edge.to === "number") transitions.push({ from, to: stage(edge.to), all, qualified: count(edge.qualified) });
      else if (reasons.includes(edge.to)) stalled.push({ from, reason: edge.to, all });
      else fail("invalid_snapshot");
    }
    const coverage = (data.coverage ?? []).map(({kind,state,provisional}) => {
      if (typeof kind !== "string" || !Object.hasOwn(sources,kind) || !states.includes(state)) fail("invalid_snapshot");
      return { kind, state, provisional: provisional === true };
    });
    const gap = kinds => coverage.find(p => kinds.includes(p.kind) && !["확보","실제 0"].includes(p.state))?.state;
    const entryGap = gap(["inquiries","messages","orders"]);
    const orderGap = gap(["orders"]);
    const paymentGap = orderGap ?? gap(["funds"]) ?? (data.confirmed.fundsKnown === false ? "수금 미확인" : undefined);
    const pending = data.confirmed.people.some(p => ["미판정","검토 필요","실패"].includes(p.state));
    const judgmentGap = entryGap ?? (pending ? "판정 미완료" : undefined);
    const gaps = [entryGap, judgmentGap, judgmentGap, judgmentGap, orderGap, paymentGap, paymentGap ?? judgmentGap, judgmentGap];
    const counts = stages.map((name,i) => {
      const reason = gaps[i], n = count(values[data.stageNames[i]]);
      return reason ? { name, count: n || null, complete: false, reason } : { name, count: n };
    });
    const flowReason = gaps.find(Boolean);
    function flows(rows) {
      if (!flowReason) return rows;
      if (!rows.length) return null;
      return rows.map(row => ({ ...row, complete: false,
        ...(typeof row.to === "number" ? { reason: flowReason } : { incompleteReason: flowReason }) }));
    }
    return { ...result, now: data.now, coverage, stages: counts,
      transitions: flows(transitions), stalled: flows(stalled), flowReason };
  } catch (error) {
    if (error.message === "범위 오류") fail("run_not_found");
    throw error;
  } finally { db.close(); }
}

export async function callTool(name, args = {}) {
  try {
    const tool = tools.find(t => t.name === name);
    if (!tool) fail("unknown_tool");
    if (!args || typeof args !== "object" || Array.isArray(args) ||
        Object.keys(args).some(k => !Object.hasOwn(tool.inputSchema.properties,k))) fail("bad_arguments");
    if (!account || !customer?.trim() || !dir?.trim()) fail("configuration_missing");
    if (!/^[a-z0-9][a-z0-9_-]*$/.test(account)) fail("configuration_invalid");
    if (name === "amy_sales_funnel") {
      if ("run" in args && (typeof args.run !== "string" || !new RegExp(run.pattern).test(args.run))) fail("bad_arguments");
      return { success: true, data: await funnel(args.run) };
    }
    if (!validDay(args.start) || !validDay(args.end) || args.end < args.start) fail("bad_date");
    const weekly = name === "amy_weekly_brief";
    if (weekly && Date.parse(args.end) - Date.parse(args.start) !== 6 * 86400000) fail("weekly_requires_seven_days");
    return { success: true, data: await query(weekly,args) };
  } catch (error) {
    return { success: false, reason: error instanceof Refusal ? error.message :
      ["EACCES","EPERM"].includes(error.code) ? "permission_denied" : "query_failed" };
  }
}
