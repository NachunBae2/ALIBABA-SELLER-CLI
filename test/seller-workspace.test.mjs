import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = file => readFileSync(new URL('../workspace/' + file, import.meta.url), 'utf8');
const model = runInNewContext(source('model.js') + '\nSellerDemo;');

test('seller changes isolate conversations, provider and simulated verification', () => {
  const workspace = model.create();
  workspace.provider('anthropic');
  workspace.ask('messages');
  assert.equal(workspace.check('demo-app', 'demo-secret', 'demo-anthropic'), true);
  workspace.select('market');
  assert.equal(workspace.view().history.length, 0);
  assert.equal(workspace.view().provider, 'openai');
  assert.equal(workspace.view().checked, false);
  workspace.ask('products');
  workspace.select('studio');
  assert.equal(workspace.view().provider, 'anthropic');
  assert.equal(workspace.view().checked, true);
  assert.match(workspace.view().history[0][0], /문의/);
  workspace.clear();
  assert.equal(workspace.view().history.length, 0);
  workspace.select('market');
  assert.match(workspace.view().history[0][0], /상품/);
  assert.equal(model.create().view().checked, false);
});

test('verification accepts only exact provider-specific fixtures and never returns keys', () => {
  const workspace = model.create();
  const fixture = ['demo-app', 'demo-secret', 'demo-openai'];
  for (let i = 0; i < fixture.length; i++) {
    assert.equal(workspace.check(...fixture), true);
    const wrong = [...fixture];
    wrong[i] = 'not-a-fixture';
    assert.equal(workspace.check(...wrong), false);
    assert.equal(workspace.view().checked, false);
    assert.doesNotMatch(JSON.stringify(workspace.view()), /not-a-fixture|demo-/);
  }
  assert.equal(workspace.check(...fixture), true);
  workspace.provider('anthropic');
  assert.equal(workspace.view().checked, false);
  assert.equal(workspace.check(...fixture), false);
});

test('chat renders canonical intents, drops unknown input and bounds its history', () => {
  const workspace = model.create();
  for (const [input, topic] of [['메시지', 'messages'], ['상품', 'products'], ['이번 주 성과', 'performance'], ['기타', 'general']]) {
    const intent = model.intent(input + ' <unknown-value>');
    assert.equal(intent, topic);
    workspace.ask(intent);
  }
  assert.doesNotMatch(JSON.stringify(workspace.view()), /unknown-value/);
  for (let i = 0; i < 31; i++) workspace.ask('products');
  assert.equal(workspace.view().history.length, 30);
  workspace.view().history[0][0] = 'modified';
  assert.match(workspace.view().history[0][0], /상품/);
});

test('unknown seller, provider and topic are rejected without changing state', () => {
  const workspace = model.create();
  const before = workspace.view();
  for (const id of ['__proto__', 'constructor', 'other', '']) {
    assert.throws(() => workspace.select(id));
    assert.throws(() => workspace.provider(id));
    assert.throws(() => workspace.ask(id));
  }
  assert.deepEqual(workspace.view(), before);
});

test('offline surface blocks requests and forms, masks all credential inputs and avoids persistence', () => {
  const html = source('index.html');
  assert.match(html, /default-src 'none'/);
  assert.match(html, /connect-src 'none'/);
  assert.match(html, /form-action 'none'/);
  assert.doesNotMatch(html, /<form|(?:href|src)="https?:/);
  const inputs = html.match(/<input[^>]+>/g);
  assert.equal(inputs.length, 3);
  for (const input of inputs) {
    assert.match(input, /type="password"/);
    assert.match(input, /autocomplete="off"/);
    assert.doesNotMatch(input, / name=| value=/);
  }
  assert.doesNotMatch(source('app.js') + source('model.js'),
    /localStorage|sessionStorage|indexedDB|document\.cookie|console\.|innerHTML|fetch\(|XMLHttpRequest|sendBeacon|WebSocket/);
});
