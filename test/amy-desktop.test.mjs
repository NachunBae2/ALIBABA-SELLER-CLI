import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("Amy is the product name on every workspace screen and in help", async () => {
  for (const path of ["workspace/agent.html", "workspace/agent.js", "workspace/index.html",
    "workspace/trial.html", "lib/cli.mjs", "README.md", "docs/AMY.md"]) {
    assert.doesNotMatch(await readFile(path, "utf8"), /seller ops/i, path);
  }
});

import { createBridge } from "../lib/codex-bridge.mjs";

test("paired Amy tools stay bound to the configured account and refuse writes", async t => {
  const calls = [];
  const bridge = await createBridge({root: "workspace", agent: {
    accountsFile: "test/fixtures/seller-accounts.json", amyAccount: "Sample Store",
    amyTool: async (name, args) => {
      calls.push([name, args]);
      return {success:true, data:{count:3}};
    },
  }});
  t.after(() => bridge.close());
  const headers = {origin:bridge.origin, "content-type":"application/json", "x-seller-bridge":bridge.token};
  const post = (path, body) => fetch(bridge.origin + "/codex/" + path, {method:"POST", headers, body:JSON.stringify(body)});
  const body = {account:"Sample Store", name:"amy_read", args:{}};
  assert.equal((await post("amy-tool", body)).status, 403);
  headers.cookie = (await post("pair", {})).headers.get("set-cookie").split(";")[0];
  delete headers["x-seller-bridge"];
  assert.equal((await post("amy-tool", {...body, account:"wrong"})).status, 403);
  assert.equal((await post("amy-tool", {...body, name:"send"})).status, 400);
  assert.deepEqual(await (await post("amy-tool", body)).json(), {success:true, data:{count:3}});
  assert.deepEqual(calls, [["amy_read", {}]]);
});
