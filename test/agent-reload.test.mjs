import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';

const require = createRequire(import.meta.url);
let chromium, browser;
try { ({ chromium } = require('playwright')); }
catch (error) { if (error.code !== 'MODULE_NOT_FOUND') throw error; }
const executablePath = process.env.CHROMIUM_PATH ||
  [chromium?.executablePath(), '/usr/bin/chromium'].find(path => path && existsSync(path));
const skip = !chromium || !executablePath ? 'Requires Playwright and Chromium' : false;
before(async () => {
  if (!skip) browser = await chromium.launch({ executablePath });
});
after(() => browser?.close());

const question = '이번 주 신규 문의를 정리해 주세요.';
const thread = { type: 'thread', threadId: 'thread-A' };
const delta = { type: 'delta', id: 'a', text: '신규 문의는 ' };
const approval = { type: 'approval', id: 'request', title: '조회 승인 요청', preview: '문의 상세 내역 확인' };
const stored = page => page.evaluate(() => JSON.parse(localStorage.sellerChats || '[]')[0]);

async function submit(t) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  t.after(() => page.close());
  page.setDefaultTimeout(3000);
  await page.route('**/*', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/codex/status') return route.fulfill({ json: { accounts: ['sample'], account: 'sample' } });
    if (['/', '/agent.js', '/agent.css', '/markdown-it.min.js'].includes(path))
      return route.fulfill({ path: 'workspace' + (path === '/' ? '/agent.html' : path) });
    return route.abort();
  });
  // Keep the response open across reload, replacing only the turn transport.
  await page.addInitScript(() => {
    const fetch = window.fetch;
    window.fetch = (path, options) => {
      if (path !== '/codex/turn') return fetch(path, options);
      window.sent = JSON.parse(options.body);
      return Promise.resolve(new Response(new ReadableStream({
        start(controller) {
          window.emit = event => controller.enqueue(new TextEncoder().encode(JSON.stringify(event) + '\n'));
          window.finish = () => controller.close();
        },
      })));
    };
  });
  await page.goto('https://seller.test/');
  await page.fill('#question', question);
  await page.click('#send');
  return page;
}

test('question persists before the first response event', { skip }, async t => {
  const page = await submit(t);
  assert.equal((await stored(page))?.turns[0].question, question);
});

test('thread ID persists immediately without waiting for the batch timer', { skip }, async t => {
  const page = await submit(t);
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now() + 1000));
  await page.evaluate(event => window.emit(event), thread);
  assert.equal((await stored(page))?.threadId, thread.threadId);
});

for (const pending of [true, false]) {
  test('reload during ' + (pending ? 'approval' : 'streaming') + ' preserves context and resumes', { skip }, async t => {
    const page = await submit(t);
    // Freeze batch writes so only a lifecycle flush can preserve these events.
    await page.clock.install();
    await page.clock.pauseAt(new Date(Date.now() + 1000));
    const events = [thread, delta, { ...delta, text: '총 3건입니다.' }];
    if (pending) events.push(approval);
    await page.evaluate(events => events.forEach(window.emit), events);
    await page.waitForSelector(pending ? '.approval button' : '.answer');
    await page.reload();
    await page.waitForSelector('#question:enabled');
    const saved = await stored(page);
    assert.equal(saved?.threadId, thread.threadId);
    assert.equal(await page.textContent('.user'), question);
    assert.match(await page.textContent('.answer'), /신규 문의는 총 3건입니다/);
    assert.match(await page.textContent('#log'), /중단됨\(새로고침\)/);
    if (pending) {
      assert.match(await page.textContent('.approval'), /문의 상세 내역 확인/);
      assert.equal(await page.locator('.approval button').count(), 0);
    }
    if (process.env.CAPTURE_AGENT === '1') {
      for (const width of [1440, 390]) {
        await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
        await page.screenshot({ path: `docs/evidence/agent-reload/${pending ? 'approval' : 'stream'}-${width}.png` });
      }
    }
    await page.fill('#question', '이어서 정리해 주세요.');
    await page.click('#send');
    assert.equal(await page.evaluate(() => window.sent.threadId), thread.threadId);
    await page.evaluate(() => { window.emit({ type: 'done' }); window.finish(); });
    await page.waitForSelector('#question:enabled');
    assert.ok((await stored(page)).turns[1].end);
  });
}

test('tool and approval outcome persist while the response stays open', { skip }, async t => {
  const page = await submit(t);
  await page.evaluate(events => events.forEach(window.emit), [
    { type: 'tool', id: 'tool', title: '문의 조회', status: 'completed' }, approval,
    { type: 'decision', id: approval.id, accept: true },
  ]);
  await page.waitForFunction(() => localStorage.sellerChats?.includes('승인됨'));
  const events = (await stored(page)).turns[0].events;
  assert.equal(events[0].status, 'completed');
  assert.equal(events[1].outcome, '승인됨');
  assert.equal(events[1].id, undefined);
});
