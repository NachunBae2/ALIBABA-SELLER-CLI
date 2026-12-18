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
  for (const draft of drafts) assert.equal(intent(draft[0]+" 작성해줘"),draft);
  assert.equal(intent("광고 문의에 견적 보내줘"),drafts[2]);
  assert.equal(approvalStep("미리보기"),"승인 대기");
  assert.equal(approvalStep("승인 대기"),"최종 확인");
  assert.equal(approvalStep("최종 확인"),"모의 완료");
  assert.equal(approvalStep("모의 완료"),undefined);
});

test("desktop button renders fake MCP results and approval never posts a write", async t => {
  class Element {
    value = "";
    add() {}
    setAttribute() {}
    children = [];
    hidden = false;
    isConnected = true;
    append(...nodes) { this.children.push(...nodes); }
    replaceChildren(...nodes) { this.children = nodes; }
    after() {}
    remove() { this.isConnected = false; }
    listeners = new Map();
    addEventListener(name, handler) { this.listeners.set(name,handler); }
    dispatchEvent(event) { this.listeners.get(event.type)?.(event); }
    querySelectorAll() { return []; }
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
  for (const [label] of drafts) {
    for (const cancel of [false,true]) {
      const input = get("question");
      input.value = label+" 작성해줘";
      const event = new Event("submit",{cancelable:true});
      input.form.dispatchEvent(event);
      assert.ok(event.defaultPrevented);
      assert.match(get("confirm").text,new RegExp(label+" · 미리보기"));
      for (const step of ["승인 요청","최종 확인","보내기 ⌘⏎"]) {
        const next = get("confirm").children.find(n=>n.className==="primary");
        assert.equal(next.textContent,step);
        if (cancel && step==="보내기 ⌘⏎") {
          get("confirm").children.find(n=>n.textContent==="다른 지시").onclick();
          assert.equal(input.value,label+" 작성해줘");
        } else next.onclick();
      }
      assert.equal(get("confirm").hidden,true);
      assert.equal(get("compose").hidden,false);
      assert.match(get("log").children.at(-1).text,new RegExp(label+" · "+(cancel?"취소됨":"모의 완료")));
      assert.equal(calls.length,1);
    }
  }
  await t.test("recent menu clicks preserve active preview and result",async()=>{
    const {runInNewContext} = await import("node:vm");
    const noop = () => {};
    const storage = {removeItem:noop, sellerChats:JSON.stringify(["Current","Other"].map(title=>({title,account:"sample",turns:[]})))};
    runInNewContext(await readFile("workspace/agent.js","utf8"), {
      document:{...document,createElementNS:()=>new Element(),addEventListener:noop,querySelectorAll:()=>[]},
      window:{addEventListener:noop,markdownit:()=>({renderer:{rules:{}}})},
      location:{hash:""},history:{replaceState:noop},localStorage:storage,sessionStorage:storage,
      Event,URLSearchParams,Option:class {},setInterval:noop,clearTimeout:noop,
      prompt:()=>"Renamed",confirm:()=>true,
      fetch:async()=>({ok:true,json:async()=>({accounts:["sample"],account:"sample"})}),
    });
    await new Promise(resolve=>setImmediate(resolve));
    get("recent").children[0].children[0].onclick();
    await get("quick").children[1].onclick();
    get("drafts").children[0].onclick();
    function otherAction(index) {
      const button = get("recent").children[1].children[index];
      get("recent").dispatchEvent(new Event("click"));
      button.onclick();
    }
    otherAction(1);
    assert.equal(get("recent").children[1].children[0].textContent,"Renamed");
    assert.equal(get("confirm").hidden,false);
    assert.match(get("work").text,/13/);
    otherAction(2);
    assert.equal(get("recent").children.length,1);
    assert.equal(get("recent").children[0].children[0].textContent,"Current");
    assert.equal(get("confirm").hidden,false);
    assert.match(get("work").text,/13/);
    get("confirm").children.find(n=>n.textContent==="다른 지시").onclick();
  });
  globalThis.fetch = async () => ({ok:false,status:403});
  await get("quick").children[0].onclick();
  assert.match(get("work").text,/연결 계정/);
  assert.match(get("log").text,/다시 시도/);
  assert.doesNotMatch(get("work").text,/13/);
});

test("explicit Amy names win over keywords and nouns do not trigger drafts",()=>{
  for(const tool of tools) assert.equal(intent("문의함 자료 보내줘 "+tool[0]),tool);
  assert.equal(intent("광고 자료 보여줘"),tools[3]);
  assert.equal(intent("주간 견적 자료 조회"),tools[2]);
  for(const word of ["답장","자료","견적","첫 답장","견적 발송 이력","보낸 자료"]) assert.equal(intent(word),undefined);
  assert.equal(intent("자료 보내줘"),drafts[1]);
  assert.equal(intent("견적 만들어줘"),drafts[2]);
});
test("capture uses desktop simulation and read-only settings",async()=>{
  const script=await readFile("scripts/capture-seller-agent.py","utf8");
  assert.match(script,/#confirm .primary/);
  assert.match(script,/생각 중…/);
  assert.doesNotMatch(script,/작업 중…/);
  assert.doesNotMatch(script,/\.approval|['"]ask['"]|['"]auto['"]/);
});
test("mobile work and assistant follow each other in a scrollable column",async()=>{
  const css=await readFile("workspace/desktop.css","utf8");
  const mobile=css.slice(css.indexOf("@media(max-width:760px)"));
  assert.match(mobile,/main \{[^}]*grid-template:54px auto auto[^}]*overflow-y:auto/);
  assert.doesNotMatch(mobile,/#assistant \{[^}]*max-height:52dvh/);
});

test("read phrases outrank draft verbs",()=>{
  for (const text of ["견적 보내기 이력 조회","자료 보내기 목록","답장 보내기 확인","견적 만들어 준 내역"]) {
    assert.equal(intent(text),undefined,text);
  }
  assert.equal(intent("광고 자료 보내기 이력 조회"),tools[3]);
});
