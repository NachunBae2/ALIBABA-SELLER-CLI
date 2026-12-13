import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { setImmediate as flush } from 'node:timers/promises';
import { terminalApprove } from '../lib/codex-local.mjs';

test('late y, yes and old codes cannot approve after refusal, expiry or withdrawal', async () => {
  for (const end of ['refusal', 'expired', 'cancelled']) {
    for (const late of ['y', 'yes', 'ACDE']) {
      const input = new PassThrough();
      input.isTTY = true;
      const output = new PassThrough();
      const controller = new AbortController();
      const first = terminalApprove('First', controller.signal, { input, output, code: 'ACDE' });
      if (end === 'refusal') input.write('n\n');
      else controller.abort(end); // Both bridge paths abort the pending prompt.
      assert.equal(await first, false);
      input.write(late + '\n');
      const next = terminalApprove('Next', new AbortController().signal, { input, output, code: 'MNPR' });
      await flush();
      input.end();
      assert.equal(await next, false, end + ': ' + late);
    }
  }
});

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
