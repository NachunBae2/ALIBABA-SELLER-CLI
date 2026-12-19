import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import { createBridge } from "../lib/codex-bridge.mjs";

const require = createRequire(import.meta.url);
let chromium, browser;
try { ({ chromium } = require("playwright")); }
catch (error) { if (error.code !== "MODULE_NOT_FOUND") throw error; }
const executablePath = process.env.CHROMIUM_PATH ||
  [chromium?.executablePath(), "/usr/bin/chromium"].find(path => path && existsSync(path));
const skip = !chromium || !executablePath ? "Requires Playwright and Chromium" : false;
before(async () => { if (!skip) browser = await chromium.launch({ executablePath }); });
after(() => browser?.close());

const account = "Sample Store", caseId = "case_00000000000000a1";
const day = args => Array.from({ length: 7 }, (_, i) => new Date(Date.parse(args.start) + i * 86400000).toISOString().slice(0, 10));
const metric = (value, reason = null, extra = {}) => ({ value, reason, ...extra });
const data = {
  amy_morning_inbox: () => ({ inquiries: { state: "ok", count: 1, counts: { unanswered: 1 }, items: [{ inquiry_id: "900000000001",
    created_us_pacific: "2026-01-02T09:12-08:00", reply_status: "unanswered", read_status: "unread", next_action: "신규 문의 확인" }] },
    cases: { state: "configuration_missing", count: null } }),
  amy_read: () => ({ state: "ok", count: 1, counts: { waiting: 1 }, items: [{ case_id: caseId, status: "waiting", next_action: "정보 회신 대기" }] }),
  amy_weekly_brief: args => ({ period: { ...args, days: 7 }, metrics: { new_inquiries: metric(3), tm_chats: metric(0),
    orders: metric(null, "order_date_missing"), visitors: metric(20, null, { basis: "일별 합(상한)" }), ad_spend: metric(4, null, { currency: "USD" }) } }),
  amy_ads_review: args => ({ coverage: { requested_dates: day(args), covered_dates: day(args).slice(0, 6), missing_date_reasons: [{ date: args.end, reason: "after_server_range" }] },
    metrics: { spend: metric(4, null, { currency: "USD" }), inquiries: metric(2), conversions: metric(null, "unavailable"), conversion_rate: metric(null, "unavailable") } }),
  amy_sales_funnel: () => ({ state: "완료", stages: [{ name: "유입", count: 9 }, { name: "주문서", count: 2 }] }),
  amy_case_review: ({ case_id }) => ({ case_id, status: "open", deal_stage: "quote_draft", missing_fields: ["phone"], timeline: [] }),
};

async function open(t, { width = 1440, height = 900, colorScheme = "light", chats = [], tool } = {}) {
  const calls = [], errors = [], outside = [];
  const bridge = await createBridge({ root: "workspace", agent: {
    accountsFile: "test/fixtures/seller-accounts.json", amyAccount: account, launch: () => { throw Error("unused"); },
    amyTool: async (name, args) => {
      calls.push([name, args]);
      return await tool?.(name, calls.length) ?? { success: true, data: data[name](args) };
    },
  } });
  const context = await browser.newContext({ viewport: { width, height }, colorScheme });
  t.after(async () => { await context.close(); await bridge.close(); });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  page.on("pageerror", error => errors.push(String(error)));
  page.on("console", message => { if (/Content Security Policy/i.test(message.text())) errors.push(message.text()); });
  page.on("request", request => { if (!request.url().startsWith(bridge.origin)) outside.push(request.url()); });
  await page.addInitScript(saved => { localStorage.sellerChats ??= JSON.stringify(saved); }, chats);
  // Hold each chat response open so progress, stop and retry can be observed one at a time.
  await page.addInitScript(() => {
    const fetch = window.fetch;
    window.turns = [];
    window.stops = [];
    window.fetch = (path, options) => {
      if (path === "/codex/stop") { window.stops.push(JSON.parse(options.body)); return Promise.resolve(new Response("{}")); }
      if (path !== "/codex/turn") return fetch(path, options);
      window.turns.push(JSON.parse(options.body));
      return Promise.resolve(new Response(new ReadableStream({ start(controller) {
        window.emit = event => {
          controller.enqueue(new TextEncoder().encode(JSON.stringify(event) + "\n"));
          if (["done", "stopped", "error"].includes(event.type)) controller.close();
        };
      } })));
    };
  });
  await page.goto(bridge.url);
  await page.waitForSelector("#question:enabled");
  const emit = (...events) => page.evaluate(list => list.forEach(window.emit), events);
  const ask = async text => { await page.fill("#question", text); await page.press("#question", "Enter"); };
  const clean = async () => {
    assert.deepEqual({ errors, outside }, { errors: [], outside: [] });
    assert.equal(await page.locator("[style]").count(), 0);
  };
  return { page, calls, emit, ask, clean };
}

test("layout first screen becomes the conversation around one composer", { skip }, async t => {
  const { page, emit, ask, clean } = await open(t);
  assert.equal(await page.locator("h1").innerText(), "오늘은 어떤 일을 맡기시나요?");
  assert.equal(await page.locator("#results").isVisible(), false);
  assert.equal(await page.locator(".bar").isVisible(), false);
  assert.match(await page.locator("#tip").innerText(), /지금은 조회만 합니다.*바이어에게 보내거나 광고를 바꾸지 않습니다/);
  await page.click("#tipDone");
  const top = (await page.locator(".box").boundingBox()).y;
  await ask("샘플 일정 알려줘");
  await page.waitForSelector(".steps.run");
  assert.equal(await page.locator("h1").isVisible(), false);
  assert.equal(await page.locator("#title").innerText(), "샘플 일정 알려줘");
  assert.ok((await page.locator(".box").boundingBox()).y > top + 200);
  const tool = { type: "tool", id: "x", kind: "commandExecution", title: "sample list", status: "running" };
  await emit({ type: "running", id: "r" }, tool);
  await page.waitForSelector(".pn details");
  assert.match(await page.locator(".pn summary").innerText(), /명령 실행 중/);
  await emit({ ...tool, status: "failed", output: "timeout" });
  await page.waitForSelector(".pn .bad");
  assert.match(await page.locator(".pn summary").innerText(), /실패/);
  await emit({ type: "message", id: "a", text: "금요일 출고입니다." }, { type: "done" });
  await page.waitForSelector(".meta");
  assert.equal(await page.locator(".answer").innerText(), "금요일 출고입니다.");
  assert.equal(await page.locator(".steps").getAttribute("open"), null);
  await page.click("#fresh");
  assert.equal(await page.locator("h1").isVisible(), true);
  assert.equal(await page.locator(".result").count(), 1);
  await clean();
  await page.reload();
  await page.waitForSelector("#question:enabled");
  assert.equal(await page.locator("#tip").isVisible(), false);
});

test("layout sidebar runs the five reads and opens a case from the pending list", { skip }, async t => {
  const { page, calls, clean } = await open(t);
  assert.deepEqual(await page.locator("#quick button").allInnerTexts(), ["문의", "대기 업무", "주간 요약", "광고", "판매 흐름"]);
  const seen = [[0, "문의", /미답변.*설정 필요/s], [1, "대기 업무", /대기 업무 1건/], [2, "주간 요약", /미확인\s+주문 날짜 없음/],
    [3, "광고", /전환 미확인 · 받은 값이 없음.*미수집 · 집계 전/s], [4, "판매 흐름", /유입 9명 · 주문서 2명/]];
  for (const [index, name, expected] of seen) {
    await page.locator("#quick button").nth(index).click();
    await page.waitForFunction(name => document.querySelector(".steps summary")?.innerText.includes(name + " 조회함"), name);
    assert.equal(await page.locator(".tool-card").count(), 1);
    assert.equal(await page.locator("#title").innerText(), name);
    assert.equal(await page.locator("#quick [aria-current=page]").innerText(), name);
    assert.match(await page.locator(".answer").innerText(), expected);
  }
  assert.deepEqual(calls.map(([name]) => name), ["amy_morning_inbox", "amy_read", "amy_weekly_brief", "amy_ads_review", "amy_sales_funnel"]);
  await page.locator("#quick button").nth(1).click();
  await page.locator(".answer .link").click();
  await page.waitForFunction(() => document.querySelectorAll(".tool-card .answer").length === 2);
  assert.deepEqual(calls.at(-1), ["amy_case_review", { case_id: caseId }]);
  assert.match(await page.locator(".answer").last().innerText(), /견적 초안.*전화번호/s);
  await clean();
});

test("layout saved chats search, open and continue on the same thread", { skip }, async t => {
  const saved = ["재고 확인", "샘플 배송"].map((title, i) => ({ title, account, threadId: "thread-" + i,
    turns: [{ start: 1, end: 2, question: title, events: [{ type: "message", id: "a", text: title + " 답변" }] }] }));
  const { page, emit, ask, clean } = await open(t, { chats: [...saved, { ...saved[0], title: "다른 계정", account: "Other" }] });
  assert.deepEqual(await page.locator("#recent .row").allInnerTexts(), ["재고 확인", "샘플 배송"]);
  assert.equal(await page.locator(".result").count(), 2);
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.type("배송");
  assert.deepEqual(await page.locator("#recent .row").allInnerTexts(), ["샘플 배송"]);
  await page.locator("#recent .row button").first().click();
  assert.equal(await page.locator(".answer").innerText(), "샘플 배송 답변");
  await ask("이어서 알려줘");
  await page.waitForFunction(() => window.turns.length === 1);
  assert.equal(await page.evaluate(() => window.turns[0].threadId), "thread-1");
  await emit({ type: "message", id: "b", text: "이어진 답변" }, { type: "done" });
  await page.waitForFunction(() => document.querySelectorAll(".meta").length === 2);
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.sellerChats)[0].turns.map(turn => turn.question)), ["샘플 배송", "이어서 알려줘"]);
  await page.fill("#filter", "");
  await page.click("#threadMore");
  page.once("dialog", dialog => dialog.accept());
  await page.click("#remove");
  assert.deepEqual(await page.locator("#recent .row").allInnerTexts(), ["재고 확인"]);
  assert.equal(await page.locator("h1").isVisible(), true);
  await clean();
});

test("layout chat stops, then retries the same question", { skip }, async t => {
  const { page, emit, ask, clean } = await open(t);
  await ask("배송 방법 알려줘");
  await emit({ type: "running", id: "run-1" });
  await page.click("#stop:enabled");
  assert.deepEqual(await page.evaluate(() => window.stops), [{ id: "run-1" }]);
  await emit({ type: "stopped" });
  await page.waitForSelector(".retry");
  assert.match(await page.locator(".answer").innerText(), /중지됨/);
  await page.click(".retry");
  await page.waitForFunction(() => window.turns.length === 2);
  assert.equal(await page.locator(".retry").count(), 0);
  await emit({ type: "error" });
  await page.waitForSelector(".answer.error");
  await page.click(".retry");
  await page.waitForFunction(() => window.turns.length === 3);
  assert.deepEqual(await page.evaluate(() => window.turns.map(turn => turn.question)), Array(3).fill("배송 방법 알려줘"));
  await emit({ type: "message", id: "a", text: "항공편입니다." }, { type: "done" });
  await page.waitForSelector("#send:visible");
  assert.equal(await page.locator(".retry").count(), 0);
  await clean();
});

test("layout read stops and retries without losing the typed question", { skip }, async t => {
  let release;
  const { page, calls, clean } = await open(t, { tool: (name, call) => call === 1 ? new Promise(resolve => { release = resolve; })
    : call === 2 ? { success: false, reason: "permission_denied" } : undefined });
  await page.fill("#question", "이번 주 요약 보여줘");
  await page.press("#question", "Enter");
  await page.click(".halt");
  assert.match(await page.locator(".tool-card").innerText(), /조회 중지함.*받은 결과는 없습니다/s);
  release({ success: true, data: {} });
  await page.click(".retry");
  await page.waitForSelector(".answer.error");
  assert.match(await page.locator(".answer").innerText(), /접근 권한 없음/);
  await page.click(".retry");
  await page.waitForFunction(() => /신규 문의 3건/.test(document.querySelector(".answer")?.innerText));
  assert.equal(await page.locator(".user").innerText(), "이번 주 요약 보여줘");
  assert.equal(calls.length, 3);
  await clean();
});

test("layout held Enter never walks through approval steps", { skip }, async t => {
  const { page, clean } = await open(t);
  const title = () => page.locator("#confirm b").innerText();
  const hold = async () => { for (let i = 0; i < 5; i++) await page.keyboard.down("Enter"); await page.keyboard.up("Enter"); };
  await page.fill("#question", "견적 작성해줘");
  await hold();
  assert.equal(await title(), "견적 · 미리보기");
  await hold();
  assert.equal(await title(), "견적 · 승인 대기");
  await hold();
  assert.equal(await title(), "견적 · 최종 확인");
  await page.getByText("다른 지시", { exact: true }).focus();
  await hold();
  assert.equal(await page.locator("#confirm").isVisible(), false);
  assert.equal(await page.inputValue("#question"), "견적 작성해줘");
  assert.equal(await page.locator(".tool-card").count(), 1);
  await page.press("#question", "Enter");
  for (let i = 0; i < 2; i++) await page.keyboard.press("Enter");
  assert.equal(await title(), "견적 · 최종 확인");
  await page.keyboard.press("Enter");
  assert.match(await page.locator("#log").innerText(), /모의 완료/);
  await clean();
});

test("layout returns to finished reads from memory without asking again", { skip }, async t => {
  const { page, calls, clean } = await open(t);
  const go = async index => { await page.locator("#quick button").nth(index).click(); await page.waitForSelector(".tool-card .meta"); };
  await go(0);
  const inbox = await page.locator("#log").innerText();
  await go(3);
  await go(0);
  assert.equal(await page.locator("#log").innerText(), inbox);
  assert.equal(await page.locator("#title").innerText(), "문의");
  assert.equal(await page.locator("#quick [aria-current=page]").innerText(), "문의");
  await go(1);
  await page.click(".answer .link");
  await page.waitForFunction(() => document.querySelectorAll(".tool-card .meta").length === 2);
  await page.click("#fresh");
  await go(1);
  assert.equal(await page.locator(".tool-card").count(), 2);
  assert.equal(calls.length, 4);
  await page.getByRole("button", { name: "다시 조회" }).first().click();
  await page.waitForFunction(() => document.querySelectorAll(".tool-card .meta").length === 2 && !document.querySelector(".halt"));
  assert.equal(calls.length, 5);
  assert.match(await page.locator(".tool-card").first().innerText(), /대기 업무 조회함/);
  const stored = await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]));
  assert.doesNotMatch(stored, /900000000001|case_/);
  await page.reload();
  await page.waitForSelector("#question:enabled");
  await go(0);
  assert.equal(calls.length, 6);
  await page.evaluate(() => document.getElementById("account").dispatchEvent(new Event("change")));
  await go(0);
  assert.equal(calls.length, 7);
  await clean();
});

test("layout chat leaves a failed read's retry in place", { skip }, async t => {
  const { page, calls, emit, ask, clean } = await open(t, { tool: (name, call) => call === 1 ? { success: false, reason: "timeout" } : undefined });
  await page.locator("#quick button").nth(3).click();
  await page.waitForSelector(".tool-card .retry");
  await ask("배송 방법 알려줘");
  await emit({ type: "error" });
  await page.waitForSelector("article:not(.tool-card) .retry");
  await page.click("article:not(.tool-card) .retry");
  await page.waitForFunction(() => window.turns.length === 2);
  assert.equal(await page.locator("article:not(.tool-card) .retry").count(), 0);
  assert.equal(await page.locator(".tool-card .retry").count(), 1);
  await emit({ type: "message", id: "a", text: "항공편입니다." }, { type: "done" });
  await page.waitForSelector("#send:visible");
  await page.click(".tool-card .retry");
  await page.waitForFunction(() => /광고 조회함/.test(document.querySelector(".tool-card").innerText));
  assert.equal(calls.length, 2);
  assert.equal(await page.locator("article").first().getAttribute("class"), "tool-card");
  await clean();
});

test("layout show all unfolds recent work and focuses the first entry", { skip }, async t => {
  const chats = Array.from({ length: 10 }, (_, i) => ({ title: "작업 " + i, account, turns: [{ start: 1, question: "q", events: [] }] }));
  for (const width of [1440, 390]) {
    const { page, clean } = await open(t, { chats, width });
    if (width === 390) await page.click("#menu");
    await page.click("#recentFold");
    assert.equal(await page.locator("#recentBox").isVisible(), false);
    if (width === 390) await page.click("#closeMenu");
    await page.click("#allResults");
    assert.equal(await page.locator("#recent .row").count(), 10);
    assert.equal(await page.locator("#recentFold").getAttribute("aria-expanded"), "true");
    assert.equal(await page.evaluate(() => document.activeElement.textContent), "작업 0");
    assert.equal(await page.evaluate(() => document.activeElement.getClientRects().length), 1);
    await clean();
  }
});

test("layout 390 sidebar covers the screen and menus close with Escape", { skip }, async t => {
  const { page, clean } = await open(t, { width: 390, height: 844 });
  assert.equal(await page.locator("aside").isVisible(), false);
  await page.click("#menu");
  assert.deepEqual(await page.locator("aside").boundingBox(), { x: 0, y: 0, width: 390, height: 844 });
  assert.ok((await page.locator("#navInsights").boundingBox()).height >= 44);
  await page.locator("#quick button").nth(3).click();
  await page.waitForSelector(".tool-card .answer");
  assert.equal(await page.locator("aside").isVisible(), false);
  for (const id of ["plus", "options", "access"]) {
    await page.click("#" + id);
    const box = await page.locator(".menu:visible").boundingBox();
    assert.ok(box.x >= 0 && box.x + box.width <= 390 && box.y >= 0 && box.y + box.height <= 844, id);
    await page.keyboard.press("Escape");
    assert.equal(await page.locator(".menu:visible").count(), 0);
    assert.equal(await page.evaluate(() => document.activeElement.id), id);
  }
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  await clean();
});

test("layout collapses the sidebar and gives it back to the keyboard", { skip }, async t => {
  const { page, clean } = await open(t);
  await page.click("#collapse");
  assert.equal(await page.locator("aside").isVisible(), false);
  assert.equal(await page.evaluate(() => document.activeElement.id), "menu");
  await page.keyboard.press("Enter");
  assert.equal(await page.locator("aside").isVisible(), true);
  await clean();
});

test("layout follows the dark preference on every surface", { skip }, async t => {
  const { page, clean } = await open(t, { colorScheme: "dark" });
  const color = selector => page.locator(selector).first().evaluate(node => getComputedStyle(node).backgroundColor);
  assert.equal(await color("body"), "rgb(25, 25, 25)");
  assert.equal(await color("aside"), "rgb(31, 31, 31)");
  assert.equal(await color(".box"), "rgb(48, 48, 48)");
  await page.click("#options");
  assert.equal(await color("#models"), "rgb(48, 48, 48)");
  await page.locator("#modelList button").nth(1).click();
  assert.equal(await page.locator("#model").inputValue(), "gpt-5.4");
  assert.equal(await page.locator("#options").innerText(), "gpt-5.4");
  await page.click("#analysisTab");
  await page.waitForSelector("#amy .amy-state-card");
  assert.equal(await color("#amy"), "rgb(25, 25, 25)");
  await clean();
});

const pending = async page => {
  await page.locator("#quick button").nth(1).click();
  await page.waitForSelector(".tool-card .meta");
};
const otherId = "case_00000000000000b2";
function waiting(id, label) {
  return { success: true, data: { ...data.amy_read(), items: [{ case_id: id, status: "waiting", next_action: label }] } };
}

test("pending reads restore only the selected chat's list and detail", { skip }, async t => {
  const chats = ["작업 A", "작업 B"].map((title, i) => ({ title, account, threadId: "t-" + i,
    turns: [{ start: 1, end: 2, question: title, events: [] }] }));
  let id = caseId;
  const { page, calls, ask, clean } = await open(t, { chats, tool: name => {
    if (name === "amy_read") return waiting(id, "정보 회신 대기");
  } });
  for (const [title, key] of [["작업 A", caseId], ["작업 B", otherId]]) {
    id = key;
    await page.locator("#recent").getByText(title, { exact: true }).click();
    await ask("대기 업무");
    await page.locator(".answer .link").click();
    await page.waitForSelector(".tool-card:nth-last-child(1) .meta");
  }
  await page.locator("#recent").getByText("작업 A", { exact: true }).click();
  await pending(page);
  assert.deepEqual(await page.locator(".tool-card .answer").evaluateAll(nodes => nodes.map(n => n.innerText.match(/case_[a-f0-9]+/)[0])), [caseId, caseId]);
  assert.equal(calls.length, 4);
  await clean();
});

test("pending reads keep a failed refresh and replace it on retry", { skip }, async t => {
  const { page, calls, clean } = await open(t, { tool: (_, n) => n === 2 || n === 3 ? { success: false, reason: "query_failed" }
    : n === 1 ? waiting(caseId, "기존 업무") : waiting(otherId, "새 업무") });
  await pending(page);
  await page.click(".retry");
  await page.waitForSelector(".answer.error");
  assert.equal(calls.length, 2);
  await page.click("#fresh");
  await pending(page);
  assert.equal(calls.length, 3);
  assert.equal(await page.locator(".answer.error").count(), 1);
  assert.doesNotMatch(await page.locator("#log").textContent(), /기존 업무/);
  await page.click(".retry");
  await page.waitForSelector(".answer .link");
  await page.click("#fresh");
  await pending(page);
  assert.match(await page.locator("#log").innerText(), /새 업무/);
  assert.equal(calls.length, 4);
  await clean();
});

test("pending reads drop details outside the refreshed list", { skip }, async t => {
  const { page, clean } = await open(t, { tool: (name, n) => {
    if (name === "amy_read") return waiting(n === 1 ? caseId : otherId, "정보 회신 대기");
  } });
  await pending(page);
  await page.click(".answer .link");
  await page.waitForSelector(".tool-card:nth-child(2) .meta");
  await page.locator(".retry").first().click();
  await page.getByText(otherId, { exact: true }).waitFor();
  await page.click("#fresh");
  await pending(page);
  assert.equal(await page.locator(".tool-card").count(), 1);
  assert.equal(await page.locator(".answer .link").innerText(), otherId);
  await clean();
});

test("pending reads discard cached results on account change", { skip }, async t => {
  const { page, clean } = await open(t);
  await pending(page);
  await page.click(".answer .link");
  await page.waitForSelector(".tool-card:nth-child(2) .meta");
  await page.route("**/codex/amy-tool", route => {
    assert.equal(route.request().postDataJSON().account, "Other");
    return route.fulfill({ json: waiting(otherId, "다른 계정") });
  });
  await page.locator("#account").evaluate(select => {
    select.add(new Option("Other", "Other"));
    select.dispatchEvent(new Event("change"));
    // The demo bridge pins the original account. Simulate the new binding locally.
    select.value = "Other";
  });
  await pending(page);
  assert.equal(await page.locator(".answer .link").innerText(), otherId);
  assert.doesNotMatch(await page.locator("#log").textContent(), new RegExp(caseId));
  await clean();
});


test("pending reads do not restore a report from an earlier period", { skip }, async t => {
  const { page, calls, clean } = await open(t);
  await page.clock.setFixedTime(new Date("2026-01-10T12:00:00Z"));
  const weekly = page.locator("#quick button").nth(2);
  await weekly.click();
  await page.waitForSelector(".tool-card .meta");
  await pending(page);
  await page.clock.setFixedTime(new Date("2026-01-11T12:00:00Z"));
  await weekly.click();
  await page.waitForSelector(".tool-card .meta");
  assert.deepEqual(calls.filter(([name]) => name === "amy_weekly_brief").map(([, args]) => args.end),
    ["2026-01-10", "2026-01-11"]);
  await clean();
});

// Resolve each read explicitly, including late responses after a newer request.
async function controlReads(page) {
  await page.evaluate(() => {
    const fetch = window.fetch;
    window.readQueue = [];
    window.fetch = (path, options) => {
      if (path !== "/codex/amy-tool") return fetch(path, options);
      return new Promise((resolve, reject) => {
        const { name } = JSON.parse(options.body);
        window.readQueue.push({ name, finish: value => resolve(new Response(JSON.stringify(value))) });
        options.signal.addEventListener("abort", () => reject(options.signal.reason), { once: true });
      });
    };
  });
  return async (index, result) => {
    await page.evaluate(([i, value]) => window.readQueue[i].finish(value), [index, result]);
  };
}
const review = status => ({ success: true, data: { case_id: caseId, status, timeline: [] } });
const failedRead = { success: false, reason: "query_failed" };

test("pending reads retry in a new chat without inheriting the old detail", { skip }, async t => {
  const chats = [{ title: "작업 A", account, threadId: "t-a", turns: [{ start: 1, end: 2, question: "작업 A", events: [] }] }];
  const { page, emit, ask, clean } = await open(t, { chats });
  const finish = await controlReads(page);
  const recent = title => page.locator("#recent").getByText(title, { exact: true }).click();
  await recent("작업 A");
  await page.locator("#quick button").nth(1).click();
  await finish(0, waiting(caseId, "목록 A"));
  await page.click(".answer .link");
  await finish(1, review("상세 A"));
  await page.locator(".answer").filter({ hasText: "상세 A" }).waitFor();
  await ask("배송 방법 알려줘");
  await emit({ type: "message", id: "a", text: "항공편" }, { type: "done" });
  await page.waitForSelector("#question:enabled");
  await page.locator(".tool-card .retry").first().click();
  await finish(2, failedRead);
  await page.getByRole("button", { name: "다시 시도" }).click();
  await finish(3, waiting(otherId, "목록 B"));
  const log = page.locator("#log");
  await log.getByText("목록 B", { exact: true }).waitFor();
  assert.doesNotMatch(await log.innerText(), /목록 A|상세 A/);
  await recent("작업 A");
  await pending(page);
  assert.match(await log.innerText(), /목록 A[\s\S]*상세 A/);
  assert.doesNotMatch(await log.innerText(), /목록 B/);
  await recent("배송 방법 알려줘");
  await pending(page);
  assert.match(await log.innerText(), /목록 B/);
  assert.doesNotMatch(await log.innerText(), /목록 A|상세 A/);
  assert.equal(await page.evaluate(() => window.readQueue.length), 4);
  await clean();
});

for (const detail of [false, true]) {
  test("pending reads ignore a late first " + (detail ? "detail" : "list"), { skip }, async t => {
    const { page, ask, clean } = await open(t);
    const finish = await controlReads(page);
    await page.locator("#quick button").nth(1).click();
    await finish(0, waiting(caseId, "처음 목록"));
    await page.waitForSelector(".answer .link");
    const read = () => detail ? page.locator(".answer .link").first().click() : ask("대기 업무");
    const result = label => detail ? review(label) : waiting(caseId, label);
    await read();
    await read();
    assert.deepEqual(await page.evaluate(() => window.readQueue.slice(1).map(r => r.name)),
      Array(2).fill(detail ? "amy_case_review" : "amy_read"));
    await finish(2, result("최신 값"));
    await page.locator(".answer").filter({ hasText: "최신 값" }).waitFor();
    await finish(1, result("늦은 값"));
    await page.waitForSelector(".halt", { state: "detached" });
    const check = async () => {
      const text = await page.locator("#log").innerText();
      assert.match(text, /최신 값/);
      assert.doesNotMatch(text, detail ? /늦은 값/ : /늦은 값|처음 목록/);
    };
    await check();
    await pending(page);
    await check();
    await clean();
  });
}

test("pending reads reject a late detail from a replaced list", { skip }, async t => {
  const { page, ask, clean } = await open(t);
  const finish = await controlReads(page);
  await page.locator("#quick button").nth(1).click();
  await finish(0, waiting(caseId, "첫 목록"));
  await page.click(".answer .link");
  await ask("대기 업무");
  await finish(2, waiting(caseId, "교체 목록"));
  await page.locator(".answer").filter({ hasText: "교체 목록" }).waitFor();
  await finish(1, review("예전 상세"));
  await page.waitForSelector(".halt", { state: "detached" });
  assert.doesNotMatch(await page.locator("#log").innerText(), /예전 상세/);
  await pending(page);
  assert.equal(await page.locator(".tool-card").count(), 1);
  assert.match(await page.locator("#log").innerText(), /교체 목록/);
  await clean();
});

for (const stop of [false, true]) {
  test("pending reads automatically reload after " + (stop ? "stop" : "failure"), { skip }, async t => {
    const { page, clean } = await open(t);
    const finish = await controlReads(page);
    const go = () => page.locator("#quick button").nth(1).click();
    await go();
    await finish(0, waiting(caseId, "이전 목록"));
    await page.click(".answer .link");
    await finish(1, review("이전 상세"));
    await page.locator(".answer").filter({ hasText: "이전 상세" }).waitFor();
    await page.locator(".retry").first().click();
    if (stop) await page.click(".halt");
    else await finish(2, failedRead);
    await page.getByRole("button", { name: "다시 시도" }).waitFor();
    assert.match(await page.locator("#log").innerText(), stop ? /중지했습니다/ : /조회하지 못했습니다/);
    await page.click("#fresh");
    await go();
    assert.equal(await page.evaluate(() => window.readQueue.length), 4);
    assert.equal(await page.locator(".tool-card .answer").count(), 0);
    await finish(3, waiting(otherId, "최신 목록"));
    await page.waitForSelector(".answer .link");
    assert.match(await page.locator("#log").innerText(), /최신 목록/);
    assert.doesNotMatch(await page.locator("#log").innerText(), /이전 목록|이전 상세/);
    await pending(page);
    assert.equal(await page.evaluate(() => window.readQueue.length), 4);
    await clean();
  });
}

for (const late of [false, true]) {
  test("card isolation: new chat after " + (late ? "pending" : "finished") + " detail", { skip }, async t => {
    const chats = [{ title: "작업 A", account, threadId: "t-a", turns: [{ start: 1, end: 2, question: "작업 A", events: [] }] }];
    const { page, ask, emit, clean } = await open(t, { chats });
    const finish = await controlReads(page);
    const recent = title => page.locator("#recent").getByText(title, { exact: true }).click();
    const log = page.locator("#log");
    await recent("작업 A");
    await page.locator("#quick button").nth(1).click();
    await finish(0, waiting(caseId, "목록 A"));
    await page.click(".answer .link");
    if (!late) {
      await finish(1, review("상세 A"));
      await log.locator(".answer").filter({ hasText: "상세 A" }).waitFor();
    }
    await ask("배송 방법 알려줘");
    const cards = () => log.locator("article.tool-card").count();
    const initial = await cards();
    if (late) await finish(1, review("상세 A"));
    await emit({ type: "message", id: "a", text: "항공편" }, { type: "done" });
    await page.waitForSelector("#question:enabled");
    const after = await cards();
    assert.match(await log.innerText(), /배송 방법 알려줘[\s\S]*항공편/);
    await recent("작업 A");
    await recent("배송 방법 알려줘");
    assert.match(await log.innerText(), /배송 방법 알려줘[\s\S]*항공편/);
    assert.deepEqual([initial, after, await cards()], [0, 0, 0]);
    assert.equal(await page.evaluate(() => window.readQueue.length), 2);
    await clean();
  });

  test("card isolation: switch accounts with " + (late ? "pending" : "finished") + " detail", { skip }, async t => {
    const { page, ask, clean } = await open(t);
    const finish = await controlReads(page);
    const load = () => page.locator("#quick button").nth(1).click();
    const log = page.locator("#log");
    await load();
    await finish(0, waiting(caseId, "목록 A"));
    await page.click(".answer .link");
    if (!late) {
      await finish(1, review("상세 A"));
      await log.locator(".answer").filter({ hasText: "상세 A" }).waitFor();
    }
    // Keep another read active so cancelling it cannot cancel the delayed X.
    if (late) {
      await ask("케이스 검토 " + otherId);
      assert.equal(await page.evaluate(() => window.readQueue.length), 3);
    }
    // The bridge binds one account for the page lifetime. Check the change
    // event before restarting with the second synthetic account.
    await page.locator("#account").evaluate(select => {
      select.add(new Option("Other", "Other"));
      select.value = "Other";
      select.dispatchEvent(new Event("change"));
    });
    assert.equal(await log.locator(".tool-card").count(), 0);
    if (late) await finish(1, review("상세 A"));
    assert.equal(await log.locator(".tool-card").count(), 0);
    await page.route("**/codex/status", route => route.fulfill({
      json: { accounts: [account, "Other"], account: "Other" },
    }));
    const requests = [];
    await page.route("**/codex/amy-tool", route => {
      const { account: store, name } = route.request().postDataJSON();
      requests.push([store, name]);
      return route.fulfill({ json: name === "amy_read" ? waiting(caseId, "목록 B") : review("상세 B") });
    });
    await page.reload();
    await page.waitForSelector("#question:enabled");
    await page.click("#fresh");
    await load();
    await page.click(".answer .link");
    await log.locator(".answer").filter({ hasText: "상세 B" }).waitFor();
    for (const revisit of [false, true]) {
      if (revisit) {
        await pending(page);
      }
      assert.doesNotMatch(await log.innerText(), /목록 A|상세 A/);
      assert.match(await log.innerText(), /목록 B[\s\S]*상세 B/);
    }
    assert.deepEqual(requests, [["Other", "amy_read"], ["Other", "amy_case_review"]]);
    await clean();
  });
}

test("card isolation: latest detail during list refresh", { skip }, async t => {
  const { page, ask, clean } = await open(t);
  const finish = await controlReads(page);
  const log = page.locator("#log");
  await page.locator("#quick button").nth(1).click();
  await finish(0, waiting(caseId, "목록 A"));
  await page.click(".answer .link");
  await finish(1, review("이전 상세"));
  await log.locator(".answer").filter({ hasText: "이전 상세" }).waitFor();
  await log.locator(".retry").first().click();
  await ask("케이스 검토 " + caseId);
  await finish(3, review("최신 상세"));
  await log.locator(".answer").filter({ hasText: "최신 상세" }).waitFor();
  await finish(2, waiting(caseId, "새 목록"));
  await log.getByText("새 목록", { exact: true }).waitFor();
  const details = () => log.locator(".answer").filter({ hasText: "상세" }).allInnerTexts();
  const initial = await details();
  await page.click("#fresh");
  await pending(page);
  const restored = await details();
  assert.deepEqual(await page.evaluate(() => window.readQueue.map(r => r.name)),
    ["amy_read", "amy_case_review", "amy_read", "amy_case_review"]);
  for (const values of [initial, restored]) {
    assert.equal(values.length, 1, JSON.stringify(values));
    assert.match(values[0], /최신 상세/);
    assert.doesNotMatch(values[0], /이전 상세/);
  }
  await clean();
});

for (const outcome of ["failure", "stop", "exclusion"]) {
  test("pending refresh: " + outcome, { skip }, async t => {
    const { page, ask, clean } = await open(t);
    const finish = await controlReads(page);
    const log = page.locator("#log");
    const answers = log.locator(".answer");
    await page.locator("#quick button").nth(1).click();
    await finish(0, waiting(caseId, "기존 목록"));
    await page.click(".answer .link");
    await finish(1, review("이전 상세"));
    await answers.filter({ hasText: "이전 상세" }).waitFor();
    await log.locator(".retry").first().click();
    await log.locator(".halt").waitFor();
    await ask("케이스 검토 " + caseId);
    await finish(3, review("최신 상세"));
    await answers.filter({ hasText: "최신 상세" }).waitFor();

    const excluded = outcome === "exclusion";
    if (!excluded) {
      if (outcome === "stop") await log.locator(".halt").click();
      else await finish(2, failedRead);
      await log.getByRole("button", { name: "다시 시도" }).click();
      await log.locator(".halt").waitFor();
      assert.doesNotMatch(await log.innerText(), /기존 목록|이전 상세/);
    }
    const id = excluded ? otherId : caseId;
    await finish(excluded ? 2 : 4, waiting(id, "새 목록"));
    const observe = async () => {
      await log.getByText("새 목록", { exact: true }).waitFor();
      assert.equal(await log.locator(".answer .link").innerText(), id);
      assert.doesNotMatch(await log.innerText(), /기존 목록|조회 실패|조회 중지함/);
      return {
        latest: await answers.filter({ hasText: "최신 상세" }).count(),
        old: await answers.filter({ hasText: "이전 상세" }).count(),
        details: await answers.filter({ hasText: "진행 내역" }).count(),
      };
    };
    const immediate = await observe();
    await page.click("#fresh");
    await pending(page);
    const restored = await observe();
    const expected = { latest: excluded ? 0 : 1, old: 0, details: excluded ? 0 : 1 };
    const sequence = ["amy_read", "amy_case_review", "amy_read", "amy_case_review"];
    if (!excluded) sequence.push("amy_read");
    assert.deepEqual(await page.evaluate(() => window.readQueue.map(r => r.name)), sequence);
    assert.deepEqual({ immediate, restored }, { immediate: expected, restored: expected });
    await clean();
  });
}

for (const scenario of ["failure", "stop", "repeated failure", "late failure", "late stop", "pending detail", "failed detail"]) {
  test("retry details: " + scenario, { skip }, async t => {
    const { page, ask, clean } = await open(t);
    const finish = await controlReads(page);
    const log = page.locator("#log");
    const answers = log.locator(".answer");
    const retry = log.getByRole("button", { name: "다시 시도" }).first();
    const late = scenario.startsWith("late");
    const missing = scenario.endsWith("detail");
    const read = () => ask("케이스 검토 " + caseId);
    const show = async (index, label) => {
      await finish(index, review(label));
      await answers.filter({ hasText: label }).waitFor();
    };
    await page.locator("#quick button").nth(1).click();
    await finish(0, waiting(caseId, "기존 목록"));
    await log.locator(".retry").click();
    await read();
    await page.waitForFunction(() => window.readQueue.length === 3);
    if (!late) await show(2, "상세 v1");
    if (scenario.endsWith("stop")) await log.locator(".halt").first().click();
    else await finish(1, failedRead);
    await retry.waitFor();
    if (!late) await read();
    if (scenario === "failed detail") {
      await finish(3, failedRead);
      await log.locator(".answer.error").nth(1).waitFor();
    } else if (scenario === "pending detail") {
      await log.locator(".halt").waitFor();
    } else {
      await show(late ? 2 : 3, "상세 v2");
    }
    let index = late ? 3 : 4;
    await retry.click();
    if (scenario === "repeated failure") {
      await finish(index++, failedRead);
      await retry.click();
    }
    await finish(index, waiting(caseId, "최종 목록"));
    if (scenario === "pending detail") await finish(3, review("상세 v2"));
    const observe = async () => {
      await log.getByText("최종 목록", { exact: true }).waitFor();
      assert.doesNotMatch(await log.innerText(), /기존 목록|조회 실패|조회 중지함/);
      return {
        v1: await answers.filter({ hasText: "상세 v1" }).count(),
        v2: await answers.filter({ hasText: "상세 v2" }).count(),
      };
    };
    const immediate = await observe();
    await page.click("#fresh");
    await pending(page);
    const restored = await observe();
    assert.equal(await page.evaluate(() => window.readQueue.length), index + 1);
    const expected = { v1: 0, v2: missing ? 0 : 1 };
    assert.deepEqual({ immediate, restored }, { immediate: expected, restored: expected });
    await clean();
  });
}
