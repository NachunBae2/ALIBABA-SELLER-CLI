import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { existsSync } from "node:fs";

const require = createRequire(import.meta.url);
let chromium, browser;
try { ({ chromium } = require("playwright")); }
catch (error) { if (error.code !== "MODULE_NOT_FOUND") throw error; }
const executablePath = process.env.CHROMIUM_PATH ||
  [chromium?.executablePath(), "/usr/bin/chromium"].find(path => path && existsSync(path));
const skip = !chromium || !executablePath ? "Requires Playwright and Chromium" : false;
before(async () => { if (!skip) browser = await chromium.launch({ executablePath }); });
after(() => browser?.close());

function start(args) {
  const proc = spawn(process.execPath, args, { cwd: process.cwd() });
  return new Promise((resolve, reject) => {
    let output = "";
    proc.stdout.on("data", chunk => {
      output += chunk;
      const line = output.split("\n").find(value => value.startsWith("http"));
      if (line) resolve({ proc, url: line.trim() });
    });
    proc.on("exit", code => reject(Error("server exit " + code)));
  });
}

async function withDemo(viewport, fn, options = {}) {
  const server = await start(options.args || ["scripts/amy-demo.mjs"]);
  const context = await browser.newContext({ viewport, reducedMotion: "reduce" });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  const base = server.url.split("#")[0];
  const consoleErrors = [];
  page.on("console", message => { if (message.type() === "error") consoleErrors.push(message.text()); });
  if (options.init) await page.addInitScript(options.init);
  await page.route("**/*", route => {
    const url = route.request().url();
    if (!url.startsWith(base)) return route.abort();
    if (options.route && options.route(url, route, page)) return;
    return route.continue();
  });
  try {
    await page.goto(server.url);
    await fn(page, consoleErrors);
  } finally {
    await context.close();
    server.proc.kill("SIGKILL");
  }
}

test("review 820 keeps sidebar and conversation side by side", { skip }, async () => {
  await withDemo({ width: 820, height: 1180 }, async page => {
    await page.waitForSelector("#question:enabled");
    const layout = await page.evaluate(() => {
      const side = document.querySelector("aside").getBoundingClientRect();
      const assistant = document.querySelector("#assistant").getBoundingClientRect();
      return {
        assistantDisplay: getComputedStyle(document.querySelector("#assistant")).display,
        overlap: Math.max(0, Math.min(side.right, assistant.right) - Math.max(side.left, assistant.left)),
        docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth
      };
    });
    assert.equal(layout.assistantDisplay, "flex");
    assert.equal(layout.overlap, 0);
    assert.equal(layout.docOverflow, 0);
    await page.click("#analysisTab");
    await page.waitForSelector("#amy .sheet");
    const insights = await page.evaluate(() => ({
      amy: getComputedStyle(document.querySelector("#amy")).display,
      assistant: getComputedStyle(document.querySelector("#assistant")).display
    }));
    assert.deepEqual(insights, { amy: "block", assistant: "none" });
  });
});

test("review 390 drawer manages focus, background inert, Escape and recent threads", { skip }, async () => {
  const init = () => {
    localStorage.sellerChats = JSON.stringify([{ title: "최근 대화", account: "Demo", turns: [] }]);
  };
  await withDemo({ width: 390, height: 844 }, async (page, consoleErrors) => {
    await page.waitForSelector("#question:enabled");
    assert.deepEqual(consoleErrors.filter(text => /Content Security Policy/i.test(text)), []);
    await page.click("#menu");
    const opened = await page.evaluate(() => ({
      hidden: document.querySelector("#shade").hidden,
      active: document.activeElement?.id,
      role: document.querySelector("aside").getAttribute("role"),
      modal: document.querySelector("aside").getAttribute("aria-modal"),
      inert: document.querySelector("main").hasAttribute("inert"),
      close: Math.round(document.querySelector("#closeMenu").getBoundingClientRect().width)
    }));
    assert.deepEqual(opened, { hidden: false, active: "closeMenu", role: "dialog", modal: "true", inert: true, close: 40 });
    await page.keyboard.press("Escape");
    const closed = await page.evaluate(() => ({
      hidden: document.querySelector("#shade").hidden,
      active: document.activeElement?.id,
      role: document.querySelector("aside").getAttribute("role"),
      inert: document.querySelector("main").hasAttribute("inert")
    }));
    assert.deepEqual(closed, { hidden: true, active: "menu", role: null, inert: false });
    await page.click("#menu");
    await page.locator("#quick button").first().click();
    assert.equal(await page.evaluate(() => document.querySelector("#shade").hidden), true);
    assert.equal(await page.locator("#title").innerText(), "문의");
    await page.click("#menu");
    await page.locator("#recent .row button").first().click();
    const selected = await page.evaluate(() => ({
      view: document.querySelector("#title").innerText,
      hidden: document.querySelector("#shade").hidden,
      inert: document.querySelector("main").hasAttribute("inert"),
      assistant: getComputedStyle(document.querySelector("#assistant")).display
    }));
    assert.deepEqual(selected, { view: "최근 대화", hidden: true, inert: false, assistant: "flex" });
    assert.equal(await page.evaluate(() => document.querySelectorAll("[style]").length), 0);
    assert.deepEqual(consoleErrors.filter(text => /Content Security Policy/i.test(text)), []);
  }, { init });
});

test("review 390 approval keeps focus, cmd+enter completes, and results open in the conversation", { skip }, async () => {
  await withDemo({ width: 390, height: 844 }, async page => {
    await page.waitForSelector("#question:enabled");
    await page.click("#plus");
    await page.locator("#drafts button").first().click();
    assert.equal(await page.evaluate(() => document.activeElement?.textContent?.trim()), "승인 요청");
    await page.locator("#confirm .primary").click();
    assert.equal(await page.evaluate(() => document.activeElement?.textContent?.trim()), "최종 확인");
    await page.locator("#confirm .primary").click();
    assert.equal(await page.evaluate(() => document.activeElement?.textContent?.trim()), "보내기 ⌘⏎");
    await page.keyboard.press("Meta+Enter");
    await page.waitForFunction(() => document.querySelector("#confirm").hidden);
    assert.match(await page.locator("#log").innerText(), /모의 완료/);
    await page.click("#menu");
    await page.locator("#quick button").first().click();
    await page.waitForSelector(".tool-card .answer");
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector("#log")).display), "block");
    assert.equal(await page.evaluate(() => document.querySelectorAll("[style]").length), 0);
  }, { args: ["scripts/amy-e2e.mjs"] });
});

test("review insights states clear busy and render alert card with current path", { skip }, async () => {
  async function runCase(routes, check) {
    const server = await start(["scripts/amy-demo.mjs"]);
    const base = server.url.split("#")[0];
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    const pageErrors = [];
    page.on("pageerror", error => pageErrors.push(String(error)));
    await page.route("**/*", route => {
      const url = route.request().url();
      if (!url.startsWith(base)) return route.abort();
      if (routes.status && url.includes("/codex/status")) return route.fulfill({ json: { accounts: [], account: "" } });
      if (routes.error && url.includes("/codex/analysis")) return route.fulfill({ status: 500, body: "down" });
      return route.continue();
    });
    try {
      await page.goto(server.url);
      await page.waitForSelector("#analysisTab");
      await page.click("#analysisTab");
      await page.waitForSelector("#amy .amy-state-card");
      await check(page, pageErrors);
    } finally {
      await context.close();
      server.proc.kill("SIGKILL");
    }
  }
  await runCase({ status: true }, async (page, pageErrors) => {
    const empty = await page.evaluate(() => {
      const card = document.querySelector("#amy .amy-state-card");
      return {
        busy: document.querySelector("#amy").getAttribute("aria-busy"),
        icon: card.querySelector(".amy-state-icon")?.innerText,
        title: card.querySelector("h3")?.innerText,
        description: card.querySelector("small")?.innerText,
        primary: card.querySelector(".primary")?.innerText,
        role: card.getAttribute("role")
      };
    });
    assert.equal(empty.busy, "false");
    assert.equal(empty.title, "계정을 먼저 고르세요");
    assert.ok(empty.icon && empty.description && empty.primary);
    assert.equal(empty.role, null);
    await page.click("#amy .primary");
    assert.deepEqual(pageErrors, []);
  });
  await runCase({ error: true }, async page => {
    const error = await page.evaluate(() => {
      const card = document.querySelector("#amy .amy-state-card");
      return {
        busy: document.querySelector("#amy").getAttribute("aria-busy"),
        role: card.getAttribute("role"),
        title: card.querySelector("h3")?.innerText,
        description: card.querySelector("small")?.innerText,
        primary: card.querySelector(".primary")?.innerText,
        home: document.querySelector("#home").innerText
      };
    });
    assert.equal(error.busy, "false");
    assert.equal(error.role, "alert");
    assert.ok(error.title && error.description && error.primary);
    assert.equal(error.home, "인사이트");
    await page.click("#analysisTab");
    assert.equal(await page.locator("#home").textContent(), "대화");
  });
});
