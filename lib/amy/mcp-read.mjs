import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_CONFIG } from "../cli.mjs";
import { pythonCmd } from "../platform.mjs";
import { sellerCli } from "../../bin/alibaba-readonly-mcp.mjs";
import { current, empty, keyOf, sources, states, success } from "./ledger.mjs";
import { dashboard } from "./publish.mjs";
import { stages, reasons } from "./funnel.mjs";
import { buildWeeklyBrief } from "./weekly-brief.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const cli = sellerCli();
const { SELLER_OPS_HOME: opsHome } = process.env;
const defaultAccounts = (process.env.NODE_ENV === "test" && process.env.AMY_ACCOUNTS_FILE) || DEFAULT_CONFIG;
const { AMY_ACCOUNT: configuredAccount, AMY_CUSTOMER: customer, AMY_REPORTS: dir } = process.env;
const testTimeout = process.env.NODE_ENV === "test" && Number(process.env.AMY_TIMEOUT_MS);
const timeout = Number.isSafeInteger(testTimeout) && testTimeout > 0 ? testTimeout : 120000;
const day = { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" };
const run = { type: "string", pattern: "^[A-Za-z0-9_-]{1,128}$" };
const statuses = ["전체", "신규", "대기"];
const caseId = { type: "string", pattern: "^case_[0-9a-f]{16}$" };

export const tools = [
  ["amy_weekly_brief", "연속 7일 주간 요약", { start: day, end: day }],
  ["amy_ads_review", "광고 비용·문의·전환 및 수집 범위", { start: day, end: day }],
  ["amy_sales_funnel", "저장된 분석의 확정 단계별 인원·전환·정체", { run }],
  ["amy_morning_inbox", "미국 태평양 시각 기준 신규 문의와 기간 제한 없는 대기·검토 케이스", {
    start: day, end: day, status: { type: "string", enum: statuses },
  }],
  ["amy_case_review", "저장된 업무 케이스 검토", { case_id: caseId }],
  ["amy_read", "저장된 대기 업무 목록", {}],
  ["amy_product_lookup", "저장된 문의의 상품 ID별 문의 건수", {
    product_id: { type: "string", pattern: "^\\S+$" },
    offset: { type: "integer", minimum: 0, default: 0 },
    limit: { type: "integer", minimum: 1, maximum: 100, default: 20 },
  }],
].map(([name, description, properties]) => ({
  name, description, annotations: { readOnlyHint: true },
  inputSchema: { type: "object", properties, required: !properties.start && !properties.case_id ? [] : properties.case_id ? ["case_id"] : ["start","end"], additionalProperties: false },
}));

class Refusal extends Error {}
function fail(code) { throw new Refusal(code); }
function validDay(s) {
  return typeof s === "string" && /^\d{4}-\d\d-\d\d$/.test(s) && !s.startsWith("0000") &&
    Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0,10) === s;
}

function checkAccount(account, value) {
  if (!value) fail("account_missing");
  if (value !== account) fail("account_mismatch");
}

// Ads has no top-level account in report.py. Verify each window's capture manifest.
function verifyCapture(account, folder, data, weekly, inbox) {
  if (Object.hasOwn(data, "account")) checkAccount(account, data.account);
  const manifests = readdirSync(folder, { recursive: true })
    .filter(name => /(^|[\\/])manifest\.json$/.test(name));
  if (!weekly && !inbox && !manifests.length) checkAccount(account, data.account);
  if (inbox && !manifests.length) fail("no_data");
  for (const name of manifests) {
    const manifest = JSON.parse(readFileSync(join(folder,name), "utf8"));
    checkAccount(account, manifest.account);
    if (inbox) {
      const page = manifest.pages?.find(p => p.key === "inquiries");
      if (!page) fail("no_data");
      if (page.status === "permission_denied") fail("permission_denied");
      if (page.status !== "ok" || !Array.isArray(page.coverage) || !page.coverage.length ||
          page.coverage.some(c => c?.complete === false || !Number.isSafeInteger(c?.totalRows) || c.totalRows < 0)) fail("query_failed");
      if (!Number.isSafeInteger(page.records) || page.records < 1) fail("no_data");
    }
  }
  if (data.period_totals && Object.hasOwn(data.period_totals,"account")) checkAccount(account, data.period_totals.account);
  for (const name of ["account_day","campaign_day","product_day","keyword_day"]) {
    for (const row of data[name] ?? []) if (Object.hasOwn(row,"account")) checkAccount(account, row.account);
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

function runQuery(args, exe = process.execPath, env = process.env) {
  return new Promise(resolve => {
    const windows = process.platform === "win32";
    const started = Date.now();
    const child = spawn(exe, args, {
      cwd: root, env, detached: !windows, windowsHide: true, stdio: ["ignore","pipe","pipe"],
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

async function query(account, weekly, { start, end }, inbox = false) {
  const folder = mkdtempSync(join(tmpdir(), "amy-read-"));
  try {
    const command = inbox ? ["inquiries","list"] : weekly ? ["weekly"] : ["ads","report"];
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
    if (inbox && ["permission_denied","no_data","query_failed"].includes(data.reason)) fail(data.reason);
    verifyCapture(account, folder, data, weekly, inbox);
    if (data.reason === "permission_denied") fail("permission_denied");
    if (data.success === false || data.errors?.length) fail("query_failed");
    if (inbox) return inquiryList(account, data, start, end);
    if (!weekly) return adsReview(data, start, end);
    try { return buildWeeklyBrief(data, { account, start, end }); }
    catch (error) {
      fail(["period_mismatch","account_mismatch","currency_mismatch"].includes(error.code) ? error.code : "invalid_weekly");
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

function inquiryList(account, data, start, end) {
  if (data.inquiries == null) fail("no_data");
  if (!Array.isArray(data.inquiries)) fail("query_failed");
  const rows = new Map();
  for (const row of data.inquiries) {
    if (Object.hasOwn(row,"account")) checkAccount(account, row.account);
    const { inquiry_id, created_us_pacific: at, reply_status, unread } = row;
    if (typeof inquiry_id !== "string" || !/^[0-9]{1,32}$/.test(inquiry_id) ||
        typeof at !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d-0[78]:00$/.test(at) ||
        !validDay(at.slice(0,10)) || !Number.isFinite(Date.parse(at))) fail("invalid_inquiry");
    const date = at.slice(0,10);
    if (date < start || date > end) continue;
    rows.set(inquiry_id, { inquiry_id, created_us_pacific: at,
      reply_status: [0,"0"].includes(reply_status) ? "unanswered" : [1,"1"].includes(reply_status) ? "answered" : "unknown",
      read_status: typeof unread === "boolean" ? (unread ? "unread" : "read") : "unknown",
      next_action: "신규 문의 확인" });
  }
  const items = [...rows.values()];
  const counts = { answered: 0, unanswered: 0, unknown: 0 };
  for (const row of items) counts[row.reply_status]++;
  return { state: "ok", count: items.length, counts, items };
}

async function cases(account, accountsFile, id) {
  if (!opsHome?.trim()) fail("configuration_missing");
  const [exe,...prefix] = pythonCmd();
  const proc = await runQuery([...prefix, "-B", "-m", "seller_ops.amy_read", ...(id ? [id] : [])], exe,
    { ...process.env, AMY_ACCOUNT: account, AMY_ACCOUNTS_FILE: accountsFile });
  if (proc.error?.code === "ETIMEDOUT") fail("timeout");
  if (proc.error || proc.status !== 0) fail("query_failed");
  const data = JSON.parse(proc.stdout);
  if (data.reason) fail(["configuration_missing","configuration_invalid","account_mismatch","no_data","permission_denied",
    "case_not_found","invalid_store"].includes(data.reason) ? data.reason : "query_failed");
  if (id ? data.case_id !== id : data.state !== "ok") fail("query_failed");
  return data;
}

async function section(enabled, read) {
  if (!enabled) return { state: "filtered", count: null };
  try { return await read(); }
  catch (error) {
    const state = error instanceof Refusal ? error.message :
      ["EACCES","EPERM"].includes(error.code) ? "permission_denied" : "query_failed";
    return { state, count: null };
  }
}

async function morning(account, args, accountsFile) {
  if ("status" in args && !statuses.includes(args.status)) fail("bad_arguments");
  const inquiries = await section(args.status !== "대기", () => query(account, false,args,true));
  const casesResult = await section(args.status !== "신규", () => cases(account, accountsFile));
  return { inquiries, cases: casesResult };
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
async function productLookup(account, args) {
  const single = Object.hasOwn(args, "product_id");
  const { product_id: id, offset = 0, limit = 20 } = args;
  if (single ? typeof id !== "string" || !id || /\s/u.test(id) || Object.keys(args).length !== 1
    : !Number.isSafeInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 100)
    fail("bad_arguments");

  const file = join(dir, "amy.sqlite");
  const info = lstatSync(file, { throwIfNoEntry: false });
  if (!info) fail("no_data");
  if (!info.isFile() || info.nlink !== 1) fail("invalid_store");
  const ledger = empty(customer, account);
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    db.exec("PRAGMA busy_timeout=5000");
    const pages = db.prepare(`SELECT p.payload FROM ledger_page p JOIN scopes s ON s.scope=p.scope
      WHERE s.scope=? AND s.account=? AND s.customer=? ORDER BY p.seq`);
    for (const { payload } of pages.iterate(ledger.scope, account, customer)) {
      const page = JSON.parse(payload);
      const { meta } = page;
      if (meta.kind !== "inquiries") continue;
      ledger.history.push(page);
      const key = keyOf(meta);
      if (!ledger.pages[key] || Date.parse(ledger.pages[key].observedAt) <= Date.parse(meta.observedAt))
        ledger.pages[key] = meta;
    }
  } finally { db.close(); }

  if (!ledger.history.some(({ meta }) => success(meta))) fail("no_data");
  const groups = Map.groupBy(Object.values(ledger.pages),
    p => JSON.stringify([p.source, p.from, p.to]));
  const partial = [...groups.values()].some(pages =>
    pages.sort((a, b) => a.page - b.page).some((p, i) =>
      p.page !== i + 1 || !success(p) || p.provisional ||
      (p.state !== "실제 0" && p.complete !== true)));
  // Different sources can give one inquiry different ledger references.
  const inquiries = new Map();
  for (const row of current(ledger)) {
    const prior = inquiries.get(row.id);
    if (!prior || Date.parse(prior.meta.observedAt) <= Date.parse(row.meta.observedAt))
      inquiries.set(row.id, row);
  }
  const counts = new Map();
  let unassigned = 0;
  for (const { product } of inquiries.values()) {
    const key = Number.isSafeInteger(product) ? String(product) : product;
    if (typeof key !== "string" || !key || /\s/u.test(key)) unassigned++;
    else if (!single || key === id) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const items = [...counts.keys()].sort().slice(offset, offset + limit)
    .map(product_id => ({ product_id, inquiry_count: counts.get(product_id) }));
  return { source: "saved_inquiries", state: partial ? "partial" : "ok",
    total: counts.size, items, unassigned_count: unassigned };
}

async function funnel(account, id) {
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
    if (Object.hasOwn(data,"account")) checkAccount(account, data.account);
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

export function validAccountKey(key) {
  return typeof key === "string" && Boolean(key.trim()) && !/^-|^\.{1,2}$|[\\/\p{Cc}\p{Zl}\p{Zp}]/u.test(key);
}

export async function callTool(name, args = {}, boundAccount, accountsFile = defaultAccounts) {
  const account = boundAccount ?? configuredAccount;
  try {
    const tool = tools.find(t => t.name === name);
    if (!tool) fail("unknown_tool");
    if (!args || typeof args !== "object" || Array.isArray(args) ||
        Object.keys(args).some(k => !Object.hasOwn(tool.inputSchema.properties,k))) fail("bad_arguments");
    if ((process.env.SELLER_ACCOUNT && process.env.SELLER_ACCOUNT !== account) || (configuredAccount && configuredAccount !== account)) fail("account_mismatch");
    if (!account || ((!boundAccount || name === "amy_sales_funnel" || name === "amy_product_lookup") &&
        (!customer?.trim() || !dir?.trim()))) fail("configuration_missing");
    if (!validAccountKey(account)) fail("configuration_invalid");
    if (name === "amy_product_lookup") return { success: true, data: await productLookup(account, args) };
    if (name === "amy_read") return { success: true, data: await cases(account, accountsFile) };
    if (name === "amy_case_review") {
      if (typeof args.case_id !== "string" || !new RegExp(caseId.pattern).test(args.case_id)) fail("bad_arguments");
      return { success: true, data: await cases(account, accountsFile, args.case_id) };
    }
    if (name === "amy_sales_funnel") {
      if ("run" in args && (typeof args.run !== "string" || !new RegExp(run.pattern).test(args.run))) fail("bad_arguments");
      return { success: true, data: await funnel(account, args.run) };
    }
    if (!validDay(args.start) || !validDay(args.end) || args.end < args.start) fail("bad_date");
    if (name === "amy_morning_inbox") return { success: true, data: await morning(account, args, accountsFile) };
    const weekly = name === "amy_weekly_brief";
    if (weekly && Date.parse(args.end) - Date.parse(args.start) !== 6 * 86400000) fail("weekly_requires_seven_days");
    return { success: true, data: await query(account, weekly,args) };
  } catch (error) {
    return { success: false, reason: error instanceof Refusal ? error.message :
      ["EACCES","EPERM"].includes(error.code) ? "permission_denied" : "query_failed" };
  }
}
