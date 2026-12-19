import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("layout CSS keeps one view at a time and removes duplicate composer focus", async () => {
  const agent = await readFile("workspace/agent.css", "utf8");
  const desktop = await readFile("workspace/desktop.css", "utf8");
  const narrow = agent.slice(agent.indexOf("@media (max-width: 767px)"));
  assert.match(agent, /#amy:not\(\[hidden\]\) ~ #assistant \{ display: none; \}/);
  assert.match(narrow, /#closeMenu \{[^}]*width: 40px; height: 40px/);
  assert.match(narrow, /\.row:not\(\.search\) \{ height: 44px; \}/);
  assert.match(agent, /:where\(button, a, input, select, summary\):focus-visible/);
  assert.doesNotMatch(agent, /:where\([^)]*textarea[^)]*\):focus-visible/);
  assert.match(agent, /\.answer table \{[^}]*width: 100%/);
  for (const css of [agent, desktop]) assert.doesNotMatch(css, /url\(|@import|@font-face/);
});

test("review source keeps drawer/accessibility contracts without inline styles", async () => {
  const agent = await readFile("workspace/agent.js", "utf8");
  const desktop = await readFile("workspace/desktop.js", "utf8");
  const amy = await readFile("workspace/amy.js", "utf8");
  assert.equal((agent.match(/key === 'Escape'/g) || []).length, 1);
  assert.match(agent, /mainEl\?\.setAttribute\?\.\('inert', ''\)/);
  assert.match(agent, /closeMenu\?\.focus\?\.\(\)/);
  assert.match(agent, /part\.textContent = String\(source \?\? ''\)/);
  assert.match(desktop, /next\.focus\?\.\(\)/);
  assert.match(desktop, /window\.openView\?\.\(label\)/);
  for (const source of [agent, desktop]) assert.doesNotMatch(source, /cssText|setAttribute\(.style./);
  assert.match(desktop, /window\.closeDrawer\?\.\(\)/);
  assert.doesNotMatch(amy, /style\.cssText/);
  assert.match(amy, /route-card/);
  assert.match(amy, /role="alert"|alert:true/);
  assert.match(amy, /root\.setAttribute\("aria-busy","false"\)/);
  assert.match(amy, /homeLabel/);
});

test("desktop approval keeps focus, handles cmd+enter, and results open the conversation view", async () => {
  class Element {
    value = "";
    attributes = new Map();
    children = [];
    hidden = false;
    isConnected = true;
    focusCount = 0;
    add() {}
    setAttribute(key, value) { this.attributes.set(key, value); }
    append(...nodes) { this.children.push(...nodes); }
    replaceChildren(...nodes) { this.children = nodes; }
    after() {}
    remove() { this.isConnected = false; }
    listeners = new Map();
    addEventListener(name, handler) { this.listeners.set(name, handler); }
    dispatchEvent() {}
    querySelectorAll() { return []; }
    focus() { this.focusCount++; }
    click() { (this.onclick || this.listeners.get("click"))?.(); }
    get text() { return [this.textContent, ...this.children.map(child => child.text)].join(" "); }
  }
  const nodes = new Map();
  const get = id => {
    if (!nodes.has(id)) nodes.set(id, new Element());
    return nodes.get(id);
  };
  get("account").value = "sample";
  get("amy").hidden = get("confirm").hidden = true;
  get("question").form = new Element();
  const window = new EventTarget();
  window.views = [];
  window.started = 0;
  window.closed = 0;
  window.openView = view => window.views.push(view);
  window.startView = () => { window.started++; };
  window.closeDrawer = () => { window.closed++; };
  const original = { document: globalThis.document, window: globalThis.window, fetch: globalThis.fetch };
  globalThis.window = window;
  globalThis.document = { getElementById: get, createElement: () => new Element(), createElementNS: () => new Element() };
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ success: true, data: { count: 13 } }) });
  try {
    await import("../workspace/desktop.js?review-fixes");
    get("drafts").children[0].onclick();
    let primary = get("confirm").children.find(node => node.className === "primary");
    assert.equal(primary.textContent, "승인 요청");
    assert.ok(primary.focusCount >= 1);
    primary.onclick();
    primary = get("confirm").children.find(node => node.className === "primary");
    assert.equal(primary.textContent, "최종 확인");
    assert.ok(primary.focusCount >= 1);
    primary.onclick();
    primary = get("confirm").children.find(node => node.className === "primary");
    assert.equal(primary.textContent, "보내기 ⌘⏎");
    assert.ok(primary.focusCount >= 1);
    const event = { metaKey: true, key: "Enter", repeat: false, prevented: false, preventDefault() { this.prevented = true; } };
    get("confirm").onkeydown(event);
    assert.equal(event.prevented, true);
    assert.equal(get("confirm").hidden, true);
    assert.match(get("log").text, /모의 완료/);
    await get("quick").children[0].onclick();
    assert.ok(window.views.includes("문의"));
    assert.equal(window.started, 1);
    assert.ok(window.closed >= 1);
    const closedBefore = window.closed;
    get("chatTab").click();
    get("navInsights").click();
    assert.ok(window.closed >= closedBefore + 2);
  } finally {
    globalThis.document = original.document;
    globalThis.window = original.window;
    globalThis.fetch = original.fetch;
  }
});
