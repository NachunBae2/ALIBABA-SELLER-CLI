import test from "node:test";
import assert from "node:assert/strict";
import { request } from "node:http";
import { fileURLToPath } from "node:url";
import { createBridge } from "../lib/codex-bridge.mjs";

const root = fileURLToPath(new URL("../workspace", import.meta.url));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const question = "What is 2 + 2?";

// All HTTP goes over the real socket; only ask/approve are fakes. The request target is sent raw so
// traversal attempts reach the server unnormalised.
function call(origin, path, { method = "GET", token, headers = {}, body } = {}) {
  const { hostname, port } = new URL(origin);
  return new Promise((resolve, reject) => {
    const req = request({ host: hostname, port, path, method,
      headers: { ...(token ? { "x-seller-bridge": token } : {}), ...headers } }, res => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", chunk => { text += chunk; });
      res.on("end", () => {
        let json = null;
        try { json = JSON.parse(text); } catch { /* not JSON */ }
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on("error", reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

function post(origin, path, token, value, headers = {}) {
  return call(origin, path, {
    method: "POST", token,
    headers: { "content-type": "application/json", ...headers },
    body: typeof value === "string" ? value : JSON.stringify(value),
  });
}

async function setup(t, { approve, ask, ttlMs = 60000, heartbeatMs = 60000, clock = { at: Date.now() } } = {}) {
  const events = [];
  const bridge = await createBridge({
    root, approve, ask, notify: event => events.push(event), ttlMs, heartbeatMs, now: () => clock.at,
  });
  t.after(() => bridge.close());
  return { bridge, events, clock };
}

const yes = async () => true;
const no = async () => false;
const answerWith = value => async () => ({ answer: value });
// approve that never answers on its own: resolves false when the bridge aborts it.
function gatedApprove() {
  const seen = { preview: null, aborted: 0, resolve: null };
  seen.approve = (preview, signal) => new Promise(resolve => {
    seen.preview = preview;
    let settled = false;
    const done = value => { if (settled) return; settled = true; resolve(value); };
    if (signal.aborted) { seen.aborted++; return done(false); }
    signal.addEventListener("abort", () => { seen.aborted++; done(false); }, { once: true });
    seen.resolve = done;
  });
  return seen;
}
function gatedAsk() {
  const seen = { calls: 0, aborted: 0 };
  seen.ask = async (prompt, signal) => {
    seen.calls++;
    await new Promise(resolve => {
      if (signal.aborted) return resolve();
      signal.addEventListener("abort", resolve, { once: true });
    });
    if (signal.aborted) seen.aborted++;
    return { failure: "cancelled" };
  };
  return seen;
}

test("bridge serves only the workspace allowlist with hardening headers", async t => {
  const { bridge } = await setup(t, { approve: no, ask: yes });
  for (const [path, type] of [["/", "text/html"], ["/index.html", "text/html"], ["/app.js", "javascript"],
    ["/model.js", "javascript"], ["/bridge.js", "javascript"], ["/style.css", "text/css"]]) {
    const res = await call(bridge.origin, path);
    assert.equal(res.status, 200, path);
    assert.match(res.headers["content-type"], new RegExp(type));
    assert.equal(res.headers["cache-control"], "no-store");
    assert.equal(res.headers["x-content-type-options"], "nosniff");
    assert.equal(res.headers["referrer-policy"], "no-referrer");
    assert.equal(res.headers["x-frame-options"], "DENY");
    assert.ok(!("access-control-allow-origin" in res.headers));
    if (type === "text/css") assert.equal(res.headers["content-security-policy"], undefined);
    else assert.equal(res.headers["content-security-policy"],
      "default-src 'self'; connect-src 'self'; img-src 'self' data:; style-src 'self'; " +
      "script-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
  }
  const index = await call(bridge.origin, "/");
  assert.match(index.text, /Seller Ops/);
  for (const path of ["/../lib/codex-ask.mjs", "/..%2Flib%2Fcodex-ask.mjs", "/%2e%2e%2fpackage.json",
    "/package.json", "/DESIGN.md", "/index.html/", "//index.html", "/codex", "/missing.js"]) {
    assert.equal((await call(bridge.origin, path)).status, 404, path);
  }
  assert.equal((await call(bridge.origin, "/", { method: "POST" })).status, 404);
});

test("bridge keeps the token, host, origin and JSON contract", async t => {
  const { bridge, events } = await setup(t, { approve: no, ask: yes });
  assert.equal(bridge.token.length, 43);
  assert.equal(bridge.url, `${bridge.origin}/#bridge=${bridge.token}`);
  assert.match(bridge.origin, /^http:\/\/127\.0\.0\.1:\d+$/);

  // no token / wrong token
  assert.equal((await call(bridge.origin, "/codex/requests/unknown")).status, 403);
  assert.equal((await call(bridge.origin, "/codex/requests/unknown", { token: "x".repeat(43) })).status, 403);
  assert.equal((await post(bridge.origin, "/codex/requests", null, { question })).status, 403);

  // foreign Origin, and never any CORS header
  const foreign = await post(bridge.origin, "/codex/requests", bridge.token, { question },
    { origin: "http://127.0.0.1:1" });
  assert.equal(foreign.status, 403);
  for (const key of Object.keys(foreign.headers)) assert.doesNotMatch(key, /^access-control-/i);
  assert.equal(foreign.headers["cache-control"], "no-store");
  assert.deepEqual(events, []);

  // wrong Host
  const host = await call(bridge.origin, "/codex/requests/x", { method: "POST", token: bridge.token,
    headers: { host: "localhost:1", "content-type": "application/json" }, body: "{}" });
  assert.equal(host.status, 421);
  assert.equal((await call(bridge.origin, "/codex/requests/x", { token: bridge.token,
    headers: { host: "evil.invalid" } })).status, 421);

  // OPTIONS is always refused
  assert.equal((await call(bridge.origin, "/codex/requests", { method: "OPTIONS", token: bridge.token })).status, 403);

  // media type, size, JSON and question safety
  assert.equal((await post(bridge.origin, "/codex/requests", bridge.token, { question },
    { "content-type": "text/plain" })).status, 415);
  assert.equal((await post(bridge.origin, "/codex/requests", bridge.token, { question },
    { "content-type": "application/json; charset=utf-8" })).status, 415);
  const big = JSON.stringify({ question: "a".repeat(5000) });
  assert.equal((await post(bridge.origin, "/codex/requests", bridge.token, big)).status, 413);
  assert.equal((await post(bridge.origin, "/codex/requests", bridge.token, "{")).status, 400);
  for (const unsafe of ["token: x", "/cmd", "a\u0000b", "@file", "sk-example", "", " ".repeat(3)]) {
    const res = await post(bridge.origin, "/codex/requests", bridge.token, { question: unsafe });
    assert.equal(res.status, 400, JSON.stringify(unsafe));
    assert.deepEqual(res.json, { error: "question" });
  }
  assert.deepEqual(events, []);
});

test("one approved question is answered, delivered exactly once and frees the slot", async t => {
  const seen = gatedApprove();
  let asked = 0;
  const { bridge, events } = await setup(t, {
    approve: seen.approve,
    ask: async (prompt, signal) => { asked++; assert.equal(prompt, question); assert.equal(signal.aborted, false); return { answer: "4" }; },
  });
  const created = await post(bridge.origin, "/codex/requests", bridge.token, { question });
  assert.equal(created.status, 201);
  assert.equal(created.json.state, "awaiting-approval");
  assert.equal(created.json.preview, question);
  assert.equal(created.json.id.length, 22);
  assert.ok(created.json.expiresAt > Date.now());
  assert.deepEqual(events, [{ type: "request", preview: question }]);

  // second question while the first is unresolved
  assert.equal((await post(bridge.origin, "/codex/requests", bridge.token, { question: "again?" })).status, 409);

  const waiting = await call(bridge.origin, `/codex/requests/${created.json.id}`, { token: bridge.token });
  assert.deepEqual(waiting.json, { id: created.json.id, state: "awaiting-approval", expiresAt: created.json.expiresAt });

  seen.resolve(true);
  const answered = await waitFor(async () =>
    (await call(bridge.origin, `/codex/requests/${created.json.id}`, { token: bridge.token })).json, body => body.state === "answered");
  assert.deepEqual(answered, { id: created.json.id, state: "answered", expiresAt: created.json.expiresAt, answer: "4" });
  assert.equal(asked, 1);
  assert.deepEqual(events.at(-1), { type: "answered" });

  assert.equal((await call(bridge.origin, `/codex/requests/${created.json.id}`, { token: bridge.token })).status, 410);
  assert.equal((await call(bridge.origin, `/codex/requests/${created.json.id}`, { token: bridge.token })).status, 410);

  // the slot is free again
  const next = await post(bridge.origin, "/codex/requests", bridge.token, { question: "second?" });
  assert.equal(next.status, 201);
});

test("a rejected approval never calls ask and frees the slot", async t => {
  const { bridge, events } = await setup(t, { approve: no, ask: async () => { throw new Error("must not run"); } });
  const created = await post(bridge.origin, "/codex/requests", bridge.token, { question });
  const body = await waitFor(async () =>
    (await call(bridge.origin, `/codex/requests/${created.json.id}`, { token: bridge.token })).json, value => value.state === "rejected");
  assert.deepEqual(body, { id: created.json.id, state: "rejected", expiresAt: created.json.expiresAt });
  assert.deepEqual(events, [{ type: "request", preview: question }]);
  assert.equal((await post(bridge.origin, "/codex/requests", bridge.token, { question })).status, 201);
});

test("cancelling before approval aborts the terminal ask and keeps the answer away", async t => {
  const seen = gatedApprove();
  const { bridge, events } = await setup(t, { approve: seen.approve, ask: async () => ({ answer: "never" }) });
  const created = await post(bridge.origin, "/codex/requests", bridge.token, { question });
  const cancelled = await post(bridge.origin, `/codex/requests/${created.json.id}/cancel`, bridge.token, {});
  assert.equal(cancelled.status, 200);
  assert.deepEqual(cancelled.json, { id: created.json.id, state: "cancelled" });
  assert.equal(seen.aborted, 1);
  assert.deepEqual(events.at(-1), { type: "cancelled" });
  const body = await call(bridge.origin, `/codex/requests/${created.json.id}`, { token: bridge.token });
  assert.deepEqual(body.json, { id: created.json.id, state: "cancelled", expiresAt: created.json.expiresAt });
  assert.equal((await post(bridge.origin, `/codex/requests/${created.json.id}/cancel`, bridge.token, {})).status, 409);
  assert.equal((await post(bridge.origin, "/codex/requests", bridge.token, { question })).status, 201);
});

test("cancelling while running aborts Codex and reports the terminal state", async t => {
  const ask = gatedAsk();
  const { bridge, events } = await setup(t, { approve: yes, ask: ask.ask });
  const created = await post(bridge.origin, "/codex/requests", bridge.token, { question });
  await waitFor(async () =>
    (await call(bridge.origin, `/codex/requests/${created.json.id}`, { token: bridge.token })).json, body => body.state === "running");
  assert.equal((await post(bridge.origin, `/codex/requests/${created.json.id}/cancel`, bridge.token, {})).status, 200);
  assert.equal(ask.aborted, 1);
  assert.deepEqual(events.at(-1), { type: "cancelled" });
  const body = await call(bridge.origin, `/codex/requests/${created.json.id}`, { token: bridge.token });
  assert.equal(body.json.state, "cancelled");
});

test("an approval that is never answered expires and aborts the terminal prompt", async t => {
  const seen = gatedApprove();
  const clock = { at: Date.now() };
  const { bridge, events } = await setup(t, { approve: seen.approve, ask: async () => ({ answer: "4" }), ttlMs: 500, clock });
  const created = await post(bridge.origin, "/codex/requests", bridge.token, { question });
  clock.at += 501;
  const body = await waitFor(async () =>
    (await call(bridge.origin, `/codex/requests/${created.json.id}`, { token: bridge.token })).json, value => value.state === "expired");
  assert.deepEqual(body, { id: created.json.id, state: "expired", expiresAt: created.json.expiresAt });
  assert.equal(seen.aborted, 1);
  assert.deepEqual(events.at(-1), { type: "expired" });
  assert.equal((await post(bridge.origin, "/codex/requests", bridge.token, { question })).status, 201);
});

test("an answer nobody fetches expires and is dropped", async t => {
  const clock = { at: Date.now() };
  const { bridge, events } = await setup(t, { approve: yes, ask: answerWith("4"), ttlMs: 500, clock });
  const created = await post(bridge.origin, "/codex/requests", bridge.token, { question });
  await waitEvent(events, event => event.type === "answered");
  clock.at += 501;
  await waitEvent(events, event => event.type === "expired");
  const body = await call(bridge.origin, `/codex/requests/${created.json.id}`, { token: bridge.token });
  assert.equal(body.status, 200);
  assert.equal(body.json.state, "expired");
  assert.equal(body.json.answer, undefined);
  assert.equal(events.at(-1).type, "expired");
  assert.equal((await post(bridge.origin, "/codex/requests", bridge.token, { question })).status, 201);
});

test("a page that stops polling is cancelled and Codex is aborted", async t => {
  const ask = gatedAsk();
  const clock = { at: Date.now() };
  const { bridge, events } = await setup(t, { approve: yes, ask: ask.ask, heartbeatMs: 500, clock });
  const created = await post(bridge.origin, "/codex/requests", bridge.token, { question });
  await waitFor(async () =>
    (await call(bridge.origin, `/codex/requests/${created.json.id}`, { token: bridge.token })).json, body => body.state === "running");
  clock.at += 501;
  await waitEvent(events, event => event.type === "disconnected");
  assert.equal(ask.aborted, 1);
  const body = await call(bridge.origin, `/codex/requests/${created.json.id}`, { token: bridge.token });
  assert.equal(body.json.state, "cancelled");
});

test("unknown ids, replays and malformed paths never leak detail", async t => {
  const { bridge } = await setup(t, { approve: no, ask: yes });
  for (const path of ["/codex/requests/unknown", "/codex/requests/", "/codex/requests/unknown/cancel",
    "/codex/other", "/codex/"]) {
    const res = await call(bridge.origin, path, { token: bridge.token });
    assert.equal(res.status, 404, path);
    assert.equal(res.text, "");
  }
  assert.equal((await post(bridge.origin, "/codex/requests/unknown/cancel", bridge.token, {})).status, 404);
  assert.equal((await call(bridge.origin, "/codex/requests/unknown", { method: "DELETE", token: bridge.token })).status, 404);
});

test("a client key resolves a lost create reply without creating or running the question again", async t => {
  const seen = gatedApprove();
  let asked = 0;
  const { bridge, events } = await setup(t, {
    approve: seen.approve,
    ask: async () => { asked++; return { answer: "4" }; },
  });
  const key = "K".repeat(22);
  const created = await post(bridge.origin, "/codex/requests", bridge.token, { question, clientKey: key });
  assert.equal(created.status, 201);
  assert.equal(created.json.id.length, 22);

  // The same key while its own request holds the slot: the same record, never a 409 and never a re-run.
  const replay = await post(bridge.origin, "/codex/requests", bridge.token, { question, clientKey: key });
  assert.equal(replay.status, 200);
  assert.deepEqual(replay.json, { id: created.json.id, state: "awaiting-approval", expiresAt: created.json.expiresAt });
  // A different key still meets the single-request rule, and the key is scoped to this session's token.
  assert.equal((await post(bridge.origin, "/codex/requests", bridge.token, { question, clientKey: "L".repeat(22) })).status, 409);
  assert.equal((await post(bridge.origin, "/codex/requests", null, { question, clientKey: key })).status, 403);
  assert.deepEqual(events, [{ type: "request", preview: question }]);
  assert.equal(asked, 0);

  // The lookup names the record and its state, never the answer, and is not a delivery.
  const waiting = await call(bridge.origin, `/codex/requests?key=${key}`, { token: bridge.token });
  assert.equal(waiting.status, 200);
  assert.deepEqual(waiting.json, { id: created.json.id, state: "awaiting-approval", expiresAt: created.json.expiresAt });

  seen.resolve(true);
  await waitEvent(events, event => event.type === "answered");
  const answered = await call(bridge.origin, `/codex/requests?key=${key}`, { token: bridge.token });
  assert.equal(answered.status, 200);
  assert.deepEqual(answered.json, { id: created.json.id, state: "answered", expiresAt: created.json.expiresAt });
  assert.equal("answer" in answered.json, false, "the lookup never re-exposes an answer");

  // The answer is still deliverable exactly once by id, so the lookup did not consume it.
  const delivered = await call(bridge.origin, `/codex/requests/${created.json.id}`, { token: bridge.token });
  assert.equal(delivered.status, 200);
  assert.equal(delivered.json.answer, "4");
  assert.equal((await call(bridge.origin, `/codex/requests/${created.json.id}`, { token: bridge.token })).status, 410);
  // After delivery the key still names the record's state, and a replay never re-runs it.
  assert.equal((await call(bridge.origin, `/codex/requests?key=${key}`, { token: bridge.token })).json.state, "answered");
  const replayFinished = await post(bridge.origin, "/codex/requests", bridge.token, { question, clientKey: key });
  assert.equal(replayFinished.status, 200);
  assert.equal(replayFinished.json.id, created.json.id);
  assert.equal("answer" in replayFinished.json, false);
  assert.equal(asked, 1);
});

test("client keys are validated and an unknown key is a plain miss", async t => {
  const { bridge, events } = await setup(t, { approve: no, ask: yes });
  for (const bad of ["", "short", "K".repeat(65), "k".repeat(15) + "!", 5, null, { key: "K".repeat(22) }]) {
    const res = await post(bridge.origin, "/codex/requests", bridge.token, { question, clientKey: bad });
    assert.equal(res.status, 400, JSON.stringify(bad));
    assert.deepEqual(res.json, { error: "clientKey" });
  }
  for (const path of ["/codex/requests?key=" + "U".repeat(22), "/codex/requests?key=short",
    "/codex/requests?key=" + "U".repeat(22) + "&x=1", "/codex/requests?key", "/codex/requests?key[]=1"]) {
    const res = await call(bridge.origin, path, { token: bridge.token });
    assert.equal(res.status, 404, path);
    assert.equal(res.text, "");
  }
  assert.equal((await call(bridge.origin, "/codex/requests?key=" + "U".repeat(22))).status, 403);
  assert.deepEqual(events, []);
  // A key-less create still works exactly as before.
  assert.equal((await post(bridge.origin, "/codex/requests", bridge.token, { question })).status, 201);
});

// Poll the bridge until predicate(body) is true.
async function waitFor(fetchBody, predicate, ms = 5000) {
  const end = Date.now() + ms;
  let last = null;
  while (Date.now() < end) {
    const body = await fetchBody();
    last = body;
    if (predicate(body)) return body;
    await sleep(20);
  }
  throw new Error("timed out; last body " + JSON.stringify(last));
}

// Wait for a notify() event without touching the bridge (a GET would count as the page still being there).
async function waitEvent(events, predicate, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const found = events.find(predicate);
    if (found) return found;
    await sleep(20);
  }
  throw new Error("timed out; events " + JSON.stringify(events));
}

test("a key lookup that misses retires the key, so a late create with it is refused", async t => {
  let asked = 0;
  const { bridge, events } = await setup(t, {
    approve: yes,
    ask: async () => { asked++; return { answer: "4" }; },
  });
  const key = "R".repeat(22);
  // No record owns this key, so the page is told so — and the key is retired in the same breath.
  const miss = await call(bridge.origin, `/codex/requests?key=${key}`, { token: bridge.token });
  assert.equal(miss.status, 404);

  // The create POST that was still in flight now arrives: nothing may be created or run.
  const late = await post(bridge.origin, "/codex/requests", bridge.token, { question, clientKey: key });
  assert.equal(late.status, 409);
  assert.deepEqual(late.json, { error: "key-retired" });
  assert.deepEqual(events, [], "no request event and no run");
  assert.equal(asked, 0);
  // Still no record behind that key, and the single-request slot was never taken.
  assert.equal((await call(bridge.origin, `/codex/requests?key=${key}`, { token: bridge.token })).status, 404);

  // An unrelated key is unaffected and creates normally.
  const next = await post(bridge.origin, "/codex/requests", bridge.token, { question, clientKey: "S".repeat(22) });
  assert.equal(next.status, 201);
  assert.equal(events.filter(event => event.type === "request").length, 1);
  await waitEvent(events, event => event.type === "answered");
  assert.equal(asked, 1);
  // A key-less create still works as before.
  assert.equal((await call(bridge.origin, `/codex/requests/${next.json.id}`, { token: bridge.token })).status, 200);
  assert.equal((await call(bridge.origin, `/codex/requests/${next.json.id}`, { token: bridge.token })).status, 410);
  assert.equal((await post(bridge.origin, "/codex/requests", bridge.token, { question })).status, 201);
});
