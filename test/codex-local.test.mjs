import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once, EventEmitter, getEventListeners } from "node:events";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import { managedLogin, terminalApprove } from "../lib/codex-local.mjs";
import { allowedEnvironment, allowedQuestion, askOptions, askTurn } from "../lib/codex-ask.mjs";

const fixtureEnv = { PATH: "", SystemRoot: process.env.SystemRoot };

// Runs in a separate Node process. Assert the actual line protocol, not a transcript of the client.
function fakeServer(scenario, mode) {
  const assert = require("node:assert/strict");
  const lines = require("node:readline").createInterface({ input: process.stdin });
  function reply(packet) { process.stdout.write(JSON.stringify(packet) + "\n"); }
  let stage = "initialize";
  lines.on("line", line => {
    const { id, method, params } = JSON.parse(line);
    assert.equal(method, stage);
    if (method === "initialize") {
      assert.ok(params.clientInfo.name);
      stage = "initialized";
      reply({ id, result: { userAgent: "synthetic" } });
    } else if (method === "initialized") {
      assert.equal(id, undefined);
      stage = "account/read";
    } else if (method === "account/read") {
      assert.deepEqual(params, { refreshToken: false });
      const first = id === 2;
      assert.ok(first || id === 4);
      const account = scenario === "other" ? { type: "apiKey" }
        : scenario === "existing" || (!first && scenario !== "missing") ? { type: "chatgpt" } : null;
      stage = first && !account ? "account/login/start" : "done";
      reply({ id, result: { account } });
    } else if (method === "account/login/start") {
      assert.deepEqual(params, { type: mode });
      stage = "account/login/cancel";
      if (scenario === "error") {
        stage = "done";
        return reply({ id, error: { message: "synthetic private detail" } });
      }
      const result = { type: mode, loginId: "local-fixture",
        authUrl: "https://auth.openai.com/oauth/authorize?example=true",
        verificationUrl: "https://auth.openai.com/codex/device", userCode: "DEMO-ONLY" };
      if (scenario === "untrusted") result.authUrl = "https://chatgpt.com.invalid/";
      if (scenario === "credentials") result.authUrl = "https://example.invalid@chatgpt.com/";
      if (scenario === "http") result.authUrl = "http://chatgpt.com/example";
      if (scenario === "port") result.authUrl = "https://auth.openai.com:8443/example";
      if (scenario === "mismatch") result.type = "chatgptDeviceCode";
      if (scenario === "badCode") result.userCode += "\n";
      if (scenario === "wrongSite") result.verificationUrl += "/other";
      if (scenario === "chatgpt") result.authUrl = "https://chatgpt.com/example";
      reply({ id, result });
      if (!["ok", "chatgpt", "missing", "rejected"].includes(scenario)) return;
      reply({ id, result }); // repeated response must not open a second window or show a second code
      reply({ method: "account/login/completed", params: { loginId: "unrelated", success: false } });
      stage = scenario === "rejected" ? "done" : "account/read";
      reply({ method: "account/login/completed", params: {
        loginId: result.loginId, success: scenario !== "rejected",
      } });
    } else if (method === "account/login/cancel") {
      assert.deepEqual(params, { loginId: "local-fixture" });
      stage = "done";
    } else assert.fail("unexpected request");
  });
  lines.on("close", () => assert.equal(stage, "done"));
}

async function run(scenario, mode = "chatgpt") {
  const child = spawn(process.execPath, ["--input-type=commonjs", "-e",
    "(" + fakeServer.toString() + ")(...process.argv.slice(1))", scenario, mode],
  { stdio: ["pipe", "pipe", "ignore"], shell: false, env: fixtureEnv });
  const exit = once(child, "close");
  const controller = new AbortController();
  let opened = 0;
  let shown = 0;
  const outcome = await managedLogin(child, mode, {
    signal: controller.signal, timeout: scenario === "timeout" ? 1000 : 5000,
    open(url, fail) {
      opened++;
      if (scenario === "cancel") controller.abort();
      if (scenario === "openFailed") fail();
    },
    display(url, code) {
      assert.equal(url, "https://auth.openai.com/codex/device");
      assert.equal(code, "DEMO-ONLY");
      shown++;
    },
  });
  assert.equal((await exit)[0], 0, scenario);
  return [outcome, opened, shown];
}

test("browser and device managed logins require matching completion and re-read", async () => {
  assert.deepEqual(await run("ok"), ["connected", 1, 0]);
  assert.deepEqual(await run("chatgpt"), ["connected", 1, 0]);
  assert.deepEqual(await run("ok", "chatgptDeviceCode"), ["connected", 0, 1]);
  assert.deepEqual(await run("missing"), ["failed", 1, 0]);
  assert.deepEqual(await run("rejected"), ["failed", 1, 0]);
  assert.deepEqual(await run("error"), ["failed", 0, 0]);
});

test("neither existing ChatGPT nor a different account starts another login", async () => {
  assert.deepEqual(await run("existing"), ["connected", 0, 0]);
  assert.deepEqual(await run("other"), ["existing", 0, 0]);
});

test("disallowed destinations and malformed codes fail before display", async () => {
  for (const scenario of ["untrusted", "credentials", "http", "port", "mismatch"]) {
    assert.deepEqual(await run(scenario), ["failed", 0, 0]);
  }
  for (const scenario of ["badCode", "wrongSite"]) {
    assert.deepEqual(await run(scenario, "chatgptDeviceCode"), ["failed", 0, 0]);
  }
});

test("cancellation, timeout and browser failure explicitly cancel the same request", async () => {
  assert.deepEqual(await run("cancel"), ["cancelled", 1, 0]);
  assert.deepEqual(await run("openFailed"), ["failed", 1, 0]);
  assert.deepEqual(await run("timeout"), ["timeout", 1, 0]);
});

test("an unavailable executable fails without exposing the system error", async () => {
  const child = spawn(process.execPath + ".unavailable-fixture", [], {
    stdio: ["pipe", "pipe", "ignore"], shell: false, env: fixtureEnv,
  });
  assert.equal(await managedLogin(child, "chatgpt", {
    signal: new AbortController().signal, timeout: 2000,
  }), "failed");
});

test("redirected seller CLI rejects login silently without a Codex executable", () => {
  const entry = fileURLToPath(new URL("../bin/alibaba-seller.mjs", import.meta.url));
  const result = spawnSync(process.execPath, [entry, "codex-local", "device"], {
    env: fixtureEnv, encoding: "utf8",
  });
  assert.equal(result.status, 77);
  assert.equal(result.stdout + result.stderr, "");
});

test("the local seller bridge refuses to start without a TTY", () => {
  const entry = fileURLToPath(new URL("../bin/alibaba-seller.mjs", import.meta.url));
  const result = spawnSync(process.execPath, [entry, "codex-local", "serve"], {
    env: fixtureEnv, encoding: "utf8", timeout: 20000,
  });
  assert.equal(result.status, 77);
  assert.equal(result.stdout + result.stderr, "");
});

// Terminal approval, driven through fake streams: no pty is needed because a PassThrough with
// isTTY=true is decoded by readline in terminal mode, so "\x03" raises the interface's SIGINT.
const approvalQuestion = "What is 2 + 2?";
const approvalEvents = ["data", "keypress", "end", "close", "error"];

function approvalStreams() {
  const input = new PassThrough();
  input.isTTY = true;
  const output = new PassThrough();
  let text = "";
  output.on("data", chunk => { text += chunk; });
  return { input, output, text: () => text };
}

function listenerCounts(input, signal) {
  return {
    ...Object.fromEntries(approvalEvents.map(event => [event, input.listenerCount(event)])),
    abort: signal ? getEventListeners(signal, "abort").length : 0,
  };
}

function occurrences(text, value) {
  return text.split(value).length - 1;
}

// Resolves with the settled value, or null when the promise is still waiting after `ms`.
async function within(promise, ms) {
  const pending = Symbol("pending");
  let timer;
  try {
    const raced = await Promise.race([promise, new Promise(resolve => {
      timer = setTimeout(() => resolve(pending), ms);
      timer.unref?.();
    })]);
    return raced === pending ? null : raced;
  } finally {
    clearTimeout(timer);
  }
}

test("terminal approval accepts only the code printed for that one question", { timeout: 5000 }, async () => {
  const approved = approvalStreams();
  const first = terminalApprove(approvalQuestion, new AbortController().signal, {
    input: approved.input, output: approved.output, code: "ACDE",
  });
  approved.input.write(" acde \n");
  assert.equal(await first, true);
  assert.equal(occurrences(approved.text(), "ACDE"), 1);
  assert.equal(occurrences(approved.text(), approvalQuestion), 1);
  assert.equal(occurrences(approved.text(), "취소됨"), 0);

  // y, yes and anything else than the exact code are rejections, never approvals.
  for (const answer of ["y", "yes", "YES", "ACDF", "ACDE extra", "acd", ""]) {
    const streams = approvalStreams();
    const pending = terminalApprove(approvalQuestion, new AbortController().signal, {
      input: streams.input, output: streams.output, code: "ACDE",
    });
    streams.input.write(answer + "\n");
    assert.equal(await pending, false, JSON.stringify(answer));
    assert.equal(occurrences(streams.text(), "취소됨"), 1, JSON.stringify(answer));
    assert.ok(streams.text().includes("ACDE"), JSON.stringify(answer));
  }

  // A code that approved an earlier question is not a wildcard for the next one.
  const reused = approvalStreams();
  const earlier = terminalApprove(approvalQuestion, new AbortController().signal, {
    input: reused.input, output: reused.output, code: "ACDE",
  });
  reused.input.write("ACDE\n");
  assert.equal(await earlier, true);
  const later = terminalApprove("Second question", new AbortController().signal, {
    input: reused.input, output: reused.output, code: "MNPR",
  });
  reused.input.write("ACDE\n");
  assert.equal(await later, false);
  assert.equal(occurrences(reused.text(), "취소됨"), 1);
});

test("control characters never reach the terminal through the preview", { timeout: 5000 }, async () => {
  const streams = approvalStreams();
  const pending = terminalApprove("\u001b[31mSend\u0007 this\u0000?", new AbortController().signal, {
    input: streams.input, output: streams.output, code: "HFJK",
  });
  streams.input.write("hfjk\n");
  assert.equal(await pending, true);
  assert.ok(!/[\u0000-\u001f\u007f]/.test(streams.text().replace(/\r?\n/g, "")));
  assert.ok(streams.text().includes("Codex 질문 미리보기: [31mSend this?"));
});

test("Ctrl-C, EOF, a stream error and an abort reject this request immediately", { timeout: 5000 }, async () => {
  const triggers = [
    ["ctrl-c", ({ input }) => input.write("\u0003")],
    ["eof", ({ input }) => input.end()],
    ["stream error", ({ input }) => input.destroy(new Error("fixture"))],
    ["abort", ({ controller }) => controller.abort()],
  ];
  for (const [name, trigger] of triggers) {
    const streams = approvalStreams();
    const controller = new AbortController();
    const started = Date.now();
    const pending = terminalApprove(approvalQuestion, controller.signal, {
      input: streams.input, output: streams.output, code: "ACDE",
    });
    trigger({ ...streams, controller });
    assert.equal(await within(pending, 100), false, name);
    assert.ok(Date.now() - started < 100, name + " did not settle within 100 ms");
    assert.equal(occurrences(streams.text(), "취소됨"), 1, name);
    assert.deepEqual(listenerCounts(streams.input, controller.signal),
      { data: 0, keypress: 0, end: 0, close: 0, error: 0, abort: 0 }, name);
  }

  // An already-aborted signal rejects without waiting for a prompt at all.
  const streams = approvalStreams();
  const controller = new AbortController();
  controller.abort();
  assert.equal(await terminalApprove(approvalQuestion, controller.signal, {
    input: streams.input, output: streams.output, code: "ACDE",
  }), false);
  assert.equal(occurrences(streams.text(), "취소됨"), 1);
});

test("a line typed after Ctrl-C can never approve the next request", { timeout: 5000 }, async () => {
  const streams = approvalStreams();
  const controller = new AbortController();
  const first = terminalApprove(approvalQuestion, controller.signal, {
    input: streams.input, output: streams.output, code: "ACDE",
  });
  streams.input.write("\u0003");
  assert.equal(await first, false);
  assert.equal(occurrences(streams.text(), "취소됨"), 1); // exactly one rejection for one Ctrl-C

  // Late keystrokes stay in the stream: a "yes" and the old code, typed after the prompt closed.
  streams.input.write("yes\nACDE\n");
  const second = terminalApprove("Second question", controller.signal, {
    input: streams.input, output: streams.output, code: "MNPR",
  });
  let outcome = "waiting";
  void second.then(value => { outcome = value; });
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.notEqual(outcome, true, "buffered input approved a new request");
  if (outcome === "waiting") {
    streams.input.write("MNPR\n"); // it still answers to its own code only
    assert.equal(await second, true);
    assert.equal(occurrences(streams.text(), "취소됨"), 1);
  } else {
    assert.equal(outcome, false);
    assert.equal(occurrences(streams.text(), "취소됨"), 2);
  }
  assert.equal(occurrences(streams.text(), approvalQuestion), 1);
});

test("every prompt leaves the input stream and the signal exactly as it found them", { timeout: 5000 }, async () => {
  const streams = approvalStreams();
  const baseline = { data: 0, keypress: 0, end: 0, close: 0, error: 0, abort: 0 };
  assert.deepEqual(listenerCounts(streams.input), baseline);

  const steps = [
    ["approve", async ({ input, controller }) => {
      const pending = terminalApprove(approvalQuestion, controller.signal, {
        input, output: streams.output, code: "ACDE",
      });
      input.write("ACDE\n");
      assert.equal(await pending, true);
    }],
    ["reject", async ({ input, controller }) => {
      const pending = terminalApprove(approvalQuestion, controller.signal, {
        input, output: streams.output, code: "ACDE",
      });
      input.write("no\n");
      assert.equal(await pending, false);
    }],
    ["ctrl-c", async ({ input, controller }) => {
      const pending = terminalApprove(approvalQuestion, controller.signal, {
        input, output: streams.output, code: "ACDE",
      });
      input.write("\u0003");
      assert.equal(await pending, false);
    }],
    ["abort", async ({ input, controller }) => {
      const pending = terminalApprove(approvalQuestion, controller.signal, {
        input, output: streams.output, code: "ACDE",
      });
      controller.abort();
      assert.equal(await pending, false);
    }],
    ["eof", async ({ input, controller }) => {
      const pending = terminalApprove(approvalQuestion, controller.signal, {
        input, output: streams.output, code: "ACDE",
      });
      input.end();
      assert.equal(await pending, false);
    }],
  ];
  for (const [index, [name, step]] of steps.entries()) {
    const controller = new AbortController();
    await step({ input: streams.input, controller });
    assert.deepEqual(listenerCounts(streams.input, controller.signal), baseline, name);
    assert.equal(occurrences(streams.text(), approvalQuestion), index + 1, name);
  }
});


const cwd = "/synthetic/empty";
const prompt = "What is 2 + 2?";
const account = { type: "chatgpt", planType: "pro", email: "private@example.invalid" };
const thread = {
  thread: { id: "T", ephemeral: true }, cwd, modelProvider: "openai", approvalPolicy: "never",
  sandbox: { type: "readOnly", networkAccess: false }, instructionSources: [],
};
const finalItem = { type: "agentMessage", phase: "final_answer", text: "\u001b[33m4\u001b[0m\u0007" };
const item = (value = finalItem, threadId = "T", turnId = "U") => ({
  method: "item/completed", params: { threadId, turnId, item: value },
});
const done = (status = "completed", threadId = "T", id = "U") => ({
  method: "turn/completed", params: { threadId, turn: { id, status } },
});

async function simulate(events, overrides = {}) {
  const child = new EventEmitter();
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.kill = () => child.stdout.end();
  const sent = [];
  child.stdin.on("data", data => sent.push(JSON.parse(data)));
  const controller = new AbortController();
  const result = askTurn(child, { cwd, prompt, signal: controller.signal, timeout: events ? 1000 : 10 });
  if (events) {
    const packets = [
      { id: 1, result: {} }, { id: 2, result: { account } },
      { id: 3, result: thread }, { id: 4, result: { turn: { id: "U", status: "inProgress" } } },
      ...events,
    ];
    for (const packet of packets) child.stdout.write(JSON.stringify(overrides[packet.id] ?? packet) + "\n");
    child.stdout.end();
  } else if (overrides.abort) controller.abort();
  const outcome = await result;
  child.emit("close");
  return { outcome, sent };
}

test("ask sends only one isolated question and displays only the confirmed final response", async () => {
  const { outcome, sent } = await simulate([
    item({ ...finalItem, phase: "commentary" }), item(finalItem, "other"), item(finalItem, "T", "other"),
    done("failed", "other"), done("failed", "T", "other"), item(), done(),
  ]);
  assert.deepEqual(outcome, { answer: "4" });
  assert.deepEqual(sent.map(x => x.method), ["initialize", "initialized", "account/read", "thread/start", "turn/start"]);
  assert.deepEqual(sent[2].params, { refreshToken: false });
  assert.equal(sent[3].params.cwd, cwd);
  assert.equal(sent[3].params.ephemeral, true);
  assert.equal(sent[3].params.sandbox, "read-only");
  assert.equal(sent[3].params.approvalPolicy, "never");
  assert.equal(sent[4].params.threadId, "T");
  assert.deepEqual(sent[4].params.input, [{ type: "text", text: prompt, text_elements: [] }]);
  assert.deepEqual(sent[4].params.sandboxPolicy, thread.sandbox);
});

test("ask refuses absent, key, free and unknown accounts without attempting login", async () => {
  for (const value of [null, { type: "apiKey" }, { ...account, planType: "free" }, { type: "chatgpt" }]) {
    const { sent, outcome } = await simulate([], { 2: { id: 2, result: { account: value } } });
    assert.deepEqual(outcome, { failure: "account" });
    assert.equal(sent.at(-1).method, "account/read");
  }
});

test("ask fails closed when thread policy, working directory or provider differs", async () => {
  for (const change of [{ cwd: "/other" }, { thread: { id: "T", ephemeral: false } }, { modelProvider: "other" },
    { approvalPolicy: "on-request" }, { sandbox: { type: "readOnly", networkAccess: true } },
    { instructionSources: ["private"] }]) {
    const { sent, outcome } = await simulate([], { 3: { id: 3, result: { ...thread, ...change } } });
    assert.deepEqual(outcome, { failure: "thread" });
    assert.equal(sent.at(-1).method, "thread/start");
  }
});

test("ask rejects tools, RPC errors and interrupted turns without leaking raw detail", async () => {
  for (const event of [item({ type: "commandExecution" }), { method: "item/tool/requestApproval", id: 10 }]) {
    assert.deepEqual((await simulate([event, item(), done()])).outcome, { failure: "tool" });
  }
  for (const event of [done("failed"), done("interrupted"), { method: "error", params: { message: "private" } }]) {
    assert.deepEqual((await simulate([item(), event])).outcome, { failure: "turn" });
  }
  const limited = { id: 4, error: { message: "private quota detail" } };
  assert.deepEqual((await simulate([], { 4: limited })).outcome, { failure: "turn" });
  assert.deepEqual((await simulate([], { 1: { id: 9, result: {} } })).outcome, { failure: "transport" });
});

test("ask never returns a partial, duplicate, empty or unmatched answer", async () => {
  for (const events of [[item()], [done()], [item(), item(), done()], [item(), done("completed", "T", "other")],
    [item(finalItem, "other"), done()], [item({ ...finalItem, text: " " }), done()],
    [item({ ...finalItem, phase: "commentary" }), done()]]) {
    assert.deepEqual((await simulate(events)).outcome, { failure: "missing" });
  }
});

test("ask cancellation and timeout release a silent client", async () => {
  assert.deepEqual((await simulate(null, { abort: true })).outcome, { failure: "cancelled" });
  assert.deepEqual((await simulate(null)).outcome, { failure: "timeout" });
});

test("ask rejects redirected input, unsafe questions and inherited authentication overrides", () => {
  const entry = fileURLToPath(new URL("../bin/alibaba-seller.mjs", import.meta.url));
  const result = spawnSync(process.execPath, [entry, "codex-local", "ask"], { env: fixtureEnv, input: prompt, encoding: "utf8" });
  assert.equal(result.status, 77);
  assert.equal(result.stdout + result.stderr, "");
  for (const value of ["", " \n", "a\nb", "x".repeat(2001), "@file", "/run", "token=example", "sk-example"]) {
    assert.equal(allowedQuestion(value), false);
  }
  assert.ok(allowedQuestion(prompt));
  for (const key of ["OPENAI_API_KEY", "CODEX_API_KEY", "OPENAI_BASE_URL", "CODEX_HOME", "NODE_DEBUG"]) {
    assert.equal(allowedEnvironment({ [key]: "fixture" }), false);
  }
  const { options, args } = askOptions(cwd);
  assert.ok(allowedEnvironment(options.env));
  assert.equal(options.shell, false);
  assert.equal(options.cwd, cwd);
  assert.ok(args.includes("mcp_servers={}"));
  assert.ok(args.includes('web_search="disabled"'));
  assert.ok(!args.includes(prompt));
});
