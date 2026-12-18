import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createBridge } from "../lib/codex-bridge.mjs";
import { tools, drafts, intent, parameters, approvalStep } from "../workspace/desktop-tools.js";

test("Amy is the product name on every workspace screen and in help", async () => {
  for (const path of ["workspace/agent.html", "workspace/agent.js", "workspace/index.html",
    "workspace/trial.html", "lib/cli.mjs", "README.md", "docs/AMY.md"]) {
    assert.doesNotMatch(await readFile(path, "utf8"), /seller ops/i, path);
  }
});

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
  for (const file of ["desktop.js","desktop-tools.js","desktop.css"]) {
    const asset = await fetch(bridge.origin + "/" + file);
    assert.equal(asset.status,200);
    assert.ok((await asset.text()).length > 0);
  }
  const body = {account:"Sample Store", name:"amy_read", args:{}};
  assert.equal((await post("amy-tool", body)).status, 403);
  headers.cookie = (await post("pair", {})).headers.get("set-cookie").split(";")[0];
  delete headers["x-seller-bridge"];
  assert.equal((await post("amy-tool", {...body, account:"wrong"})).status, 403);
  assert.equal((await post("amy-tool", {...body, name:"send"})).status, 400);
  assert.deepEqual(await (await post("amy-tool", body)).json(), {success:true, data:{count:3}});
  assert.deepEqual(calls, [["amy_read", {}]]);
});

test("chat and quick actions share the same six read routes and Pacific week", () => {
  const now = new Date("2026-01-01T04:00:00Z");
  assert.equal(tools.length,6);
  for (const tool of tools) assert.equal(intent(tool[1]),tool);
  assert.deepEqual(parameters("amy_weekly_brief","",now),{start:"2025-12-25",end:"2025-12-31"});
  assert.deepEqual(parameters("amy_case_review","케이스 case_1234567890abcdef"),{case_id:"case_1234567890abcdef"});
  assert.deepEqual(parameters("amy_read",""),{});
});

test("simulated replies, documents and quotes always require final confirmation", () => {
  for (const draft of drafts) assert.equal(intent(draft[0]),draft);
  assert.equal(intent("광고 문의에 견적 보내줘"),drafts[2]);
  assert.equal(approvalStep("미리보기"),"승인 대기");
  assert.equal(approvalStep("승인 대기"),"최종 확인");
  assert.equal(approvalStep("최종 확인"),"모의 완료");
  assert.equal(approvalStep("모의 완료"),undefined);
});

test("desktop button renders fake MCP results and approval never posts a write", async t => {
  class Element {
    children = [];
    hidden = false;
    isConnected = true;
    append(...nodes) { this.children.push(...nodes); }
    replaceChildren(...nodes) { this.children = nodes; }
    after() {}
    remove() { this.isConnected = false; }
    addEventListener() {}
    focus() {}
    createTBody() { const body = new Element(); this.append(body); return body; }
    insertRow() { return this.createTBody(); }
    insertCell() { return this.createTBody(); }
    get text() { return [this.textContent,...this.children.map(child => child.text)].join(" "); }
  }
  const nodes = new Map();
  const get = id => {
    if (!nodes.has(id)) nodes.set(id,new Element());
    return nodes.get(id);
  };
  get("account").value = "sample";
  get("amy").hidden = get("confirm").hidden = true;
  get("question").form = new Element();
  get("activity").append(new Element());
  const calls = [];
  const original = globalThis.fetch;
  t.after(() => { delete globalThis.document; globalThis.fetch = original; });
  globalThis.document = {getElementById:get, createElement:() => new Element()};
  globalThis.fetch = async (path, options) => {
    calls.push([path,JSON.parse(options.body)]);
    return {ok:true, json:async () => ({success:true,data:{count:13}})};
  };
  await import("../workspace/desktop.js");
  await get("quick").children[1].onclick();
  assert.deepEqual(calls,[["/codex/amy-tool",{name:"amy_read",account:"sample",args:{}}]]);
  assert.match(get("work").text,/13/);
  get("drafts").children[0].onclick();
  for (const label of ["승인 요청","최종 확인","보내기 ⌘⏎"]) {
    assert.equal(get("compose").hidden,true);
    const primary = get("confirm").children.find(n=>n.className==="primary");
    assert.equal(primary.textContent,label);
    primary.onclick();
  }
  assert.equal(get("compose").hidden,false);
  assert.match(get("log").text,/모의 완료/);
  assert.equal(calls.length,1);
  globalThis.fetch = async () => ({ok:false,status:403});
  await get("quick").children[0].onclick();
  assert.match(get("work").text,/연결 계정/);
  assert.match(get("log").text,/다시 시도/);
  assert.doesNotMatch(get("work").text,/13/);
});
