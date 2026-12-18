import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';
import { fork, spawn } from 'node:child_process';
import { once } from 'node:events';
import { agentTurn } from '../lib/codex-agent.mjs';
import { createBridge } from '../lib/codex-bridge.mjs';

async function setup(t, host, accountsFile) {
  const bridge = await createBridge({root:'workspace',host,
    agent:{amyAccount:'Sample Store',accountsFile:accountsFile ?? 'test/fixtures/seller-accounts.json',launch:account=>spawn(process.execPath,['test/fixtures/seller-agent.mjs'],{env:{SELLER_ACCOUNT:account}})}});
  t.after(()=>bridge.close());
  const headers = {'content-type':'application/json',origin:bridge.origin,'x-seller-bridge':bridge.token};
  const post = (path,body={})=>fetch(bridge.origin+'/codex/'+path,{method:'POST',headers,body:JSON.stringify(body)});
  async function pair() {
    const response = await post('pair');
    assert.equal(response.status,200);
    headers.cookie = response.headers.get('set-cookie').split(';')[0];
    delete headers['x-seller-bridge'];
  }
  return {post,pair};
}

for (const threadId of [undefined,'thread-A']) test('explicit account without shell inheritance on '+(threadId?'resume':'start'),async()=>{
  const child = fork('test/fixtures/seller-agent.mjs', [], {silent:true,env:{TRACE:'1'}});
  const packets = [];
  child.on('message', p=>packets.push(p));
  const closed = once(child,'close');
  const question = threadId ? 'options read 지난주 신규문의·주문·광고비 표' : 'options read 로그인 상태와 로그인 아이디 확인';
  await agentTurn({question,threadId,permission:'read',account:'Sample Store'},{
    signal:new AbortController().signal, launch:()=>child, emit:()=>{},
  });
  await closed;
  const [thread,turn] = packets;
  assert.equal(thread.method,threadId?'thread/resume':'thread/start');
  assert.equal(thread.params.sandbox,'read-only');
  assert.deepEqual(thread.params.config.mcp_servers,{});
  const rules = thread.params.developerInstructions;
  assert.match(rules,/session status --account 'Sample Store'/);
  assert.match(rules,/weekly --account 'Sample Store'/);
  assert.ok(Buffer.byteLength(rules) < 3000);
  assert.match(rules,/Immediately before ANY external change/);
  assert.doesNotMatch(rules,/SELLER_ACCOUNT/);
  assert.equal(turn.method,'turn/start');
  assert.match(turn.params.input.at(-1).text,/Sample Store/);
});

test('reject unknown account before launch',async t=>{
  const {post,pair}=await setup(t,undefined,'test/fixtures/seller-accounts.json');
  await pair();
  assert.equal((await post('turn',{question:'instructions',account:'unknown'})).status,400);
  assert.equal((await post('turn',{question:'instructions',account:'Sample Store\nother'})).status,400);
  const response = await post('turn',{question:'instructions',account:'Sample Store'});
  assert.equal(response.status,200);
  assert.match(await response.text(),/session status --account 'Sample Store'/);
});

test('denial interrupts the exact turn and drops any further model output', async () => {
  for (const question of ['답장 작성','patch','pwd']) {
    const child = fork('test/fixtures/seller-agent.mjs', [], {silent:true,env:{}});
    const closed = once(child,'close');
    const received = [], events = [];
    child.on('message', packet => received.push(packet));
    const dynamic = question.startsWith('답장');
    await agentTurn({question, threadId:'thread-A', permission:dynamic?'auto':'ask'}, {
      signal:new AbortController().signal, launch:()=>child,
      emit:event=>events.push(event), decide:async()=>false,
    });
    await closed;
    assert.equal(dynamic ? received[0].result.success : received[0].result.decision, dynamic ? false : 'decline');
    assert.deepEqual(received[1], {method:'turn/interrupt',params:{threadId:'thread-A',turnId:'T'}});
    assert.equal(events.at(-1).type,'done');
    assert.ok(!events.some(e => e.type==='delta' && ['false','decline'].includes(e.text)));
  }
});

test('agent refuses non-loopback binding',async t=>{
  await assert.rejects(setup(t,'0.0.0.0'),/loopback/);
});
test('agent requires device pairing even with valid link',async t=>{
  const {post}=await setup(t);
  assert.equal((await post('turn',{question:'hello'})).status,403);
});
test('read-only bridge denies command, patch and send without issuing approval tokens',async t=>{
  const {post,pair}=await setup(t);
  await pair();
  let threadId;
  for (const question of ['문의 분석\n해 줘','patch','답장 작성']) {
    const response = await post('turn',{question,threadId,account:'Sample Store'});
    assert.equal(response.status,200);
    const events=(await response.text()).trim().split('\n').map(line=>JSON.parse(line));
    threadId=events.find(e=>e.type==='thread').threadId;
    assert.equal(threadId,'thread-A');
    assert.ok(events.some(e=>e.type==='tool' && e.output?.includes('3건')));
    assert.ok(events.some(e=>e.type==='done' && e.denied));
    assert.ok(!events.some(e=>['approval','decision'].includes(e.type)));
    assert.equal((await post('decision',{id:'forged',accept:true})).status,409);
    if(question==='patch') assert.ok(events.some(e=>e.type==='tool' && e.output?.includes('fixture only')));
    const answer=events.filter(e=>e.type==='delta').map(e=>e.text).join('');
    assert.ok(answer.endsWith(question==='patch'?'resume patch':question==='답장 작성'?'발송 전에 검토해 주세요.':'start '+question));
  }
});

test('paired agent receives CLI read usage separately from approval-only actions', async t => {
  const {post,pair} = await setup(t);
  await pair();
  const response = await post('turn',{question:'instructions',account:'Sample Store'});
  const events = (await response.text()).trim().split('\n').map(line => JSON.parse(line));
  const instructions = events.find(e => e.type === 'message').text;
  const [reads, writes] = instructions.split('Immediately before ANY external change');
  const {execFileSync} = await import('node:child_process');
  const help = execFileSync(process.execPath,['bin/alibaba-seller.mjs','--help'],{encoding:'utf8'});
  const reports = help.split('읽기·분석 명령')[1].split('\n\n')[0].split('\n').slice(1);
  assert.ok(reports.length > 70);
  for (const row of reports) assert.ok(reads.includes(row.trim()), row);
  for (const cmd of ['session status','auth status','auth check-consent','logistics coverage','logistics ems',
    'minisite pages','buyer','conversations','messages','inspect','draft','inquiries','template list',
    'tags list','log','flow list','dump','pages','bundle list','combine compare']) {
    assert.ok(reads.split('\n').some(line => line.startsWith(cmd+' ')), cmd);
  }
  assert.match(reads,/session status --account 'Sample Store'/);
  assert.match(reads,/kr.*login ID/);
  for (const cmd of ['reply','mark-read','template send','auth refresh','flow run']) {
    assert.ok(!reads.split('\n').some(line => line.startsWith(cmd+' ')), cmd);
    assert.ok(writes.includes(cmd), cmd);
  }
});

test('one-time links reject missing origins, stale links and simultaneous redemption', async t => {
  let now = 0;
  const bridge = await createBridge({root:'workspace', agent:{accountsFile:'test/fixtures/seller-accounts.json'}, approve:async()=>true, now:()=>now, ttlMs:100});
  t.after(()=>bridge.close());
  const claim = (token, origin) => fetch(bridge.origin+'/codex/pair', {
    method:'POST', headers:{'content-type':'application/json','x-seller-bridge':token,...origin && {origin}},
    body:'{}',
  }).then(r=>r.status);
  assert.equal(await claim(bridge.token),403);
  now = 101;
  assert.equal(await claim(bridge.token,bridge.origin),403);
  const token = new URLSearchParams(new URL(bridge.newLink()).hash.slice(1)).get('bridge');
  assert.deepEqual((await Promise.all([claim(token,bridge.origin),claim(token,bridge.origin)])).sort(),[200,403]);
});

test('permissions reach app-server and invalid settings are rejected', async t => {
  const {post,pair}=await setup(t);
  await pair();
  for (const [permission,policy] of [['read','never']]) {
    const response = await post('turn',{question:'options '+permission,account:'Sample Store',permission,model:'gpt-5.4',effort:'high'});
    const events = (await response.text()).trim().split('\n').map(line=>JSON.parse(line));
    assert.ok(events.find(e=>e.type==='message')?.text.startsWith(policy+'/gpt-5.4/high/'));
  }
  for (const invalid of [{permission:'other'},{model:1},{effort:'other'},{account:42}]) {
    assert.equal((await post('turn',{question:'test',...invalid})).status,400);
  }
});

// Run the actual form handler and inspect the answer nodes after the final render.
async function submitChat(chunks, cancelFails = false, { account = 'sample', refusal } = {}) {
  const calls = [];
  const reader = {
    async read() {
      const value = chunks.shift();
      if (value instanceof Error) throw value;
      return { value, done: value === undefined };
    },
    async cancel() {
      calls.push('cancel');
      if (cancelFails) throw Error('cancel failed');
    },
    releaseLock() { calls.push('release'); },
  };
  // Safari exposes getReader without Symbol.asyncIterator on the decoded stream.
  const body = { pipeThrough: () => ({ getReader: () => reader }) };
  const noop = () => {};
  const element = () => ({
    value: '', hidden: true, options: [], form: {}, children: [],
    add: noop, focus: noop, setAttribute: noop,
    append(...nodes) { this.children.push(...nodes); },
    replaceChildren(...nodes) { this.children = nodes; },
  });
  const nodes = new Map();
  function getElementById(id) {
    if (!nodes.has(id)) nodes.set(id, element());
    return nodes.get(id);
  }
  const storage = { removeItem: noop };
  runInNewContext(readFileSync(new URL('../workspace/agent.js', import.meta.url), 'utf8'), {
    document: { getElementById, createElement: element, createElementNS: element,
      addEventListener: noop, querySelectorAll: () => [] },
    window: { addEventListener: noop, markdownit: () => ({ renderer: { rules: {} }, render: text => text }) },
    location: { hash: '' }, history: { replaceState: noop }, localStorage: storage, sessionStorage: storage,
    URLSearchParams, TextDecoderStream, Option: class {}, setInterval: noop, clearInterval: noop,
    setTimeout: noop, clearTimeout: noop,
    fetch: async path => path === '/codex/status'
      ? { ok: true, json: async () => ({ accounts: account ? [account] : [], account }) }
      : refusal ? { ok:false, status:403, json:async()=>({error:refusal}) } : { ok: path === '/codex/turn', body },
  });
  await new Promise(resolve => setImmediate(resolve));
  const question = getElementById('question');
  question.value = 'test';
  question.oninput();
  if (!account) return { question, notice:getElementById('notice').textContent };
  assert.equal(getElementById('send').disabled, false);
  await question.form.onsubmit({ preventDefault: noop });
  const answers = getElementById('log').children.flatMap(article =>
    article.children.filter(node => node.className === 'answer').map(node => node.innerHTML));
  return { answers, calls, question };
}

const reply = '{"type":"message","id":"a","text":"답변"}\n{"type":"done"}\n';
for (const [name, chunks] of [
  ['complete', [reply]],
  ['fragmented', [reply.slice(0, 8), reply.slice(8, 21), reply.slice(21)]],
]) {
  test('chat stream renders ' + name + ' lines without async iteration', async () => {
    const { answers, calls } = await submitChat(chunks);
    assert.deepEqual(answers, ['답변']);
    assert.deepEqual(calls, ['release']);
  });
}

for (const [name, chunk, cancelFails] of [
  ['server error', '{"type":"error"}\n'],
  ['invalid JSON', '{broken\n'],
  ['read error', Error('read failed')],
  ['cancel rejection', '{"type":"error"}\n', true],
]) {
  test('chat stream cancels before release on ' + name, async () => {
    const { answers, calls } = await submitChat([chunk], cancelFails);
    assert.deepEqual(calls, ['cancel', 'release']);
    assert.equal(answers.length, 1);
    assert.match(answers[0], /응답을 완료하지 못했습니다/);
  });
}

for (const permission of ['auto','ask',null]) test('desktop rejects permission '+permission, async t=>{
  const {post,pair}=await setup(t);
  await pair();
  const response=await post('turn',{account:'Sample Store',question:'options read',permission});
  await response.text();
  assert.equal(response.status,400);
});
test('desktop defaults to read-only sandbox and never approves writes',async t=>{
  const {post,pair}=await setup(t);
  await pair();
  const account='Sample Store';
  const response=await post('turn',{account,question:'options read'});
  assert.match(await response.text(),/never/);
  const denied=await post('turn',{account,question:'patch'});
  const events=await denied.text();
  assert.match(events,/"denied":true/);
  assert.doesNotMatch(events,/"type":"approval"/);
});
test('chat and analysis reject a configured but unbound account',async t=>{
  const {post,pair}=await setup(t,undefined,'test/fixtures/amy-two-accounts.json');
  await pair();
  for(const path of ['turn','analysis','amy-tool']) {
    for(const account of ['Other Store','']) {
      const response=await post(path,{question:'options read',account,permission:'read'});
      await response.text();
      assert.equal(response.status,403,path);
    }
  }
});

import { createSellerBridge } from '../lib/codex-local.mjs';

async function startup(t, accountsFile) {
  const previous = process.env.AMY_ACCOUNT;
  delete process.env.AMY_ACCOUNT;
  t.after(() => { if (previous !== undefined) process.env.AMY_ACCOUNT = previous; });
  const bridge = await createSellerBridge({port:0, accountsFile,
    launch:()=>spawn(process.execPath,['test/fixtures/seller-agent.mjs'],{env:{}})});
  t.after(()=>bridge.close());
  const headers = {origin:bridge.origin,'content-type':'application/json','x-seller-bridge':bridge.token};
  const post = (route,body={})=>fetch(bridge.origin+'/codex/'+route,{method:'POST',headers,body:JSON.stringify(body)});
  const pair = await post('pair');
  headers.cookie = pair.headers.get('set-cookie').split(';')[0];
  delete headers['x-seller-bridge'];
  return post;
}

test('startup binds the only configured seller and chats without an override',async t=>{
  const post = await startup(t,'test/fixtures/seller-accounts.json');
  const account = 'Sample Store';
  assert.deepEqual(await (await post('status')).json(),{account,accounts:[account]});
  assert.match(await (await post('turn',{account,question:'options read'})).text(),/never.*Sample Store/);
});

test('startup choice is required once and cannot race or switch',async t=>{
  const post = await startup(t,'test/fixtures/amy-two-accounts.json');
  const accounts = ['Sample Store','Other Store'];
  assert.deepEqual(await (await post('status')).json(),{account:'',accounts});
  assert.equal((await post('turn',{account:accounts[0],question:'options read'})).status,403);
  assert.equal((await post('bind',{account:'unknown'})).status,403);
  const responses = await Promise.all(accounts.map(account=>post('bind',{account})));
  assert.deepEqual(responses.map(r=>r.status).sort(),[200,403]);
  const account = accounts[responses.findIndex(r=>r.ok)];
  assert.deepEqual(await (await post('status')).json(),{account,accounts:[account]});
  const other = accounts.find(key=>key!==account);
  assert.equal((await post('bind',{account:other})).status,403);
  const denied = await post('turn',{account:other,question:'options read'});
  assert.equal(denied.status,403);
  assert.equal((await denied.json()).error,'account_mismatch');
});

test('empty account disables chat and explains selection',async()=>{
  const {question,notice} = await submitChat([],false,{account:''});
  assert.equal(question.disabled,true);
  assert.match(notice,/계정/);
});
test('account rejection is distinct from expired pairing',async()=>{
  const mismatch = await submitChat([],false,{refusal:'account_mismatch'});
  assert.match(mismatch.answers[0],/계정/);
  assert.equal(mismatch.question.disabled,false);
  const expired = await submitChat([],false,{refusal:'device'});
  assert.match(expired.answers[0],/연결이 만료/);
  assert.equal(expired.question.disabled,true);
});

test('only threads issued to this bound seller may resume',async t=>{
  const first = await startup(t,'test/fixtures/amy-two-accounts.json');
  const second = await startup(t,'test/fixtures/amy-two-accounts.json');
  const account = 'Sample Store', other = 'Other Store', question = 'options read';
  await first('bind',{account});
  await second('bind',{account:other});
  const started = await (await first('turn',{account,question})).text();
  const {threadId} = started.trim().split('\n').map(line=>JSON.parse(line)).find(e=>e.type==='thread');
  assert.equal((await second('turn',{account:other,question,threadId})).status,403);
  assert.equal((await first('turn',{account,question,threadId:'unknown'})).status,403);
  assert.equal((await first('turn',{account,question,threadId})).status,200);
});

test('unavailable thread leaves device paired for a new chat',async()=>{
  const result = await submitChat([],false,{refusal:'thread_mismatch'});
  assert.match(result.answers[0],/새 대화/);
  assert.equal(result.question.disabled,false);
});
