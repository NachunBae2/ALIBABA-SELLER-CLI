import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createBridge } from "../lib/codex-bridge.mjs";
import { tools, shortcuts, drafts, intent, parameters, approvalStep } from "../workspace/desktop-tools.js";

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
  assert.deepEqual(shortcuts.map(([label],i)=>[label,tools[i][0]]),[["문의","amy_morning_inbox"],["대기 업무","amy_read"],
    ["주간 요약","amy_weekly_brief"],["광고","amy_ads_review"],["판매 흐름","amy_sales_funnel"]]);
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
    attributes = new Map();
    setAttribute(key,value) { this.attributes.set(key,value); }
    children = [];
    hidden = false;
    isConnected = true;
    append(...nodes) { for (const n of nodes) if (n instanceof Element) n.parent = this; this.children.push(...nodes); }
    replaceChildren(...nodes) { for (const n of nodes) if (n instanceof Element) n.parent = this; this.children = nodes; }
    after() {}
    parent = null;
    remove() { this.isConnected = false; if (this.parent) this.parent.children = this.parent.children.filter(n=>n!==this); }
    listeners = new Map();
    addEventListener(name, handler) { this.listeners.set(name,handler); }
    dispatchEvent(event) { this.listeners.get(event.type)?.(event); }
    querySelectorAll(selector) { return selector === ".tool-card" ? this.children.filter(n=>n.className==="tool-card") : []; }
    removeAttribute(key) { this.attributes.delete(key); }
    click() { this.onclick?.(); }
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
  const calls = [];
  const original = globalThis.fetch;
  globalThis.window = new EventTarget();
  t.after(() => { delete globalThis.window; delete globalThis.document; globalThis.fetch = original; });
  globalThis.document = {getElementById:get, createElement:tag => Object.assign(new Element(),{tag}), createElementNS:()=>new Element()};
  const result = () => get("log").children.at(-1);
  // An account change drops the results kept in memory, so the next press reads again.
  const forget = () => get("account").dispatchEvent(new Event("change"));
  globalThis.fetch = async (path, options) => {
    calls.push([path,JSON.parse(options.body)]);
    return {ok:true, json:async () => ({success:true,data:{count:13}})};
  };
  await import("../workspace/desktop.js");
  await get("quick").children[1].onclick();
  assert.deepEqual(calls,[["/codex/amy-tool",{name:"amy_read",account:"sample",args:{}}]]);
  assert.match(result().text,/13/);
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
    const before = get("log").children.length;
    await get("quick").children[1].onclick();
    get("drafts").children[0].onclick();
    assert.ok(get("log").children.length > before);
    function otherAction(id) {
      get("recent").children[1].children[1].onclick();
      get(id).onclick();
    }
    otherAction("rename");
    assert.equal(get("recent").children[1].children[0].textContent,"Renamed");
    assert.equal(get("confirm").hidden,false);
    assert.match(get("log").text,/13/);
    otherAction("remove");
    assert.equal(get("recent").children.length,1);
    assert.equal(get("recent").children[0].children[0].textContent,"Current");
    assert.equal(get("confirm").hidden,false);
    assert.match(get("log").text,/13/);
    get("confirm").children.find(n=>n.textContent==="다른 지시").onclick();
  });
  const days = ["2026-01-01","2026-01-02"];
  const reports = [
    [3,{coverage:{requested_dates:days,covered_dates:days.slice(0,1),missing_dates:days.slice(1)},
      metrics:{spend:{value:1234.5,currency:"USD"},inquiries:{value:0},conversions:{value:null},conversion_rate:{value:0.125}}},
      ["2일 중 1일 수집","1,234.5 USD","0건","12.5%","미수집"]],
    [2,{period:{days:7},metrics:{new_inquiries:{value:3},tm_chats:{value:0},orders:{value:null},
      visitors:{value:2000,basis:"일별 합(상한)"},ad_spend:{value:42,currency:"USD"}}},
      ["신규 문의 3건","일별 합(상한)","2,000명","미확인"]],
    [4,{state:"부분 결과",stages:[{name:"유입",count:23},{name:"주문서",count:null,complete:false,reason:"조회 실패"}]},
      ["유입 23명","부분 결과","조회 실패","미확인"]],
  ];
  await t.test("quick selection follows the visible report, dashboard and restored results",async()=>{
    await import("../workspace/amy.js");
    const quick = get("quick").children;
    const check = index => assert.deepEqual(quick.map(b=>b.attributes.get("aria-current")),
      shortcuts.map((_,i)=>i===index ? "page" : "false"));
    get("analysisTab").onclick();
    check(-1);
    for (const index of [4,3,2]) {
      const data = reports.find(([i])=>i===index)[1];
      globalThis.fetch = async () => ({ok:true,json:async()=>({success:true,data})});
      await quick[index].onclick();
      assert.match(result().text,new RegExp(shortcuts[index][0]+" 조회함"));
      assert.equal(get("log").children.length,1);
      check(index);
    }
    get("analysisTab").onclick();
    check(-1);
    get("analysisTab").onclick();
    check(2);
    assert.match(result().text,/주간 요약 조회함/);
    assert.equal(get("chatTab").attributes.get("aria-pressed"),"true");
    get("fresh").dispatchEvent(new Event("click"));
    check(-1);
  });
  for (const success of [true,false]) {
    await t.test("restore "+(success ? "result" : "error")+" completed behind dashboard",async()=>{
      let finish;
      forget();
      globalThis.fetch = path => path === "/codex/amy-tool" ? new Promise(resolve=>{ finish = resolve; }) : Promise.resolve({ok:false});
      const request = get("quick").children[4].onclick();
      assert.match(result().text,/조회 중/);
      get("analysisTab").onclick();
      finish({ok:success,status:403,json:async()=>({success,data:reports[2][1]})});
      await request;
      assert.equal(get("amy").hidden,false);
      assert.equal(get("quick").children[4].attributes.get("aria-current"),"false");
      get("analysisTab").onclick();
      assert.doesNotMatch(result().text,/조회 중/);
      assert.match(result().text,success ? /유입 23명/ : /연결 계정/);
      assert.equal(get("quick").children[4].attributes.get("aria-current"),"page");
    });
  }
  for (const [index,data,expected] of reports) {
    await t.test(tools[index][1]+" shows one flat table and collapsed JSON",async()=>{
      data.extra = "<img onerror=alert(1)>";
      forget();
      globalThis.fetch = async () => ({ok:true,json:async()=>({success:true,data})});
      await get("quick").children[index].onclick();
      const walk = node => [node,...node.children.flatMap(walk)];
      const all = walk(result());
      assert.equal(all.filter(n=>n.tag==="table").length,1);
      const [steps,details] = all.filter(n=>n.tag==="details");
      assert.ok(details && !details.open && !steps.open);
      assert.match(details.children[0].text,new RegExp("자료 조회함 +"+tools[index][0]));
      assert.deepEqual(JSON.parse(details.children[1].textContent),data);
      const visible = all.filter(n=>n.tag!=="pre").map(n=>n.textContent).join(" ");
      assert.doesNotMatch(visible,/onerror|requested_dates|undefined|NaN/);
      for (const text of expected) assert.ok(visible.includes(text),text);
    });
  }
  await t.test("null metrics and unreadable inbox areas show their reason, never zero",async()=>{
    const show = async (index,data) => {
      forget();
      globalThis.fetch = async () => ({ok:true,json:async()=>({success:true,data})});
      await get("quick").children[index].onclick();
      return result().text;
    };
    const none = reason => ({value:null,reason});
    const weekly = await show(2,{period:{days:7},metrics:{new_inquiries:none("inquiry_total_missing"),tm_chats:none("source_missing"),
      orders:none("order_date_missing"),visitors:none("response_missing"),ad_spend:{...none("mixed_currency"),currency:null}}});
    for (const reason of ["문의 합계 없음","원본 없음","주문 날짜 없음","응답 없음","통화가 섞여 있음"]) assert.ok(weekly.includes(reason),reason);
    assert.doesNotMatch(weekly.replace(/amy_\S+|\{[\s\S]*\}|\d{4}-\S+/g,""),/(^|[^\d])0(건|명| )/);
    const inbox = await show(0,{inquiries:{state:"permission_denied",count:null},cases:{state:"ok",count:0,counts:{},items:[]}});
    assert.match(inbox,/문의 미확인 +· 접근 권한 없음/);
    assert.match(inbox,/대기 중인 업무가 없습니다/);
    assert.match(inbox,/다시 시도/);
  });
  function resultAreas(card) {
    const nodes = [card];
    for (const node of nodes) nodes.push(...node.children.filter(child => child instanceof Element));
    const answers = nodes.filter(node => node.className?.split(" ").includes("answer"));
    const raw = nodes.filter(node => node.tag === "pre");
    assert.equal(answers.length,1);
    assert.equal(raw.length,1);
    return [answers[0],raw[0]];
  }
  const checkCleared = card => {
    for (const area of resultAreas(card)) assert.doesNotMatch(area.text,/13/);
  };
  for (const [end, start] of [["2026-12-19","2026-12-13"],["2026-12-26","2026-12-20"]]) {
    await t.test("403 clears the previous inquiry count for week ending "+end, async t => {
      t.mock.timers.enable({apis:["Date"],now:Date.parse(end+"T18:00:00Z")});
      forget();
      const data = {inquiries:{state:"ok",count:13},cases:{state:"ok",count:0}};
      globalThis.fetch = async () => ({ok:true,json:async()=>({success:true,data})});
      await get("quick").children[0].onclick();
      const [answer,raw] = resultAreas(result());
      assert.match(answer.text,/문의 13건/);
      assert.equal(JSON.parse(raw.textContent).inquiries.count,13);
      forget();
      globalThis.fetch = async () => ({ok:false,status:403});
      await get("quick").children[0].onclick();
      assert.ok(result().text.includes(start+" — "+end));
      assert.match(result().text,/연결 계정/);
      assert.match(result().text,/다시 시도/);
      const failed = result();
      checkCleared(failed);
      // Either a stale displayed count or stale JSON must fail the same check.
      for (const [i,area] of resultAreas(failed).entries()) {
        const originalText = area.textContent;
        area.textContent = i === 0 ? "문의 13건" : raw.textContent;
        assert.throws(() => checkCleared(failed),assert.AssertionError);
        area.textContent = originalText;
      }
    });
  }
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
test("conversation scrolls alone while the composer keeps its place",async()=>{
  const css=await readFile("workspace/agent.css","utf8");
  assert.match(css,/#log \{[^}]*flex: 1;[^}]*min-height: 0;[^}]*overflow: hidden scroll/);
  assert.match(css,/#compose \{[^}]*flex: none/);
  assert.doesNotMatch(css,/#assistant \{[^}]*max-height/);
});

test("read phrases outrank draft verbs",()=>{
  for (const text of ["견적 보내기 이력 조회","자료 보내기 목록","답장 보내기 확인","견적 만들어 준 내역"]) {
    assert.equal(intent(text),undefined,text);
  }
  assert.equal(intent("광고 자료 보내기 이력 조회"),tools[3]);
});
