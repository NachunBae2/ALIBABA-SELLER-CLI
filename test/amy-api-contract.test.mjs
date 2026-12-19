import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";

// mcp-read captures these settings at import time. Never use a local store.
for (const key of ["AMY_ACCOUNT", "SELLER_ACCOUNT", "SELLER_OPS_HOME", "AMY_REPORTS", "AMY_CUSTOMER", "AMY_JOBS"])
  delete process.env[key];
const { createBridge } = await import("../lib/codex-bridge.mjs");
const account = "Sample Store";
const other = "Other Store";
const launch = () => spawn(process.execPath, ["test/fixtures/seller-agent.mjs"], { env: {} });

async function setup(t, overrides = {}) {
  const bridge = await createBridge({ root: "workspace", agent: {
    accountsFile: "test/fixtures/seller-accounts.json", launch, ...overrides,
  } });
  t.after(() => bridge.close());
  const { origin } = bridge;
  const headers = { origin, "content-type": "application/json" };
  const post = (path, body = {}, extra = {}) => fetch(origin + "/codex/" + path, {
    method: "POST", headers: { ...headers, ...extra }, body: JSON.stringify(body),
  });
  const link = { "x-seller-bridge": bridge.token };
  const pair = await post("pair", {}, link);
  assert.equal(pair.status, 200);
  assert.deepEqual(await pair.json(), {});
  const device = pair.headers.get("set-cookie");
  assert.match(device, /; Path=\/codex\/; HttpOnly; SameSite=Strict$/);
  headers.cookie = device.split(";")[0];
  return { origin, post, link };
}

async function check(request, status, expected) {
  const response = await request;
  assert.equal(response.status, status);
  assert.deepEqual(expected === "" ? await response.text() : await response.json(), expected);
}

async function* stream(request) {
  const response = await request;
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "application/x-ndjson; charset=utf-8");
  const lines = createInterface({ input: Readable.fromWeb(response.body) });
  for await (const line of lines) yield JSON.parse(line);
}

test("app static map, security headers and excluded trial paths", async t => {
  const { origin } = await setup(t);
  const csp = "default-src 'self'; connect-src 'self'; img-src 'self' data:; style-src 'self'; " +
    "script-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";
  for (const file of ["", "index.html", "demo", "app.js", "model.js", "style.css", "markdown-it.min.js",
    "agent.js", "agent.css", "amy.js", "amy-view.js", "amy.css", "desktop.js", "desktop.css", "desktop-tools.js"]) {
    const response = await fetch(origin + "/" + file);
    assert.equal(response.status, 200, file);
    assert.equal(response.headers.get("content-security-policy"),
      ["style.css", "agent.css", "markdown-it.min.js"].includes(file) ? null : csp);
    for (const [key, value] of Object.entries({
      "cache-control": "no-store", "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer", "x-frame-options": "DENY",
    })) assert.equal(response.headers.get(key), value);
    assert.ok((await response.text()).length);
  }
  for (const file of ["agent.html", "trial.html", "bridge.js"]) await check(fetch(origin + "/" + file), 404, "");
});

test("single-use pairing, request errors and one immutable choice", async t => {
  const { post, link } = await setup(t, { accountsFile: "test/fixtures/amy-two-accounts.json" });
  await check(post("pair", {}, link), 403, "");
  await check(post("status", {}, { cookie: "" }), 403, { error: "device" });
  await check(post("status", {}, { origin: "null" }), 403, "");
  await check(post("status", {}, { "content-type": "text/plain" }), 415, { error: "content-type" });
  await check(post("status", null), 400, { error: "json" });
  await check(post("status", "x".repeat(98304)), 413, { error: "body" });
  await check(post("status"), 200, { account: "", accounts: [account, other] });
  await check(post("bind", { account }), 200, { account, accounts: [account] });
  await check(post("bind", { account: other }), 403, { error: "account_mismatch" });
  await check(post("turn", { account: other, question: "test" }), 403, { error: "account_mismatch" });
  await check(post("turn", { account, question: "test", threadId: "unknown" }), 403, { error: "thread_mismatch" });
  await check(post("turn", { account, question: "test", permission: "auto" }), 400, "");
  await check(post("decision", { id: "unknown", accept: true }), 409, "");
  await check(post("requests"), 404, "");
});

test("tool lifecycle, delta, automatic denial and resumed model selection", async t => {
  const { post } = await setup(t);
  const turn = body => Array.fromAsync(stream(post("turn", { account, ...body })));
  const events = await turn({ question: "test" });
  assert.deepEqual(events.map(e => e.type), ["running", "thread", "tool", "tool", "tool", "delta", "done"]);
  assert.ok(events[0].id);
  const threadId = "thread-A";
  assert.deepEqual(events[1], { type: "thread", threadId });
  const tool = { type: "tool", kind: "commandExecution", id: "tool",
    title: "alibaba-seller inquiries list --unread", input: "", output: "", status: "running" };
  assert.deepEqual(events[2], tool);
  assert.deepEqual(events[3], { ...tool, output: "미답변 문의 3건", status: "completed" });
  assert.equal(events[4].kind, "mcpToolCall");
  assert.deepEqual(events[5], { type: "delta", id: "a", text: "start test" });
  assert.deepEqual(events[6], { type: "done", denied: true });
  const resumed = await turn({ question: "options read", threadId, model: "fixture", effort: "high" });
  assert.deepEqual(resumed.slice(1), [events[1], { type: "message", id: "a", text: "never/fixture/high/" + account }, { type: "done" }]);
});

test("only running.id stops the active turn", { timeout: 10000 }, async t => {
  const { post } = await setup(t);
  const body = { account, question: "오늘" };
  const events = stream(post("turn", body));
  const { value: running } = await events.next();
  assert.equal(running.type, "running");
  await check(post("turn", body), 409, "");
  await check(post("stop", { id: "wrong" }), 409, "");
  await check(post("stop", { id: running.id }), 200, {});
  assert.deepEqual((await Array.fromAsync(events)).at(-1), { type: "stopped" });
});

test("launch failure terminates NDJSON, not a second HTTP response", async t => {
  const { post } = await setup(t, { launch() { throw Error("fixture"); } });
  const events = await Array.fromAsync(stream(post("turn", { account, question: "test" })));
  assert.deepEqual(events.map(e => e.type), ["running", "error"]);
  assert.deepEqual(events[1], { type: "error" });
});

test("read tool validation and partial results without seller access", async t => {
  const { post } = await setup(t);
  const tool = (name, args = {}) => post("amy-tool", { account, name, args });
  await check(post("amy-tool", { name: "amy_read" }), 403, "");
  await check(tool("send"), 400, "");
  const dates = { start: "2026-01-01", end: "2026-01-01" };
  for (const [name, args, reason] of [
    ["amy_product_lookup", {}, "configuration_missing"],
    ["amy_read", {}, "configuration_missing"], ["amy_case_review", {}, "bad_arguments"],
    ["amy_sales_funnel", {}, "configuration_missing"], ["amy_ads_review", {}, "bad_date"],
    ["amy_weekly_brief", dates, "weekly_requires_seven_days"],
  ]) await check(tool(name, args), 200, { success: false, reason });
  await check(tool("amy_morning_inbox", { ...dates, status: "대기" }), 200, { success: true, data: {
    inquiries: { state: "filtered", count: null }, cases: { state: "configuration_missing", count: null },
  } });
});

test("analysis lists only scoped jobs, refreshes and retrieves by run", async t => {
  const dir = await mkdtemp(join(tmpdir(), "amy-api-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const scope = { account, customer: "fixture" };
  await writeFile(join(dir, "job.json"), JSON.stringify({ ...scope, pages: [] }));
  const { post } = await setup(t, { reports: dir, jobs: dir });
  await check(post("analysis", {}), 403, "");
  await check(post("analysis", { account }), 200, { customers: [scope.customer] });
  await check(post("analysis", scope), 200, { state: "new", canRefresh: true });
  await check(post("analysis", { ...scope, run: "unknown" }), 404, "");
  const run = await (await post("analysis", { ...scope, action: "refresh" })).json();
  assert.ok(run.id && run.state);
  const view = await (await post("analysis", { ...scope, run: run.id })).json();
  assert.equal(view.id, run.id);
  assert.equal(view.state, run.state);
  assert.equal(view.canRefresh, true);
  assert.ok(view.confirmed && view.inferred && view.attribution);
  assert.equal("fingerprints" in view, false);
});
