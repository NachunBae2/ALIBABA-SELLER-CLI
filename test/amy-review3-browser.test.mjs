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
  if (options.init) await page.addInitScript(options.init);
  await page.route("**/*", route => {
    const url = route.request().url();
    if (!url.startsWith(base)) return route.abort();
    if (options.route && options.route(url, route, page)) return;
    return route.continue();
  });
  try {
    await page.goto(server.url);
    await fn(page);
  } finally {
    await context.close();
    server.proc.kill("SIGKILL");
  }
}

async function drawerState(page) {
  return page.evaluate(() => {
    const aside = document.querySelector("aside");
    const close = document.querySelector("#closeMenu");
    const style = getComputedStyle(close);
    return {
      hidden: document.querySelector("#shade").hidden,
      inert: document.querySelector("main").hasAttribute("inert"),
      role: aside.getAttribute("role"),
      modal: aside.getAttribute("aria-modal"),
      closeVisible: style.display !== "none" && close.getClientRects().length > 0,
      active: document.activeElement?.id || document.activeElement?.tagName,
      inAside: Boolean(document.activeElement?.closest("aside"))
    };
  });
}

test("review3 resizing above drawer width clears inert and dialog state", { skip }, async () => {
  await withDemo({ width: 820, height: 1000 }, async page => {
    await page.waitForSelector("#question:enabled");
    await page.click("#menu");
    assert.equal((await drawerState(page)).inert, true);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForTimeout(300);
    const state = await drawerState(page);
    assert.equal(state.hidden, true);
    assert.equal(state.inert, false);
    assert.equal(state.role, null);
    assert.equal(state.modal, null);
  });
});

test("review3 selecting current thread closes insights and returns to chat", { skip }, async () => {
  const init = () => {
    localStorage.sellerChats = JSON.stringify([{ title: "최근 대화", account: "Demo", turns: [] }]);
  };
  await withDemo({ width: 390, height: 844 }, async page => {
    await page.waitForSelector("#question:enabled");
    await page.click("#menu");
    await page.locator("#recent .row button").first().click();
    await page.locator('.mobile-nav button[data-mobile-view="insights"]').click();
    await page.waitForSelector("#amy .sheet");
    await page.click("#menu");
    await page.locator("#recent .row.active button").first().click();
    const state = await page.evaluate(() => ({
      view: document.body.dataset.mobileView,
      amyHidden: document.querySelector("#amy").hidden,
      assistant: getComputedStyle(document.querySelector("#assistant")).display,
      shadeHidden: document.querySelector("#shade").hidden
    }));
    assert.deepEqual(state, { view: "amy", amyHidden: true, assistant: "flex", shadeHidden: true });
  }, { init });
});

test("review3 820 drawer shows close button, moves focus there, and traps Tab", { skip }, async () => {
  await withDemo({ width: 820, height: 1000 }, async page => {
    await page.waitForSelector("#question:enabled");
    await page.click("#menu");
    const opened = await drawerState(page);
    assert.equal(opened.closeVisible, true);
    assert.equal(opened.active, "closeMenu");
    assert.equal(opened.inAside, true);
    for (let i = 0; i < 40; i++) {
      await page.keyboard.press("Tab");
      assert.equal(await page.evaluate(() => Boolean(document.activeElement?.closest("aside"))), true, "Tab escaped drawer at " + i);
    }
  });
});

test("review3 insights initial and failed analysis states use state cards", { skip }, async () => {
  for (const state of ["new", "failed"]) {
    await withDemo({ width: 1440, height: 900 }, async page => {
      await page.waitForSelector("#question:enabled");
      await page.click("#analysisTab");
      await page.waitForSelector("#amy .amy-state-card");
      const stateCard = await page.evaluate(() => {
        const card = document.querySelector("#amy .amy-state-card");
        return {
          icon: card.querySelector(".amy-state-icon")?.innerText,
          title: card.querySelector("h3")?.innerText,
          description: card.querySelector("small")?.innerText,
          primary: card.querySelector(".primary")?.innerText,
          role: card.getAttribute("role"),
          analyzeCount: [...document.querySelectorAll("#amy button")].filter(button => button.innerText.trim() === "분석 실행").length
        };
      });
      assert.ok(stateCard.icon && stateCard.title && stateCard.description && stateCard.primary);
      assert.equal(stateCard.role, state === "failed" ? "alert" : null);
      if (state === "new") assert.equal(stateCard.analyzeCount, 1);
    }, {
      route(url, route) {
        if (!url.includes("/codex/analysis")) return false;
        const body = route.request().postDataJSON();
        route.fulfill({ json: body.customer ? { confirmed: false, state } : { customers: ["Demo"] } });
        return true;
      }
    });
  }
});
