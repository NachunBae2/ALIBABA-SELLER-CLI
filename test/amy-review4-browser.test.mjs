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

async function withDemo(viewport, fn) {
  const server = await start(["scripts/amy-demo.mjs"]);
  const context = await browser.newContext({ viewport, reducedMotion: "reduce" });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  const base = server.url.split("#")[0];
  await page.route("**/*", route => route.request().url().startsWith(base) ? route.continue() : route.abort());
  try {
    await page.goto(server.url);
    await page.waitForSelector("#question:enabled");
    await fn(page);
  } finally {
    await context.close();
    server.proc.kill("SIGKILL");
  }
}

function overlapReport() {
  let overlapRows = 0;
  let example = "";
  const rows = [...document.querySelectorAll("#amy .screen-row")];
  for (const row of rows) {
    const leaf = [...row.querySelectorAll("*")]
      .filter(element => [...element.childNodes].some(node => node.nodeType === 3 && node.textContent.trim()))
      .map(element => {
        const range = document.createRange();
        range.selectNodeContents(element);
        return [element, [...range.getClientRects()]];
      });
    let bad = false;
    for (let i = 0; i < leaf.length; i++) {
      for (let j = i + 1; j < leaf.length; j++) {
        if (leaf[i][0].contains(leaf[j][0]) || leaf[j][0].contains(leaf[i][0])) continue;
        for (const a of leaf[i][1]) {
          for (const b of leaf[j][1]) {
            if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 2 &&
                Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 3) {
              bad = true;
              example ||= leaf[i][0].textContent.trim() + " × " + leaf[j][0].textContent.trim();
            }
          }
        }
      }
    }
    if (bad) overlapRows++;
  }
  const overflow = Math.max(
    document.documentElement.scrollWidth - document.documentElement.clientWidth,
    document.body.scrollWidth - document.body.clientWidth
  );
  return { rows: rows.length, overlapRows, overflow, example };
}

test("review4 buyer screening rows do not overlap or overflow at 360..1440", { skip }, async () => {
  for (const width of [360, 390, 760, 820, 1440]) {
    await withDemo({ width, height: 844 }, async page => {
      await page.evaluate(() => document.querySelector("#analysisTab").click());
      await page.waitForSelector("#amy .screen-row");
      await page.waitForTimeout(250);
      const report = await page.evaluate(overlapReport);
      assert.equal(report.overlapRows, 0, `${width}px overlap ${report.example}`);
      assert.equal(report.overflow, 0, `${width}px horizontal overflow ${report.overflow}`);
    });
  }
});
