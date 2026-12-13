import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { setImmediate as flush } from 'node:timers/promises';
import { terminalApprove } from '../lib/codex-local.mjs';

const issued = new Set();
for (const end of ['refusal', 'expired', 'cancelled']) {
  for (const late of ['y', 'yes', 'old code']) {
    test(`${end}: reject buffered and late ${late}, then allow a fresh approval`, { timeout: 5000 }, async () => {
      const input = new PassThrough();
      input.isTTY = true;
      input.isRaw = false;
      input.setRawMode = mode => { input.isRaw = mode; };
      const output = new PassThrough();
      let text = '';
      output.on('data', chunk => { text += chunk; });
      async function prompt(question, controller = new AbortController()) {
        text = '';
        const result = terminalApprove(question, controller.signal, { input, output });
        // Resolve on actual display, not a guessed delay. Early refusal must fail the test.
        const shown = new Promise(resolve => {
          function check() {
            const match = /확인 코드 ([A-Z0-9]{4})/.exec(text);
            if (match) {
              output.off('data', check);
              resolve(match[1]);
            }
          }
          output.on('data', check);
          check();
        });
        const code = await Promise.race([shown, result.then(() => null)]);
        assert.ok(code, `${question} ended before displaying its code`);
        assert.equal(issued.has(code), false);
        issued.add(code);
        assert.equal(input.isRaw, true);
        return { code, result };
      }
      const controller = new AbortController();
      const first = await prompt('First', controller);
      if (end === 'refusal') input.write('n\n');
      else controller.abort(end);
      assert.equal(await first.result, false);
      assert.equal(input.isRaw, false);

      const stale = late === 'old code' ? first.code : late;
      input.write(stale + '\n');
      text = '';
      assert.equal(await terminalApprove('Buffered', new AbortController().signal, { input, output }), false);
      assert.match(text, /표시 전에 들어온 입력/);
      assert.doesNotMatch(text, /확인 코드/);

      const next = await prompt('Next');
      input.write(stale + '\n');
      assert.equal(await next.result, false);
      assert.doesNotMatch(text, /표시 전에 들어온 입력/);
      const fresh = await prompt('Recovery');
      input.write(fresh.code + '\r');
      assert.equal(await fresh.result, true);
      assert.equal(input.isRaw, false);
      assert.equal(input.listenerCount('data'), 0);
      input.end();
    });
  }
}

const source = name => readFileSync(new URL('../workspace/' + name, import.meta.url), 'utf8');

test('refusal and withdrawal restore idle controls and preserve seven populated tabs', async () => {
  const html = source('index.html');
  const tabs = [...html.matchAll(/<section id="([^"]+)"/g)].map(m => m[1]);
  assert.equal(tabs.length, 7);
  const elements = {};
  for (const [, id] of html.matchAll(/\bid="([^"]+)"/g)) {
    elements[id] = {
      hidden: true, value: '', textContent: '', options: [],
      add(option) { this.options.push(option); },
      addEventListener(event, fn) { this[event] = fn; },
      querySelector() { return { click() {} }; },
      replaceChildren() {}, setAttribute() {},
    };
  }
  const e = elements;
  e.seller.value = 'studio';
  e.seller.selectedOptions = [{ textContent: 'studio' }];
  let state, poll;
  const context = {
    document: {
      getElementById: id => e[id], querySelectorAll: () => [],
      querySelector: () => ({ click() {}, focus() {} }), addEventListener() {},
    },
    window: { addEventListener() {}, scrollTo() {} }, Option: class {},
    location: { protocol: 'http:', hostname: '127.0.0.1', hash: '#bridge=' + 'x'.repeat(43) },
    history: { replaceState() {} },
    setTimeout(fn) { poll = fn; return 1; }, clearTimeout() { poll = null; },
    // The page asks the bridge for each attempt's key (GET /codex/keys over XHR) before it creates.
    XMLHttpRequest: class {
      open(method, url) { this.url = url; }
      setRequestHeader() {}
      send() { this.status = 200; this.response = { key: 'k'.repeat(48) }; queueMicrotask(() => this.onload()); }
    },
    async fetch(path) {
      if (path === '/codex/requests') return { status: 201, json: () => ({ id: 'fake' }) };
      if (path.endsWith('/cancel')) state = 'cancelled';
      return { status: 200, json: () => ({ state }) };
    },
  };
  context.SellerDemo = runInNewContext(source('model.js') + '\nSellerDemo');
  const app = context.SellerDemo.create();
  context.SellerDemo.create = () => app;
  runInNewContext(source('app.js'), context);
  runInNewContext(source('bridge.js'), context);
  await app.collect(tab => ({ complete: true, rows: [tab] }));
  const snapshot = () => JSON.stringify([app.view(), app.settings(), tabs.map(tab => app.collection(tab))]);
  assert.equal(new Set(tabs).size, 7);
  for (const tab of tabs) {
    assert.equal(app.collection(tab).state, 'complete');
    assert.deepEqual([...app.collection(tab).rows], [tab]);
  }
  const before = snapshot();
  for (const outcome of ['rejected', 'cancelled']) {
    state = 'awaiting-approval';
    e.codexQuestion.value = outcome;
    e.codexQuestion.input();
    e.codexPreview.click();
    e.codexSend.click();
    await flush();
    assert.equal(e.codexCancel.disabled, false);
    assert.equal(typeof poll, 'function');
    if (outcome === 'cancelled') await e.codexCancel.click();
    else { state = outcome; await poll(); }
    assert.equal(e.codexStatus.textContent, outcome === 'cancelled' ? '취소됨' : '거절됨');
    assert.equal(e.codexAnswer.textContent, '');
    assert.equal(e.codexCancel.disabled, true);
    assert.equal(e.codexSend.disabled, false);
    assert.equal(poll, null);
    assert.equal(snapshot(), before);
  }
});
