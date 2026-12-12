import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { managedLogin } from "../lib/codex-local.mjs";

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
